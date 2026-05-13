import { z } from 'zod';
import { mkdir, writeFile } from 'fs/promises';
import path from 'path';
import { randomUUID } from 'crypto';
import type { ToolExecutionContext } from '../execution.js';
import type { ToolArguments } from '../constants.js';
import { ERROR_MESSAGES } from '../constants.js';
import { getRouterTiers, type RouterCandidate, type RouterTier } from '../routerConfig.js';
import { isToolBlockedForClient } from '../clientFilter.js';
import { getTool, toolRegistry, type UnifiedTool } from './registry.js';
import { getRunsDir } from '../service/paths.js';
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
  mode: z
    .enum(['investigate', 'patch', 'verify'])
    .optional()
    .describe(
      'Optional router intent. investigate is read-only, patch allows implementation in the isolated worktree, and verify focuses on tests/checks.',
    ),
  readonly: z
    .boolean()
    .optional()
    .describe(
      'Optional alias for mode=investigate. When true, the router prepends a read-only instruction to the delegated prompt.',
    ),
  detach: z
    .boolean()
    .optional()
    .default(true)
    .describe(
      'Optional, defaults to true. Return a router_run_id immediately and continue the delegated run in the MCP server background. Set false only when the caller is using real MCP task/background execution or can safely wait for the full result.',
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

const modelUnavailablePatterns = [
  /model not found/i,
  /unknown model/i,
  /invalid model/i,
  /did you mean/i,
  /model .* not .*available/i,
  /model .* unavailable/i,
];

function isQuotaFailure(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return quotaPatterns.some((pattern) => pattern.test(message));
}

function isModelUnavailableFailure(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return modelUnavailablePatterns.some((pattern) => pattern.test(message));
}

function shouldFallback(error: unknown): 'quota' | 'model_unavailable' | undefined {
  if (isQuotaFailure(error)) return 'quota';
  if (isModelUnavailableFailure(error)) return 'model_unavailable';
  return undefined;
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
  mode?: 'investigate' | 'patch' | 'verify';
  readonly?: boolean;
  detach?: boolean;
  routerRunId?: string;
}

interface RouterRunRecord {
  run_id: string;
  kind: 'router';
  timestamp: string;
  status: 'queued' | 'started' | 'running' | 'completed' | 'failed';
  tier: RouterTier;
  mode: 'investigate' | 'patch' | 'verify' | 'default';
  prompt_tail: string;
  isolated: boolean;
  worktree_path: string;
  branch: string;
  handoff_path?: string;
  selected?: {
    label: string;
    toolName: string;
    backend: string;
    model: string;
    extraArgs?: ToolArguments;
  };
  attempts: string[];
  result_tail?: string;
  error?: string;
  recovery: {
    inspect_run: string;
    worktree_path: string;
    branch: string;
    handoff_path?: string;
    cleanup_command?: string;
    task_mode_hint: string;
  };
}

function tailText(value: string, limit: number): string {
  if (value.length <= limit) return value;
  return `...${value.slice(-limit)}`;
}

function detachContext(context: ToolExecutionContext | undefined): ToolExecutionContext | undefined {
  if (!context) return undefined;
  return {
    ...context,
    signal: undefined,
    onProgress: undefined,
  };
}

function getRouterMode(dispatch: RouterDispatchOptions | undefined): 'investigate' | 'patch' | 'verify' | 'default' {
  if (dispatch?.readonly) return 'investigate';
  return dispatch?.mode ?? 'default';
}

function applyModeInstruction(prompt: string, mode: RouterRunRecord['mode']): string {
  if (mode === 'investigate') {
    return 'Router mode: investigate/read-only. Do not edit files. Return findings, risks, and suggested next steps only.\n\n' + prompt;
  }
  if (mode === 'verify') {
    return 'Router mode: verify. Focus on running checks, reading failures, and reporting verification results. Do not make implementation changes unless required to run verification.\n\n' + prompt;
  }
  if (mode === 'patch') {
    return 'Router mode: patch. Implement changes only inside this delegated worktree and report changed files, tests run, and diff summary.\n\n' + prompt;
  }
  return prompt;
}

function routerHandoffPath(worktreePath: string): string {
  return path.join(worktreePath, 'AGENTMUX_HANDOFF.md');
}

function cleanupCommand(worktreePath: string, branch: string, isolated: boolean): string | undefined {
  if (!isolated || branch === '(unknown)' || branch === '(pending)') return undefined;
  return `wt -C ${JSON.stringify(worktreePath)} remove --yes --no-verify ${branch}`;
}

function formatHandoffInstruction(meta: {
  handoffPath: string;
  worktreePath: string;
  branch: string;
  isolated: boolean;
}): string {
  const cleanup = cleanupCommand(meta.worktreePath, meta.branch, meta.isolated);
  return [
    '[Router handoff contract]',
    `Maintain this progress file as you work: ${meta.handoffPath}`,
    'Update it after each meaningful step with: current status, completed steps, changed files, commands/tests run, blockers, and final summary.',
    'If you make changes, leave them in this worktree/branch for the orchestrator to inspect; do not delete the worktree yourself.',
    cleanup ? `After review/merge, the orchestrator can clean up with: ${cleanup}` : undefined,
    '',
    '---',
    '',
  ].filter(Boolean).join('\n');
}

async function writeInitialHandoffFile(meta: {
  handoffPath: string;
  worktreePath: string;
  branch: string;
  tier: RouterTier;
  mode: RouterRunRecord['mode'];
  prompt: string;
  isolated: boolean;
}): Promise<void> {
  try {
    await mkdir(path.dirname(meta.handoffPath), { recursive: true });
    const cleanup = cleanupCommand(meta.worktreePath, meta.branch, meta.isolated);
    await writeFile(
      meta.handoffPath,
      [
        '# AgentMux Handoff',
        '',
        `- Status: started`,
        `- Tier: ${meta.tier}`,
        `- Mode: ${meta.mode}`,
        `- Worktree: ${meta.worktreePath}`,
        `- Branch: ${meta.branch}`,
        cleanup ? `- Cleanup after review: \`${cleanup}\`` : undefined,
        '',
        '## Task',
        '',
        meta.prompt,
        '',
        '## Progress',
        '',
        '- [ ] Started',
        '',
        '## Changed Files',
        '',
        '- None recorded yet',
        '',
        '## Commands And Tests',
        '',
        '- None recorded yet',
        '',
        '## Blockers',
        '',
        '- None',
        '',
        '## Final Summary',
        '',
        '- Pending',
        '',
      ].filter((line): line is string => line !== undefined).join('\n'),
    );
  } catch {
    // Best effort only; router execution can still be recovered from the run ledger.
  }
}

function candidateRecord(candidate: RouterCandidate): RouterRunRecord['selected'] {
  return {
    label: candidate.label,
    toolName: candidate.toolName,
    backend: candidate.backend,
    model: candidate.model,
    extraArgs: candidate.extraArgs,
  };
}

async function writeRouterRunRecord(record: RouterRunRecord): Promise<void> {
  try {
    const runsDir = getRunsDir();
    await mkdir(runsDir, { recursive: true });
    await writeFile(path.join(runsDir, `${record.run_id}.json`), JSON.stringify(record, null, 2));
  } catch {
    // Best effort only; router execution should not fail because the recovery ledger is unavailable.
  }
}

async function prepareRouterExecution(
  prompt: string,
  context: ToolExecutionContext | undefined,
  dispatch: RouterDispatchOptions | undefined,
): Promise<{
  effectivePrompt: string;
  execContext: ToolExecutionContext | undefined;
  isolationMeta: { worktreePath: string; branch: string };
  handoffPath?: string;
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
    const mode = getRouterMode(dispatch);
    return {
      effectivePrompt: formatRouterIsolationPreamble(isolationMeta) + applyModeInstruction(prompt, mode),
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
  const mode = getRouterMode(dispatch);
  const handoffPath = routerHandoffPath(ensured.worktreePath);
  return {
    effectivePrompt:
      formatRouterIsolationPreamble(isolationMeta) +
      formatHandoffInstruction({ ...isolationMeta, handoffPath, isolated: true }) +
      applyModeInstruction(prompt, mode),
    execContext,
    isolationMeta,
    handoffPath,
    isolated: true,
  };
}

function formatRouterEnvelope(record: RouterRunRecord): string {
  return [
    '```json',
    JSON.stringify(
      {
        router_run_id: record.run_id,
        status: record.status,
        tier: record.tier,
        mode: record.mode,
        isolation: {
          isolated: record.isolated,
          worktree_path: record.worktree_path,
          branch: record.branch,
          handoff_path: record.handoff_path,
        },
        selected: record.selected,
        attempts: record.attempts,
        recovery: record.recovery,
        error: record.error,
      },
      null,
      2,
    ),
    '```',
  ].join('\n');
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

  const { effectivePrompt, execContext, isolationMeta, handoffPath, isolated } = await prepareRouterExecution(
    prompt,
    context,
    dispatch,
  );

  const attempts: string[] = [];
  const candidates = getRouterTiers()[tier];
  const routerRunId = dispatch?.routerRunId ?? randomUUID();
  const mode = getRouterMode(dispatch);
  const baseRecord: RouterRunRecord = {
    run_id: routerRunId,
    kind: 'router',
    timestamp: new Date().toISOString(),
    status: 'started',
    tier,
    mode,
    prompt_tail: tailText(prompt, 1000),
    isolated,
    worktree_path: isolationMeta.worktreePath,
    branch: isolationMeta.branch,
    handoff_path: handoffPath,
    attempts,
    recovery: {
      inspect_run: `Call Get-Run with {"runId":"${routerRunId}"} for the persisted router envelope.`,
      worktree_path: isolationMeta.worktreePath,
      branch: isolationMeta.branch,
      handoff_path: handoffPath,
      cleanup_command: cleanupCommand(isolationMeta.worktreePath, isolationMeta.branch, isolated),
      task_mode_hint:
        'For long-running Ask-* calls, use your MCP client task/background mode when available; plain tool calls may be cut off by client request timeouts.',
    },
  };
  if (handoffPath) {
    await writeInitialHandoffFile({
      handoffPath,
      worktreePath: isolationMeta.worktreePath,
      branch: isolationMeta.branch,
      tier,
      mode,
      prompt,
      isolated,
    });
  }
  await writeRouterRunRecord(baseRecord);

  for (const candidate of candidates) {
    const tool = getTool(candidate.toolName);
    if (!tool) {
      attempts.push(formatAttempt(candidate, 'skipped; backend tool is unavailable'));
      continue;
    }
    if (isToolBlockedForClient(tool, execContext?.clientName)) {
      attempts.push(formatAttempt(candidate, 'skipped; excluded for host MCP client (no delegating to yourself)'));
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

    await writeRouterRunRecord({
      ...baseRecord,
      timestamp: new Date().toISOString(),
      status: 'running',
      selected: candidateRecord(candidate),
    });

    try {
      const result = await tool.execute(toolArgs, execContext);
      const record: RouterRunRecord = {
        ...baseRecord,
        timestamp: new Date().toISOString(),
        status: 'completed',
        selected: candidateRecord(candidate),
        result_tail: tailText(result, 2000),
      };
      await writeRouterRunRecord(record);
      return [
        `Router tier: ${tier}`,
        `Selected: ${candidate.label} (${candidate.model})`,
        `Router run: ${routerRunId} (Get-Run can inspect this router envelope)`,
        isolated
          ? `Isolation: worktree ${isolationMeta.worktreePath} (branch ${isolationMeta.branch})`
          : `Isolation: off (preamble documents checkout ${isolationMeta.worktreePath}, branch ${isolationMeta.branch})`,
        attempts.length > 0 ? `Prior attempts:\n${attempts.join('\n')}` : undefined,
        result,
      ]
        .filter(Boolean)
        .join('\n\n');
    } catch (error) {
      const fallbackReason = shouldFallback(error);
      const message = error instanceof Error ? error.message : String(error);
      if (!fallbackReason) {
        const record: RouterRunRecord = {
          ...baseRecord,
          timestamp: new Date().toISOString(),
          status: 'failed',
          selected: candidateRecord(candidate),
          error: message,
        };
        await writeRouterRunRecord(record);
        throw new Error(
          [
            `Router tier "${tier}" failed while running ${candidate.label} (${candidate.model}).`,
            formatRouterEnvelope(record),
          ].join('\n\n'),
        );
      }
      attempts.push(formatAttempt(candidate, `${fallbackReason} fallback; ${message}`));
      await writeRouterRunRecord({
        ...baseRecord,
        timestamp: new Date().toISOString(),
        selected: candidateRecord(candidate),
      });
    }
  }

  const record: RouterRunRecord = {
    ...baseRecord,
    timestamp: new Date().toISOString(),
    status: 'failed',
    error: `No available router candidate succeeded for tier "${tier}".`,
  };
  await writeRouterRunRecord(record);
  throw new Error(
    [
      `No available router candidate succeeded for tier "${tier}".`,
      attempts.join('\n'),
      formatRouterEnvelope(record),
    ].join('\n\n'),
  );
}

export function startDetachedRouterTier(
  tier: RouterTier,
  prompt: string,
  context?: ToolExecutionContext,
  dispatch?: RouterDispatchOptions,
): string {
  const routerRunId = dispatch?.routerRunId ?? randomUUID();
  const mode = getRouterMode(dispatch);
  const queuedRecord: RouterRunRecord = {
    run_id: routerRunId,
    kind: 'router',
    timestamp: new Date().toISOString(),
    status: 'queued',
    tier,
    mode,
    prompt_tail: tailText(prompt, 1000),
    isolated: dispatch?.isolate !== false,
    worktree_path: context?.cwd ?? '(pending)',
    branch: '(pending)',
    attempts: [],
    recovery: {
      inspect_run: `Call Get-Run with {"runId":"${routerRunId}"} for the persisted router envelope.`,
      worktree_path: context?.cwd ?? '(pending)',
      branch: '(pending)',
      task_mode_hint: 'Detached router run is executing in the MCP server background; poll Get-Run with this runId.',
    },
  };

  void writeRouterRunRecord(queuedRecord).then(() =>
    executeRouterTier(tier, prompt, detachContext(context), {
      ...dispatch,
      detach: false,
      routerRunId,
    }).catch(async (error) => {
      const message = error instanceof Error ? error.message : String(error);
      await writeRouterRunRecord({
        ...queuedRecord,
        timestamp: new Date().toISOString(),
        status: 'failed',
        error: message,
      });
    }),
  );

  return [
    `Detached router run started: ${routerRunId}`,
    `Tier: ${tier}`,
    `Mode: ${mode}`,
    'Poll with Get-Run using this runId. Use latest:true only if you do not have the id.',
  ].join('\n');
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
    execute: async (args, ctx) => {
      const dispatch = {
        isolate: args.isolate as boolean | undefined,
        worktreeBranch: args.worktreeBranch as string | undefined,
        baseBranch: args.baseBranch as string | undefined,
        mode: args.mode as RouterDispatchOptions['mode'],
        readonly: args.readonly as boolean | undefined,
        detach: args.detach as boolean | undefined,
      };
      if (dispatch.detach !== false) {
        return startDetachedRouterTier(tier, args.prompt as string, ctx, dispatch);
      }
      return executeRouterTier(tier, args.prompt as string, ctx, dispatch);
    },
  };
}

export const askSubagentTool: UnifiedTool = {
  name: 'Ask-Subagent',
  description:
    'Route a prompt through the smart subagent router. It classifies ambiguity/scope (and optional huge context/compaction/loop-heavy routing), chooses the matching tier, then tries configured models in order with quota/model-unavailable fallback. By default each backend runs in an isolated Work Trunk (`wt`) worktree so delegates do not modify the original checkout. This can exceed interactive MCP call limits; use MCP task/background execution when available. If the client cannot request MCP tasks, set detach:true to return a router_run_id immediately and continue in the server background. Results and failures include a router_run_id retrievable with Get-Run.',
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
    const dispatch = {
      isolate: args.isolate as boolean | undefined,
      worktreeBranch: args.worktreeBranch as string | undefined,
      baseBranch: args.baseBranch as string | undefined,
      mode: args.mode as RouterDispatchOptions['mode'],
      readonly: args.readonly as boolean | undefined,
      detach: args.detach as boolean | undefined,
    };
    if (dispatch.detach !== false) {
      return startDetachedRouterTier(tier, prompt, ctx, dispatch);
    }
    return executeRouterTier(tier, prompt, ctx, dispatch);
  },
};

export const routerTierTools: UnifiedTool[] = [
  makeRouterTierTool(
    'Ask-Default',
    'default',
    'Ambiguous first pass when scope is unclear: prefer the cheapest safe models with quota/model-unavailable fallback (Gemini Flash Lite, then Copilot GPT-5 mini xhigh). Long runs should use MCP task/background mode or detach:true when the client lacks task support; router results include a Get-Run recovery id.',
  ),
  makeRouterTierTool(
    'Ask-Trivial',
    'trivial',
    'Very narrow scope and low decision ambiguity; tiny discrete questions (Gemini Flash Lite, then Copilot GPT-5 mini xhigh on quota/model-unavailable fallback). Long runs should use MCP task/background mode or detach:true when the client lacks task support; router results include a Get-Run recovery id.',
  ),
  makeRouterTierTool(
    'Ask-Low',
    'low',
    'Routine tasks with light ambiguity or small surface area (Gemini Flash, then Copilot GPT-5 mini xhigh on quota/model-unavailable fallback). Long runs should use MCP task/background mode or detach:true when the client lacks task support; router results include a Get-Run recovery id.',
  ),
  makeRouterTierTool(
    'Ask-Medium',
    'medium',
    'Moderate ambiguity or multi-step implementation across several files; may need a stronger model (Ring 2.6 1T, Gemini 3.1 Pro preview, Codex GPT-5.4 mini medium on quota/model-unavailable fallbacks). The router skips backends that match the host MCP client. Long runs should use MCP task/background mode or detach:true when the client lacks task support; router results include a Get-Run recovery id.',
  ),
  makeRouterTierTool(
    'Ask-High',
    'high',
    'High ambiguity, cross-cutting investigation, or unclear trade-offs (Gemini 3.1 Pro preview, then Cursor Composer 2 on quota/model-unavailable fallback). The router skips backends that match the host MCP client. Long runs should use MCP task/background mode or detach:true when the client lacks task support; router results include a Get-Run recovery id.',
  ),
  makeRouterTierTool(
    'Ask-Crucial',
    'crucial',
    'Extremely rare, highest-stakes routing only (production incidents, irreversible migrations, security or data-loss exposure). Deliberately heavy; avoid for normal work (Codex GPT-5.5 low, then Gemini 3.1 Pro preview on quota/model-unavailable fallback). The router skips backends that match the host MCP client. Long runs should use MCP task/background mode or detach:true when the client lacks task support; router results include a Get-Run recovery id.',
  ),
  makeRouterTierTool(
    'Ask-Huge-Trivial',
    'huge-trivial',
    'Huge context footprint or long shallow passes—large repo surface but low decision depth (summaries, wide scans; Copilot GPT-5 mini xhigh, then Gemini Flash Lite on quota/model-unavailable fallback). Use MCP task/background mode or detach:true when the client lacks task support; router results include a Get-Run recovery id.',
  ),
  makeRouterTierTool(
    'Ask-Huge-Medium',
    'huge-medium',
    'Compaction- or loop-heavy medium-depth work across a very large footprint (Copilot GPT-5.4 mini xhigh, then Gemini 3.1 Pro preview on quota/model-unavailable fallback). Use MCP task/background mode or detach:true when the client lacks task support; router results include a Get-Run recovery id.',
  ),
  makeRouterTierTool(
    'Ask-Huge-Hard',
    'huge-hard',
    'Huge footprint plus deep ambiguity or coordinated high-risk changes needing sustained reasoning (Copilot GPT-5.2 Codex xhigh, then Gemini 3.1 Pro preview on quota/model-unavailable fallback). Use MCP task/background mode or detach:true when the client lacks task support; router results include a Get-Run recovery id.',
  ),
];

export function hasAnyRouterBackend(): boolean {
  const hasGemini = toolRegistry.some((t) => t.name === 'Ask-Gemini');
  const hasOpenCode = toolRegistry.some((t) => t.name === 'Ask-OpenCode');
  const hasCursor = toolRegistry.some((t) => t.name === 'Ask-Cursor');
  const hasCodex = toolRegistry.some((t) => t.name === 'Ask-Codex');
  if (hasGemini || hasOpenCode || hasCursor) return true;
  // Codex participates in tier fallbacks but cannot route alone (every tier starts with a non-codex
  // primary or would immediately no-op when Codex is the sole CLI).
  return [hasGemini, hasOpenCode, hasCursor, hasCodex].filter(Boolean).length >= 2;
}
