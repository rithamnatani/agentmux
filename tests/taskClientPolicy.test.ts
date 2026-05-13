import { describe, it, expect, afterEach } from 'vitest';
import {
  prefersAutomaticToolTasks,
  shouldAdvertiseTaskRequiredForListTools,
} from '../src/taskClientPolicy.js';

describe('taskClientPolicy', () => {
  const saved = process.env.AGENTMUX_AUTO_TASK_CLIENTS;

  afterEach(() => {
    if (saved === undefined) {
      delete process.env.AGENTMUX_AUTO_TASK_CLIENTS;
    } else {
      process.env.AGENTMUX_AUTO_TASK_CLIENTS = saved;
    }
  });

  it('prefers tasks for Cursor', () => {
    expect(prefersAutomaticToolTasks('Cursor')).toBe(true);
    expect(prefersAutomaticToolTasks('cursor')).toBe(true);
  });

  it('honors AGENTMUX_AUTO_TASK_CLIENTS', () => {
    process.env.AGENTMUX_AUTO_TASK_CLIENTS = 'my-client,other';
    expect(prefersAutomaticToolTasks('my-client')).toBe(true);
    expect(prefersAutomaticToolTasks('Other')).toBe(true);
    expect(prefersAutomaticToolTasks('codex-mcp-client')).toBe(false);
  });

  it('supports all wildcard', () => {
    process.env.AGENTMUX_AUTO_TASK_CLIENTS = 'all';
    expect(prefersAutomaticToolTasks('anything')).toBe(true);
  });

  it('advertises required tasks only for preferred clients and ask-class tools', () => {
    const askLike = { execution: { taskSupport: 'optional' as const }, timeoutClass: 'ask' as const };
    expect(shouldAdvertiseTaskRequiredForListTools('Cursor', askLike)).toBe(true);
    expect(shouldAdvertiseTaskRequiredForListTools('codex-mcp-client', askLike)).toBe(false);
    expect(shouldAdvertiseTaskRequiredForListTools('Cursor', { execution: { taskSupport: 'forbidden' }, timeoutClass: 'ask' })).toBe(false);
    expect(shouldAdvertiseTaskRequiredForListTools('Cursor', { execution: { taskSupport: 'optional' }, timeoutClass: 'help' })).toBe(false);
  });
});
