import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { z } from 'zod';
import * as worktrunkIsolation from '../../src/utils/worktrunkIsolation.js';
import {
  askSubagentTool,
  classifyRouterTier,
  executeRouterTier,
  routerTierTools,
} from '../../src/tools/ask-router.tool.js';
import { toolRegistry, type UnifiedTool } from '../../src/tools/registry.js';

const noIsolate = { isolate: false as const };

function makeBackendTool(name: string, execute = vi.fn().mockResolvedValue(`${name} ok`)): UnifiedTool {
  return {
    name,
    description: name,
    zodSchema: z.object({ prompt: z.string(), model: z.string() }),
    category: 'utility',
    execute,
  };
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
      expect.objectContaining({ prompt: expect.stringContaining('do a low task'), model: 'github-copilot/gpt-5-mini' }),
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

  it('does not hide non-quota failures', async () => {
    const askGemini = vi.fn().mockRejectedValue(new Error('model rejected prompt'));
    const askOpenCode = vi.fn().mockResolvedValue('fallback result');
    toolRegistry.push(
      makeBackendTool('Ask-Gemini', askGemini),
      makeBackendTool('Ask-OpenCode', askOpenCode),
    );

    await expect(executeRouterTier('trivial', 'hello', undefined, noIsolate)).rejects.toThrow('model rejected prompt');
    expect(askOpenCode).not.toHaveBeenCalled();
  });

  it('uses Cursor Composer 2 as the third medium fallback', async () => {
    const askOpenCode = vi.fn().mockRejectedValue(new Error('quota exceeded'));
    const askGemini = vi.fn().mockRejectedValue(new Error('rate limit exceeded'));
    const askCursor = vi.fn().mockResolvedValue('cursor fallback result');
    toolRegistry.push(
      makeBackendTool('Ask-OpenCode', askOpenCode),
      makeBackendTool('Ask-Gemini', askGemini),
      makeBackendTool('Ask-Cursor', askCursor),
    );

    const result = await executeRouterTier('medium', 'implement this feature', undefined, noIsolate);

    expect(askCursor).toHaveBeenCalledWith(
      expect.objectContaining({ prompt: expect.stringContaining('implement this feature'), model: 'composer-2' }),
      undefined,
    );
    expect(result).toContain('Selected: Cursor Composer 2');
    expect(result).toContain('cursor fallback result');
  });

  it('Ask-Subagent classifies then executes', async () => {
    const askCursor = vi.fn().mockResolvedValue('cursor result');
    toolRegistry.push(makeBackendTool('Ask-Cursor', askCursor));

    const result = await askSubagentTool.execute({ prompt: 'critical architecture review', isolate: false });

    expect(askCursor).toHaveBeenCalledWith(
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

    spy.mockRestore();
  });

  it('with isolation on, sets Cursor workspace, trust, force, and cwd after quota fallback', async () => {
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

  it('crucial tier falls back to gemini-3.1-pro-preview after Cursor quota failure', async () => {
    const askCursor = vi.fn().mockRejectedValue(new Error('resource exhausted'));
    const askGemini = vi.fn().mockResolvedValue('gemini ok');
    toolRegistry.push(makeBackendTool('Ask-Cursor', askCursor), makeBackendTool('Ask-Gemini', askGemini));

    const result = await executeRouterTier('crucial', 'critical production security review', undefined, noIsolate);

    expect(askGemini).toHaveBeenCalledWith(
      expect.objectContaining({ model: 'gemini-3.1-pro-preview' }),
      undefined,
    );
    expect(result).toContain('gemini-3.1-pro-preview');
  });

  it('with isolation on, third medium candidate passes workspace, trust, and force to Cursor', async () => {
    const spy = vi.spyOn(worktrunkIsolation, 'ensureWtWorktreeForRouter').mockResolvedValue({
      worktreePath: '/tmp/router-wt-medium',
      branch: 'router-medium-branch',
      gitTopLevel: '/repo',
    });
    const askOpenCode = vi.fn().mockRejectedValue(new Error('quota exceeded'));
    const askGemini = vi.fn().mockRejectedValue(new Error('rate limit exceeded'));
    const askCursor = vi.fn().mockResolvedValue('cursor ok');
    toolRegistry.push(
      makeBackendTool('Ask-OpenCode', askOpenCode),
      makeBackendTool('Ask-Gemini', askGemini),
      makeBackendTool('Ask-Cursor', askCursor),
    );

    await executeRouterTier('medium', 'implement this feature', undefined, { isolate: true });

    expect(askCursor).toHaveBeenCalledWith(
      expect.objectContaining({
        model: 'composer-2',
        workspace: '/tmp/router-wt-medium',
        trust: true,
        force: true,
        prompt: expect.stringMatching(/Worktree path: \/tmp\/router-wt-medium/),
      }),
      expect.objectContaining({ cwd: '/tmp/router-wt-medium' }),
    );

    spy.mockRestore();
  });

  it('with isolation on, crucial tier passes trust, force, and workspace to Cursor on first attempt', async () => {
    const spy = vi.spyOn(worktrunkIsolation, 'ensureWtWorktreeForRouter').mockResolvedValue({
      worktreePath: '/tmp/router-wt-crucial',
      branch: 'router-crucial-branch',
      gitTopLevel: '/repo',
    });
    const askCursor = vi.fn().mockRejectedValue(new Error('quota exceeded'));
    const askGemini = vi.fn().mockResolvedValue('gemini ok');
    toolRegistry.push(makeBackendTool('Ask-Cursor', askCursor), makeBackendTool('Ask-Gemini', askGemini));

    await executeRouterTier('crucial', 'critical production incident', undefined, { isolate: true });

    expect(askCursor).toHaveBeenCalledWith(
      expect.objectContaining({
        model: 'gpt-5.5-low',
        workspace: '/tmp/router-wt-crucial',
        trust: true,
        force: true,
      }),
      expect.objectContaining({ cwd: '/tmp/router-wt-crucial' }),
    );

    spy.mockRestore();
  });
});
