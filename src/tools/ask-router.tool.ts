import { z } from 'zod';
import type { ToolExecutionContext } from '../execution.js';
import type { ToolArguments } from '../constants.js';
import { ERROR_MESSAGES } from '../constants.js';
import { ROUTER_TIERS, type RouterCandidate, type RouterTier } from '../routerConfig.js';
import { getTool, toolRegistry, type UnifiedTool } from './registry.js';
import {
  ensureWtWorktreeForRouter,
  formatRouterIsolationPreamble,
  resolveGitBranchAt,
  resolveGitTopLevel,
} from '../utils/worktrunkIsolation.js';

const routerIsolationSchema = z.object({
  isolate: z
    .boolean()
    .optional()
    .default(true)
    .describe(
      'When true (default), create or select a Work Trunk (`wt`) worktree and run backend CLIs with cwd there so delegated agents do not touch the original checkout.',
    ),
  worktreeBranch: z
    .string()
    .optional()
    .describe(
      'Optional git branch name for `wt switch`. If omitted with isolate on, a unique ephemeral branch is created. If the branch does not exist yet, it is created from baseBranch (or the repo default).',
    ),
  baseBranch: z
    .string()
    .optional()
    .describe(
      'Optional base ref passed to `wt switch --create --base` when a new branch is created. Ignored when switching to an existing local branch.',
    ),
});

const routerArgsSchema = z
  .object({
    prompt: z.string().min(1).describe('The question or task to route to the best available subagent tier.'),
    huge: z
      .boolean()
      .optional()
      .describe(
        'Optional. Force huge-tier routing for tasks that are context-heavy, need repeated compaction, or involve very long iterative loops over a large footprint.',
      ),
  })
  .merge(routerIsolationSchema);

const forcedRouterArgsSchema = z
  .object({
    prompt: z.string().min(1).describe('The question or task to send through this tier.'),
  })
  .merge(routerIsolationSchema);

const quotaPatterns = [
  /quota/i,
  /rate.?limit/i,
  /too many requests/i,
  /resource exhausted/i,
  /insufficient credits/i,
  /usage limit/i,
  /billing/i,
];

function isQuotaFailure(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return quotaPatterns.some((pattern) => pattern.test(message));
}

function isHugePrompt(prompt: string): boolean {
  return /\b(huge|very large|large codebase|entire repo|monorepo|multi[- ]?hour|long[- ]running|context|compact|compaction|many files|broad refactor|migration)\b/i.test(
    prompt,
  );
}

function classifyNonHugePrompt(prompt: string): RouterTier {
  const normalized = prompt.toLowerCase();
  if (/\b(crucial|critical|production incident|security|data loss|architecture|staff engineer|deep review)\b/.test(normalized)) {
    return 'crucial';
  }
  if (/\b(complex|hard|design|refactor|debug|investigate|review|multi[- ]?step|integration)\b/.test(normalized)) {
    return 'high';
  }
  if (/\b(implement|feature|test|tests|fix|modify|update|analyze|explain)\b/.test(normalized)) {
    return 'medium';
  }
  if (/\b(simple|small|quick|summarize|question|lookup)\b/.test(normalized)) {
    return 'low';
  }
  return 'trivial';
}

export function classifyRouterTier(prompt: string, forceHuge = false): RouterTier {
  const huge = forceHuge || isHugePrompt(prompt);
  if (!huge) {
    return classifyNonHugePrompt(prompt);
  }

  const nonHugeTier = classifyNonHugePrompt(prompt);
  if (nonHugeTier === 'trivial' || nonHugeTier === 'low') {
    return 'huge-trivial';
  }
  if (nonHugeTier === 'medium') {
    return 'huge-medium';
  }
  return 'huge-hard';
}

function formatAttempt(candidate: RouterCandidate, status: string): string {
  return `${candidate.label} (${candidate.toolName}, ${candidate.model}): ${status}`;
}

export interface RouterDispatchOptions {
  isolate?: boolean;
  worktreeBranch?: string;
  baseBranch?: string;
}

async function prepareRouterExecution(
  prompt: string,
  context: ToolExecutionContext | undefined,
  dispatch: RouterDispatchOptions | undefined,
): Promise<{
  effectivePrompt: string;
  execContext: ToolExecutionContext | undefined;
  isolationMeta: { worktreePath: string; branch: string };
  isolated: boolean;
}> {
  const isolate = dispatch?.isolate !== false;
  const startCwd = context?.cwd ?? process.cwd();

  if (!isolate) {
    let worktreePath = startCwd;
    let branch = '(unknown)';
    try {
      worktreePath = await resolveGitTopLevel(startCwd, context);
      branch = await resolveGitBranchAt(worktreePath, context);
    } catch {
      // Not a git checkout or git unavailable — still run with caller context.
    }
    const isolationMeta = { worktreePath, branch };
    return {
      effectivePrompt: formatRouterIsolationPreamble(isolationMeta) + prompt,
      execContext: context,
      isolationMeta,
      isolated: false,
    };
  }

  const ensured = await ensureWtWorktreeForRouter({
    startCwd,
    worktreeBranch: dispatch?.worktreeBranch,
    baseBranch: dispatch?.baseBranch,
    context,
  });
  const isolationMeta = { worktreePath: ensured.worktreePath, branch: ensured.branch };
  const execContext: ToolExecutionContext = { ...(context ?? {}), cwd: ensured.worktreePath };
  return {
    effectivePrompt: formatRouterIsolationPreamble(isolationMeta) + prompt,
    execContext,
    isolationMeta,
    isolated: true,
  };
}

export async function executeRouterTier(
  tier: RouterTier,
  prompt: string,
  context?: ToolExecutionContext,
  dispatch?: RouterDispatchOptions,
): Promise<string> {
  if (!prompt.trim()) {
    throw new Error(ERROR_MESSAGES.NO_PROMPT_PROVIDED);
  }

  const { effectivePrompt, execContext, isolationMeta, isolated } = await prepareRouterExecution(
    prompt,
    context,
    dispatch,
  );

  const attempts: string[] = [];
  const candidates = ROUTER_TIERS[tier];

  for (const candidate of candidates) {
    const tool = getTool(candidate.toolName);
    if (!tool) {
      attempts.push(formatAttempt(candidate, 'skipped; backend tool is unavailable'));
      continue;
    }

    const toolArgs: ToolArguments = {
      prompt: effectivePrompt,
      model: candidate.model,
      ...candidate.extraArgs,
    };
    if (candidate.backend === 'cursor' && isolated) {
      toolArgs.workspace = isolationMeta.worktreePath;
      // New `wt` worktrees are not trusted in Cursor until `--trust` is passed; router isolation
      // always targets that path, so default trust on for headless agent runs.
      toolArgs.trust = true;
      // Isolated runs use a dedicated worktree (not the caller's primary checkout). `--force`
      // avoids interactive confirmation for file edits there; scope stays under `workspace`.
      toolArgs.force = true;
    }

    try {
      const result = await tool.execute(toolArgs, execContext);
      return [
        `Router tier: ${tier}`,
        `Selected: ${candidate.label} (${candidate.model})`,
        isolated
          ? `Isolation: worktree ${isolationMeta.worktreePath} (branch ${isolationMeta.branch})`
          : `Isolation: off (preamble documents checkout ${isolationMeta.worktreePath}, branch ${isolationMeta.branch})`,
        attempts.length > 0 ? `Prior attempts:\n${attempts.join('\n')}` : undefined,
        result,
      ]
        .filter(Boolean)
        .join('\n\n');
    } catch (error) {
      if (!isQuotaFailure(error)) {
        throw error;
      }
      const message = error instanceof Error ? error.message : String(error);
      attempts.push(formatAttempt(candidate, `quota fallback; ${message}`));
    }
  }

  throw new Error(`No available router candidate succeeded for tier "${tier}".\n${attempts.join('\n')}`);
}

export function makeRouterTierTool(name: string, tier: RouterTier, description: string): UnifiedTool {
  return {
    name,
    description,
    zodSchema: forcedRouterArgsSchema,
    prompt: { description },
    category: 'utility',
    execution: { taskSupport: 'optional' },
    timeoutClass: 'ask',
    execute: async (args, ctx) =>
      executeRouterTier(tier, args.prompt as string, ctx, {
        isolate: args.isolate as boolean | undefined,
        worktreeBranch: args.worktreeBranch as string | undefined,
        baseBranch: args.baseBranch as string | undefined,
      }),
  };
}

export const askSubagentTool: UnifiedTool = {
  name: 'Ask-Subagent',
  description:
    'Route a prompt through the smart subagent router. It classifies ambiguity/scope (and optional huge context/compaction/loop-heavy routing), chooses the matching tier, then tries the configured models in order with quota fallback. By default each backend runs in an isolated Work Trunk (`wt`) worktree so delegates do not modify the original checkout.',
  zodSchema: routerArgsSchema,
  prompt: {
    description: 'Route a prompt to the best available subagent tier.',
  },
  category: 'utility',
  execution: { taskSupport: 'optional' },
  timeoutClass: 'ask',
  execute: async (args, ctx) => {
    const prompt = args.prompt as string;
    const tier = classifyRouterTier(prompt, Boolean(args.huge));
    return executeRouterTier(tier, prompt, ctx, {
      isolate: args.isolate as boolean | undefined,
      worktreeBranch: args.worktreeBranch as string | undefined,
      baseBranch: args.baseBranch as string | undefined,
    });
  },
};

export const routerTierTools: UnifiedTool[] = [
  makeRouterTierTool(
    'Ask-Default',
    'default',
    'Ambiguous first pass when scope is unclear: prefer the cheapest safe models with quota fallback (Gemini Flash Lite, then Copilot GPT-5 mini).',
  ),
  makeRouterTierTool(
    'Ask-Trivial',
    'trivial',
    'Very narrow scope and low decision ambiguity; tiny discrete questions (Gemini Flash Lite, then Copilot GPT-5 mini on quota fallback).',
  ),
  makeRouterTierTool(
    'Ask-Low',
    'low',
    'Routine tasks with light ambiguity or small surface area (Gemini Flash, then Copilot GPT-5 mini on quota fallback).',
  ),
  makeRouterTierTool(
    'Ask-Medium',
    'medium',
    'Moderate ambiguity or multi-step implementation across several files; may need a stronger model or editor agent (Ring 2.6 1T, Gemini 3.1 Pro preview, Cursor Composer 2 on fallbacks).',
  ),
  makeRouterTierTool(
    'Ask-High',
    'high',
    'High ambiguity, cross-cutting investigation, or unclear trade-offs (Gemini 3.1 Pro preview, then Cursor Composer 2 on quota fallback).',
  ),
  makeRouterTierTool(
    'Ask-Crucial',
    'crucial',
    'Extremely rare, highest-stakes routing only (production incidents, irreversible migrations, security or data-loss exposure). Deliberately heavy; avoid for normal work (Cursor GPT-5.5 low, then Gemini 3.1 Pro preview on quota fallback).',
  ),
  makeRouterTierTool(
    'Ask-Huge-Trivial',
    'huge-trivial',
    'Huge context footprint or long shallow passes—large repo surface but low decision depth (summaries, wide scans; Copilot GPT-5 mini, then Gemini Flash Lite on quota fallback).',
  ),
  makeRouterTierTool(
    'Ask-Huge-Medium',
    'huge-medium',
    'Compaction- or loop-heavy medium-depth work across a very large footprint (Copilot GPT-5.4 mini xhigh, then Gemini 3.1 Pro preview on quota fallback).',
  ),
  makeRouterTierTool(
    'Ask-Huge-Hard',
    'huge-hard',
    'Huge footprint plus deep ambiguity or coordinated high-risk changes needing sustained reasoning (Copilot GPT-5.2 Codex xhigh, then Gemini 3.1 Pro preview on quota fallback).',
  ),
];

export function hasAnyRouterBackend(): boolean {
  return toolRegistry.some((tool) => tool.name === 'Ask-Gemini' || tool.name === 'Ask-OpenCode' || tool.name === 'Ask-Cursor');
}
