import { mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { getRouterTiers, ROUTER_TIERS } from '../src/routerConfig.js';

describe('routerConfig', () => {
  it('uses built-in tiers by default', () => {
    expect(getRouterTiers({})).toBe(ROUTER_TIERS);
  });

  it('overrides selected tiers from AGENTMUX_ROUTER_CONFIG', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'agentmux-router-'));
    const configPath = path.join(dir, 'router.json');
    writeFileSync(
      configPath,
      JSON.stringify({
        medium: [
          {
            label: 'Local OpenCode model',
            toolName: 'Ask-OpenCode',
            backend: 'opencode',
            model: 'local/model',
            extraArgs: { variant: 'xhigh' },
          },
        ],
      }),
    );

    const tiers = getRouterTiers({ AGENTMUX_ROUTER_CONFIG: configPath });

    expect(tiers.medium).toEqual([
      {
        label: 'Local OpenCode model',
        toolName: 'Ask-OpenCode',
        backend: 'opencode',
        model: 'local/model',
        extraArgs: { variant: 'xhigh' },
      },
    ]);
    expect(tiers.high).toBe(ROUTER_TIERS.high);
  });

  it('rejects unknown tier names', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'agentmux-router-'));
    const configPath = path.join(dir, 'router.json');
    writeFileSync(configPath, JSON.stringify({ impossible: [] }));

    expect(() => getRouterTiers({ AGENTMUX_ROUTER_CONFIG: configPath })).toThrow(/unknown tier/);
  });
});
