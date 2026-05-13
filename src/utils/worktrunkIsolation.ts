import { randomBytes } from 'node:crypto';
import type { ToolExecutionContext } from '../execution.js';
import { executeCommand } from './commandExecutor.js';

export interface RouterIsolationMeta {
  worktreePath: string;
  branch: string;
  gitTopLevel: string;
}

export interface EnsureWtWorktreeParams {
  startCwd: string;
  /** Explicit branch name, or omit to create a unique ephemeral branch */
  worktreeBranch?: string;
  /** Base ref/branch when creating a new branch (passed to `wt switch --base`) */
  baseBranch?: string;
  context?: ToolExecutionContext;
}

const WT_CMD = 'wt';

function generatedRouterBranch(): string {
  return `agentmux-router-${randomBytes(6).toString('hex')}`;
}

export function formatRouterIsolationPreamble(meta: { worktreePath: string; branch: string }): string {
  return (
    '[Router isolation — guardrail only; the delegated CLI should already run with cwd set to this worktree.]\n' +
    `Worktree path: ${meta.worktreePath}\n` +
    `Git branch: ${meta.branch}\n\n` +
    '---\n\n'
  );
}

export async function resolveGitTopLevel(startCwd: string, context?: ToolExecutionContext): Promise<string> {
  const out = await executeCommand('git', ['-C', startCwd, 'rev-parse', '--show-toplevel'], context);
  return out.trim();
}

export async function resolveGitBranchAt(startCwd: string, context?: ToolExecutionContext): Promise<string> {
  const out = await executeCommand('git', ['-C', startCwd, 'rev-parse', '--abbrev-ref', 'HEAD'], context);
  return out.trim();
}

async function gitBranchExists(repoRoot: string, branch: string, context?: ToolExecutionContext): Promise<boolean> {
  try {
    await executeCommand(
      'git',
      ['-C', repoRoot, 'show-ref', '--verify', '--quiet', `refs/heads/${branch}`],
      context,
    );
    return true;
  } catch {
    return false;
  }
}

type WtListEntry = { branch?: string; path?: string };

function parseWtListJson(raw: string): WtListEntry[] {
  const trimmed = raw.trim();
  if (!trimmed) return [];
  const parsed: unknown = JSON.parse(trimmed);
  if (!Array.isArray(parsed)) return [];
  return parsed as WtListEntry[];
}

export async function resolveWorktreePathForBranch(
  gitTopLevel: string,
  branch: string,
  context?: ToolExecutionContext,
): Promise<string> {
  const raw = await executeCommand('wt', ['-C', gitTopLevel, 'list', '--format', 'json'], context);
  const rows = parseWtListJson(raw);
  const match = rows.find((r) => r.branch === branch && typeof r.path === 'string');
  if (!match?.path) {
    throw new Error(
      `Work Trunk (wt) did not report a worktree path for branch "${branch}" after switch. Is 'wt' installed and the repo configured for worktrunk?`,
    );
  }
  return match.path;
}

/**
 * Create or switch to an isolated git worktree via the Work Trunk `wt` CLI, then return its filesystem path.
 */
export async function ensureWtWorktreeForRouter(params: EnsureWtWorktreeParams): Promise<RouterIsolationMeta> {
  const { startCwd, worktreeBranch: requestedBranch, baseBranch, context } = params;
  const gitTopLevel = await resolveGitTopLevel(startCwd, context);
  const createEphemeral = !requestedBranch;
  const branch = requestedBranch ?? generatedRouterBranch();
  const base = baseBranch?.trim();

  const args: string[] = ['-C', gitTopLevel, 'switch', '--yes', '--no-verify'];

  if (createEphemeral) {
    args.push('--create', branch);
    if (base) {
      args.push('--base', base);
    }
  } else {
    const exists = await gitBranchExists(gitTopLevel, branch, context);
    if (exists) {
      args.push(branch);
    } else {
      args.push('--create', branch);
      if (base) {
        args.push('--base', base);
      }
    }
  }

  await executeCommand(WT_CMD, args, { ...context, allowNoStdoutOnSuccess: true });

  const worktreePath = await resolveWorktreePathForBranch(gitTopLevel, branch, context);
  return { worktreePath, branch, gitTopLevel };
}
