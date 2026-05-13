import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../src/utils/commandExecutor.js', () => ({
  executeCommand: vi.fn(),
}));

import { executeCommand } from '../../src/utils/commandExecutor.js';
import {
  ensureWtWorktreeForRouter,
  formatRouterIsolationPreamble,
  resolveWorktreePathForBranch,
} from '../../src/utils/worktrunkIsolation.js';

describe('worktrunkIsolation', () => {
  beforeEach(() => {
    vi.mocked(executeCommand).mockReset();
  });

  it('formatRouterIsolationPreamble includes path, branch, and separator', () => {
    const p = formatRouterIsolationPreamble({ worktreePath: '/wt', branch: 'my-branch' });
    expect(p).toContain('Worktree path: /wt');
    expect(p).toContain('Git branch: my-branch');
    expect(p).toContain('---');
    expect(p).toContain('guardrail');
    expect(p).not.toContain('AGENTMUX_HANDOFF');
  });

  it('resolveWorktreePathForBranch reads path from wt list json', async () => {
    vi.mocked(executeCommand).mockResolvedValueOnce(
      JSON.stringify([
        { branch: 'other', path: '/a' },
        { branch: 'want', path: '/correct' },
      ]),
    );
    await expect(resolveWorktreePathForBranch('/repo', 'want')).resolves.toBe('/correct');
    expect(vi.mocked(executeCommand).mock.calls[0]).toEqual(['wt', ['-C', '/repo', 'list', '--format', 'json'], undefined]);
  });

  it('resolveWorktreePathForBranch throws when branch is missing from json', async () => {
    vi.mocked(executeCommand).mockResolvedValueOnce(JSON.stringify([{ branch: 'x', path: '/p' }]));
    await expect(resolveWorktreePathForBranch('/repo', 'missing')).rejects.toThrow(/did not report a worktree path/);
  });

  it('ensureWtWorktreeForRouter passes allowNoStdoutOnSuccess for wt switch', async () => {
    let createdBranch = '';
    vi.mocked(executeCommand).mockImplementation((cmd, args, opts) => {
      const argv = args as string[];
      if (cmd === 'git') {
        return Promise.resolve('/top\n');
      }
      if (cmd === 'wt' && argv.includes('switch')) {
        expect(opts).toEqual(expect.objectContaining({ allowNoStdoutOnSuccess: true }));
        const i = argv.indexOf('--create');
        if (i >= 0) {
          createdBranch = argv[i + 1] ?? '';
        }
        return Promise.resolve('');
      }
      if (cmd === 'wt' && argv.includes('list')) {
        return Promise.resolve(JSON.stringify([{ branch: createdBranch, path: '/wt-ephemeral' }]));
      }
      return Promise.resolve('');
    });

    const r = await ensureWtWorktreeForRouter({ startCwd: '/start' });
    expect(r.gitTopLevel).toBe('/top');
    expect(r.branch).toMatch(/^agentmux-router-[0-9a-f]+$/);
    expect(r.worktreePath).toBe('/wt-ephemeral');

    const wtSwitch = vi.mocked(executeCommand).mock.calls.find(
      (c) => c[0] === 'wt' && (c[1] as string[]).includes('switch') && !(c[1] as string[]).includes('list'),
    );
    expect(wtSwitch?.[1]).toContain('--create');
    expect(wtSwitch?.[1]).toContain('--yes');
    expect(wtSwitch?.[1]).toContain('--no-verify');
    expect(wtSwitch?.[2]).toEqual(expect.objectContaining({ allowNoStdoutOnSuccess: true }));
  });

  it('ensureWtWorktreeForRouter switches existing branch without --create', async () => {
    vi.mocked(executeCommand)
      .mockResolvedValueOnce('/top\n')
      .mockResolvedValueOnce('')
      .mockResolvedValueOnce('')
      .mockResolvedValueOnce(JSON.stringify([{ branch: 'existing', path: '/wt2' }]));

    const r = await ensureWtWorktreeForRouter({ startCwd: '/start', worktreeBranch: 'existing' });
    expect(r).toEqual({ gitTopLevel: '/top', branch: 'existing', worktreePath: '/wt2' });

    const wtSwitch = vi.mocked(executeCommand).mock.calls.find(
      (c) => c[0] === 'wt' && (c[1] as string[]).includes('switch'),
    );
    expect(wtSwitch?.[1]).not.toContain('--create');
    expect(wtSwitch?.[1]).toContain('existing');
    expect(wtSwitch?.[2]).toEqual(expect.objectContaining({ allowNoStdoutOnSuccess: true }));
  });

  it('ensureWtWorktreeForRouter passes --base when creating a new named branch', async () => {
    vi.mocked(executeCommand)
      .mockResolvedValueOnce('/top\n')
      .mockRejectedValueOnce(new Error('no ref'))
      .mockResolvedValueOnce('')
      .mockResolvedValueOnce(JSON.stringify([{ branch: 'newbranch', path: '/wt3' }]));

    const r = await ensureWtWorktreeForRouter({
      startCwd: '/start',
      worktreeBranch: 'newbranch',
      baseBranch: 'main',
    });
    expect(r.worktreePath).toBe('/wt3');

    const wtSwitch = vi.mocked(executeCommand).mock.calls.find(
      (c) => c[0] === 'wt' && (c[1] as string[]).includes('switch'),
    );
    expect(wtSwitch?.[1]).toContain('--create');
    expect(wtSwitch?.[1]).toContain('--base');
    expect(wtSwitch?.[1]).toContain('main');
    expect(wtSwitch?.[2]).toEqual(expect.objectContaining({ allowNoStdoutOnSuccess: true }));
  });
});
