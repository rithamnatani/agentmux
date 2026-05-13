import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFile, readdir, stat } from 'fs/promises';
import path from 'path';
import { z } from 'zod';
import * as worktrunkIsolation from '../../src/utils/worktrunkIsolation.js';
import {
  askSubagentTool,
  classifyRouterTier,
  executeRouterTier,
  routerTierTools,
  startDetachedRouterTier,
} from '../../src/tools/ask-router.tool.js';
import { toolRegistry, type UnifiedTool } from '../../src/tools/registry.js';
import { getRunsDir } from '../../src/service/paths.js';

const noIsolate = { isolate: false as const };

async function findLatestRouterRecordByPrompt(prompt: string) {
  const runsDir = getRunsDir();
  const files = (await readdir(runsDir)).filter((file) => file.endsWith('.json'));
  const stats = await Promise.all(files.map(async (file) => ({
    file,
    mtime: (await stat(path.join(runsDir, file))).mtimeMs,
  })));
  stats.sort((a, b) => b.mtime - a.mtime);
  for (const entry of stats) {
    const record = JSON.parse(await readFile(path.join(runsDir, entry.file), 'utf-8'));
    if (record.kind === 'router' && record.prompt_tail === prompt) {
      return record;
    }
  }
  throw new Error(`Router record not found for prompt: ${prompt}`);
}

function inferCategoryFromToolName(name: string): UnifiedTool['category'] {
  if (name === 'Ask-Gemini') return 'gemini';
  if (name === 'Ask-Codex') return 'codex';
  if (name === 'Ask-Cursor') return 'cursor';
  if (name === 'Ask-OpenCode') return 'opencode';
  if (name === 'Ask-Claude') return 'claude';
  return 'utility';
}

function makeBackendTool(name: string, execute = vi.fn().mockResolvedValue(`${name} ok`)): UnifiedTool {
  return {
    name,
    description: name,
    zodSchema: z.object({ prompt: z.string(), model: z.string() }),
    category: inferCategoryFromToolName(name),
    execute,
  } as UnifiedTool;
}

describe('ask router tools', () => {
  let savedRegistry: UnifiedTool[];

  beforeEach(() => {
    savedRegistry = [...toolRegistry];
    toolRegistry.length = 0;
  });

  afterEach(() => {
    toolRegistry.length = 0;
    toolRegistry.push(...savedRegistry);
  });

  it('classifies normal prompts into regular tiers', () => {
    expect(classifyRouterTier('quick question')).toBe('low');
    expect(classifyRouterTier('implement tests for this parser')).toBe('medium');
    expect(classifyRouterTier('debug a complex integration failure')).toBe('high');
    expect(classifyRouterTier('critical production security architecture review')).toBe('crucial');
  });

  it('classifies huge prompts into huge tiers', () => {
    expect(classifyRouterTier('quick summary across a huge repo')).toBe('huge-trivial');
    expect(classifyRouterTier('implement migration across a large codebase')).toBe('huge-medium');
    expect(classifyRouterTier('hard architecture refactor across a monorepo')).toBe('huge-hard');
    expect(classifyRouterTier('small task', true)).toBe('huge-trivial');
  });

  it('routes a fixed tier to the first available candidate', async () => {
    const askGemini = vi.fn().mockResolvedValue('gemini result');
    toolRegistry.push(makeBackendTool('Ask-Gemini', askGemini));

    const result = await executeRouterTier('low', 'do a low task', undefined, noIsolate);

    expect(askGemini).toHaveBeenCalledWith(
      expect.objectContaining({ prompt: expect.stringContaining('do a low task'), model: 'gemini-3-flash-preview' }),
      undefined,
    );
    expect(result).toContain('Router tier: low');
    expect(result).toContain('Selected: Gemini Flash');
    expect(result).toContain('gemini result');
  });

  it('skips unavailable candidates and uses the next backend', async () => {
    const askOpenCode = vi.fn().mockResolvedValue('opencode result');
    toolRegistry.push(makeBackendTool('Ask-OpenCode', askOpenCode));

    const result = await executeRouterTier('low', 'do a low task', undefined, noIsolate);

    expect(askOpenCode).toHaveBeenCalledWith(
      expect.objectContaining({
        prompt: expect.stringContaining('do a low task'),
        model: 'github-copilot/gpt-5-mini',
        variant: 'xhigh',
      }),
      undefined,
    );
    expect(result).toContain('Ask-Gemini');
    expect(result).toContain('skipped; backend tool is unavailable');
    expect(result).toContain('opencode result');
  });

  it('falls back on quota failures only', async () => {
    const askGemini = vi.fn().mockRejectedValue(new Error('quota exceeded'));
    const askOpenCode = vi.fn().mockResolvedValue('fallback result');
    toolRegistry.push(
      makeBackendTool('Ask-Gemini', askGemini),
      makeBackendTool('Ask-OpenCode', askOpenCode),
    );

    const result = await executeRouterTier('trivial', 'hello', undefined, noIsolate);

    expect(askOpenCode).toHaveBeenCalledOnce();
    expect(result).toContain('quota fallback');
    expect(result).toContain('fallback result');
  });

  it('falls back on model-not-found failures', async () => {
    const askOpenCode = vi.fn().mockRejectedValue(new Error('Model not found: opencode/ring-2.6-1t. Did you mean: ring-2.6-1t-free?'));
    const askGemini = vi.fn().mockResolvedValue('gemini fallback result');
    toolRegistry.push(makeBackendTool('Ask-OpenCode', askOpenCode), makeBackendTool('Ask-Gemini', askGemini));

    const result = await executeRouterTier('medium', 'implement this feature', undefined, noIsolate);

    expect(askGemini).toHaveBeenCalledOnce();
    expect(result).toContain('model_unavailable fallback');
    expect(result).toContain('gemini fallback result');
  });

  it('does not hide non-quota failures', async () => {
    const askGemini = vi.fn().mockRejectedValue(new Error('model rejected prompt'));
    const askOpenCode = vi.fn().mockResolvedValue('fallback result');
    toolRegistry.push(
      makeBackendTool('Ask-Gemini', askGemini),
      makeBackendTool('Ask-OpenCode', askOpenCode),
    );

    await expect(executeRouterTier('trivial', 'hello', undefined, noIsolate)).rejects.toThrow(/router_run_id|model rejected prompt/);
    expect(askOpenCode).not.toHaveBeenCalled();
  });

  it('uses Codex GPT-5.4 mini medium as the third medium fallback', async () => {
    const askOpenCode = vi.fn().mockRejectedValue(new Error('quota exceeded'));
    const askGemini = vi.fn().mockRejectedValue(new Error('rate limit exceeded'));
    const askCodex = vi.fn().mockResolvedValue('codex fallback result');
    toolRegistry.push(
      makeBackendTool('Ask-OpenCode', askOpenCode),
      makeBackendTool('Ask-Gemini', askGemini),
      makeBackendTool('Ask-Codex', askCodex),
    );

    const result = await executeRouterTier('medium', 'implement this feature', undefined, noIsolate);

    expect(askCodex).toHaveBeenCalledWith(
      expect.objectContaining({ prompt: expect.stringContaining('implement this feature'), model: 'gpt-5.4-mini-medium' }),
      undefined,
    );
    expect(result).toContain('Selected: Codex GPT-5.4 mini medium');
    expect(result).toContain('codex fallback result');
  });

  it('uses Ring 2.6 1T free as the first medium candidate', async () => {
    const askOpenCode = vi.fn().mockResolvedValue('ring result');
    toolRegistry.push(makeBackendTool('Ask-OpenCode', askOpenCode));

    const result = await executeRouterTier('medium', 'implement this feature', undefined, noIsolate);

    expect(askOpenCode).toHaveBeenCalledWith(
      expect.objectContaining({ model: 'opencode/ring-2.6-1t-free' }),
      undefined,
    );
    expect(result).toContain('Selected: Ring 2.6 1T');
  });

  it('Ask-Subagent classifies then executes', async () => {
    const askCodex = vi.fn().mockResolvedValue('codex result');
    toolRegistry.push(makeBackendTool('Ask-Codex', askCodex));

    const result = await askSubagentTool.execute({ prompt: 'critical architecture review', isolate: false, detach: false });

    expect(askCodex).toHaveBeenCalledWith(
      expect.objectContaining({
        prompt: expect.stringContaining('critical architecture review'),
        model: 'gpt-5.5-low',
      }),
      undefined,
    );
    expect(result).toContain('Router tier: crucial');
  });

  it('exports all forced tier tools', () => {
    expect(routerTierTools.map((tool) => tool.name)).toEqual([
      'Ask-Default',
      'Ask-Trivial',
      'Ask-Low',
      'Ask-Medium',
      'Ask-High',
      'Ask-Crucial',
      'Ask-Huge-Trivial',
      'Ask-Huge-Medium',
      'Ask-Huge-Hard',
    ]);
  });

  it('describes crucial tier as rare and highest-stakes', () => {
    const crucial = routerTierTools.find((t) => t.name === 'Ask-Crucial');
    expect(crucial?.description.toLowerCase()).toMatch(/extremely rare|highest-stakes/);
    const hugeHard = routerTierTools.find((t) => t.name === 'Ask-Huge-Hard');
    expect(hugeHard?.description.toLowerCase()).toMatch(/huge|compaction|iterative|context|footprint/);
  });

  it('with isolation on, propagates cwd and preamble to the first backend', async () => {
    const spy = vi.spyOn(worktrunkIsolation, 'ensureWtWorktreeForRouter').mockResolvedValue({
      worktreePath: '/tmp/router-wt',
      branch: 'router-test-branch',
      gitTopLevel: '/repo',
    });
    const askGemini = vi.fn().mockResolvedValue('ok');
    toolRegistry.push(makeBackendTool('Ask-Gemini', askGemini));

    await executeRouterTier('high', 'task', undefined, { isolate: true });

    expect(spy).toHaveBeenCalled();
    expect(askGemini).toHaveBeenCalledWith(
      expect.objectContaining({
        prompt: expect.stringMatching(/Worktree path: \/tmp\/router-wt/),
        model: 'gemini-3.1-pro-preview',
      }),
      expect.objectContaining({ cwd: '/tmp/router-wt' }),
    );
    expect(askGemini.mock.calls[0]?.[0].prompt).toContain('/tmp/router-wt/AGENTMUX_HANDOFF.md');
    const handoff = await readFile('/tmp/router-wt/AGENTMUX_HANDOFF.md', 'utf-8');
    expect(handoff).toContain('# AgentMux Handoff');
    expect(handoff).toContain('Cleanup after review');

    spy.mockRestore();
  });

  it('readonly mode prepends read-only instructions and records the router run', async () => {
    const askGemini = vi.fn().mockResolvedValue('readonly result');
    toolRegistry.push(makeBackendTool('Ask-Gemini', askGemini));

    const result = await executeRouterTier('high', 'investigate this', undefined, {
      isolate: false,
      readonly: true,
    });

    expect(askGemini).toHaveBeenCalledWith(
      expect.objectContaining({
        prompt: expect.stringContaining('Router mode: investigate/read-only. Do not edit files.'),
      }),
      undefined,
    );

    const runId = result.match(/Router run: ([0-9a-f-]+)/)?.[1];
    expect(runId).toBeTruthy();
    const runRecord = JSON.parse(await readFile(path.join(getRunsDir(), `${runId}.json`), 'utf-8'));
    expect(runRecord).toMatchObject({
      kind: 'router',
      status: 'completed',
      mode: 'investigate',
      selected: {
        model: 'gemini-3.1-pro-preview',
      },
    });
    expect(runRecord.recovery.inspect_run).toContain('Get-Run');
  });

  it('records selected candidate before a backend finishes', async () => {
    let resolveBackend!: (value: string) => void;
    const backendPromise = new Promise<string>((resolve) => {
      resolveBackend = resolve;
    });
    const askGemini = vi.fn().mockReturnValue(backendPromise);
    toolRegistry.push(makeBackendTool('Ask-Gemini', askGemini));

    const prompt = `investigate this ${Date.now()}`;
    const routerPromise = executeRouterTier('high', prompt, undefined, noIsolate);
    await vi.waitFor(() => expect(askGemini).toHaveBeenCalledOnce());

    const record = await findLatestRouterRecordByPrompt(prompt);
    expect(record).toMatchObject({
      kind: 'router',
      status: 'running',
      selected: {
        model: 'gemini-3.1-pro-preview',
      },
    });

    resolveBackend('done');
    await expect(routerPromise).resolves.toContain('done');
  });

  it('starts a detached router run and returns before backend completion', async () => {
    let resolveBackend!: (value: string) => void;
    const backendPromise = new Promise<string>((resolve) => {
      resolveBackend = resolve;
    });
    const askGemini = vi.fn().mockReturnValue(backendPromise);
    toolRegistry.push(makeBackendTool('Ask-Gemini', askGemini));

    const result = startDetachedRouterTier('high', `detached investigate ${Date.now()}`, undefined, noIsolate);

    expect(result).toContain('Detached router run started:');
    await vi.waitFor(() => expect(askGemini).toHaveBeenCalledOnce());

    resolveBackend('detached done');
    await vi.waitFor(async () => {
      const runId = result.match(/started: ([0-9a-f-]+)/)?.[1];
      expect(runId).toBeTruthy();
      const record = JSON.parse(await readFile(path.join(getRunsDir(), `${runId}.json`), 'utf-8'));
      expect(record).toMatchObject({
        kind: 'router',
        status: 'completed',
        selected: {
          model: 'gemini-3.1-pro-preview',
        },
      });
    });
  });

  it('router tier tool detaches by default', async () => {
    let resolveBackend!: (value: string) => void;
    const backendPromise = new Promise<string>((resolve) => {
      resolveBackend = resolve;
    });
    const askGemini = vi.fn().mockReturnValue(backendPromise);
    toolRegistry.push(makeBackendTool('Ask-Gemini', askGemini));

    const askHigh = routerTierTools.find((tool) => tool.name === 'Ask-High');
    const result = await askHigh!.execute({ prompt: `default detach ${Date.now()}`, isolate: false });

    expect(result).toContain('Detached router run started:');
    await vi.waitFor(() => expect(askGemini).toHaveBeenCalledOnce());
    resolveBackend('done');
  });

  it('with isolation on, sets Cursor workspace, trust, force, and cwd after quota fallback on high tier', async () => {
    const spy = vi.spyOn(worktrunkIsolation, 'ensureWtWorktreeForRouter').mockResolvedValue({
      worktreePath: '/tmp/router-wt',
      branch: 'router-test-branch',
      gitTopLevel: '/repo',
    });
    const askGemini = vi.fn().mockRejectedValue(new Error('quota exceeded'));
    const askCursor = vi.fn().mockResolvedValue('cursor ok');
    toolRegistry.push(makeBackendTool('Ask-Gemini', askGemini), makeBackendTool('Ask-Cursor', askCursor));

    await executeRouterTier('high', 'task2', undefined, { isolate: true });

    expect(askCursor).toHaveBeenCalledWith(
      expect.objectContaining({
        model: 'composer-2',
        workspace: '/tmp/router-wt',
        trust: true,
        force: true,
        prompt: expect.stringMatching(/Git branch: router-test-branch/),
      }),
      expect.objectContaining({ cwd: '/tmp/router-wt' }),
    );

    spy.mockRestore();
  });

  it('medium tier uses gemini-3.1-pro-preview after OpenCode quota failure', async () => {
    const askOpenCode = vi.fn().mockRejectedValue(new Error('quota exceeded'));
    const askGemini = vi.fn().mockResolvedValue('gemini ok');
    toolRegistry.push(makeBackendTool('Ask-OpenCode', askOpenCode), makeBackendTool('Ask-Gemini', askGemini));

    const result = await executeRouterTier('medium', 'implement this feature', undefined, noIsolate);

    expect(askGemini).toHaveBeenCalledWith(
      expect.objectContaining({ model: 'gemini-3.1-pro-preview' }),
      undefined,
    );
    expect(result).toContain('gemini-3.1-pro-preview');
  });

  it('high tier uses gemini-3.1-pro-preview as first candidate', async () => {
    const askGemini = vi.fn().mockResolvedValue('ok');
    toolRegistry.push(makeBackendTool('Ask-Gemini', askGemini));

    await executeRouterTier('high', 'debug a complex integration failure', undefined, noIsolate);

    expect(askGemini).toHaveBeenCalledWith(
      expect.objectContaining({ model: 'gemini-3.1-pro-preview' }),
      undefined,
    );
  });

  it('crucial tier falls back to gemini-3.1-pro-preview after Codex quota failure', async () => {
    const askCodex = vi.fn().mockRejectedValue(new Error('resource exhausted'));
    const askGemini = vi.fn().mockResolvedValue('gemini ok');
    toolRegistry.push(makeBackendTool('Ask-Codex', askCodex), makeBackendTool('Ask-Gemini', askGemini));

    const result = await executeRouterTier('crucial', 'critical production security review', undefined, noIsolate);

    expect(askGemini).toHaveBeenCalledWith(
      expect.objectContaining({ model: 'gemini-3.1-pro-preview' }),
      undefined,
    );
    expect(result).toContain('gemini-3.1-pro-preview');
  });

  it('with isolation on, third medium candidate runs Codex in the worktree cwd', async () => {
    const spy = vi.spyOn(worktrunkIsolation, 'ensureWtWorktreeForRouter').mockResolvedValue({
      worktreePath: '/tmp/router-wt-medium',
      branch: 'router-medium-branch',
      gitTopLevel: '/repo',
    });
    const askOpenCode = vi.fn().mockRejectedValue(new Error('quota exceeded'));
    const askGemini = vi.fn().mockRejectedValue(new Error('rate limit exceeded'));
    const askCodex = vi.fn().mockResolvedValue('codex ok');
    toolRegistry.push(
      makeBackendTool('Ask-OpenCode', askOpenCode),
      makeBackendTool('Ask-Gemini', askGemini),
      makeBackendTool('Ask-Codex', askCodex),
    );

    await executeRouterTier('medium', 'implement this feature', undefined, { isolate: true });

    expect(askCodex).toHaveBeenCalledWith(
      expect.objectContaining({
        model: 'gpt-5.4-mini-medium',
        prompt: expect.stringMatching(/Worktree path: \/tmp\/router-wt-medium/),
      }),
      expect.objectContaining({ cwd: '/tmp/router-wt-medium' }),
    );

    spy.mockRestore();
  });

  it('with isolation on, crucial tier runs Codex first in the worktree cwd', async () => {
    const spy = vi.spyOn(worktrunkIsolation, 'ensureWtWorktreeForRouter').mockResolvedValue({
      worktreePath: '/tmp/router-wt-crucial',
      branch: 'router-crucial-branch',
      gitTopLevel: '/repo',
    });
    const askCodex = vi.fn().mockRejectedValue(new Error('quota exceeded'));
    const askGemini = vi.fn().mockResolvedValue('gemini ok');
    toolRegistry.push(makeBackendTool('Ask-Codex', askCodex), makeBackendTool('Ask-Gemini', askGemini));

    await executeRouterTier('crucial', 'critical production incident', undefined, { isolate: true });

    expect(askCodex).toHaveBeenCalledWith(
      expect.objectContaining({
        model: 'gpt-5.5-low',
        prompt: expect.stringMatching(/Worktree path: \/tmp\/router-wt-crucial/),
      }),
      expect.objectContaining({ cwd: '/tmp/router-wt-crucial' }),
    );

    spy.mockRestore();
  });

  it('when host is Cursor, high tier skips Cursor fallback after gemini fails', async () => {
    const askGemini = vi.fn().mockRejectedValue(new Error('quota exceeded'));
    const askCursor = vi.fn().mockResolvedValue('cursor ok');
    toolRegistry.push(makeBackendTool('Ask-Gemini', askGemini), makeBackendTool('Ask-Cursor', askCursor));

    await expect(executeRouterTier('high', 'task', { clientName: 'Cursor' }, noIsolate)).rejects.toThrow(
      /No available router candidate/,
    );
    expect(askCursor).not.toHaveBeenCalled();
  });

  it('skips the host client own CLI in the router chain', async () => {
    const askCodex = vi.fn().mockResolvedValue('should not run');
    const askGemini = vi.fn().mockResolvedValue('gemini ok');
    toolRegistry.push(makeBackendTool('Ask-Codex', askCodex), makeBackendTool('Ask-Gemini', askGemini));

    const result = await executeRouterTier(
      'crucial',
      'critical production security review',
      { clientName: 'codex-mcp-client' },
      noIsolate,
    );

    expect(askCodex).not.toHaveBeenCalled();
    expect(askGemini).toHaveBeenCalled();
    expect(result).toContain('excluded for host MCP client');
  });
});
