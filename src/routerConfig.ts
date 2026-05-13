import { readFileSync } from 'node:fs';

import type { ToolArguments } from './constants.js';

export type RouterTier =
  | 'default'
  | 'trivial'
  | 'low'
  | 'medium'
  | 'high'
  | 'crucial'
  | 'huge-trivial'
  | 'huge-medium'
  | 'huge-hard';

export type RouterBackend = 'gemini' | 'opencode' | 'cursor' | 'codex';

export interface RouterCandidate {
  label: string;
  toolName: string;
  backend: RouterBackend;
  model: string;
  extraArgs?: ToolArguments;
}

export const ROUTER_TIER_ORDER: RouterTier[] = [
  'default',
  'trivial',
  'low',
  'medium',
  'high',
  'crucial',
  'huge-trivial',
  'huge-medium',
  'huge-hard',
];

export const ROUTER_TIERS: Record<RouterTier, RouterCandidate[]> = {
  default: [
    {
      label: 'Gemini Flash Lite',
      toolName: 'Ask-Gemini',
      backend: 'gemini',
      model: 'gemini-3.1-flash-lite-preview',
    },
    {
      label: 'Copilot GPT-5 mini xhigh',
      toolName: 'Ask-OpenCode',
      backend: 'opencode',
      model: 'github-copilot/gpt-5-mini',
      extraArgs: { variant: 'xhigh' },
    },
  ],
  trivial: [
    {
      label: 'Gemini Flash Lite',
      toolName: 'Ask-Gemini',
      backend: 'gemini',
      model: 'gemini-3.1-flash-lite-preview',
    },
    {
      label: 'Copilot GPT-5 mini xhigh',
      toolName: 'Ask-OpenCode',
      backend: 'opencode',
      model: 'github-copilot/gpt-5-mini',
      extraArgs: { variant: 'xhigh' },
    },
  ],
  low: [
    {
      label: 'Gemini Flash',
      toolName: 'Ask-Gemini',
      backend: 'gemini',
      model: 'gemini-3-flash-preview',
    },
    {
      label: 'Copilot GPT-5 mini xhigh',
      toolName: 'Ask-OpenCode',
      backend: 'opencode',
      model: 'github-copilot/gpt-5-mini',
      extraArgs: { variant: 'xhigh' },
    },
  ],
  medium: [
    {
      label: 'Ring 2.6 1T',
      toolName: 'Ask-OpenCode',
      backend: 'opencode',
      model: 'opencode/ring-2.6-1t-free',
    },
    {
      label: 'Gemini 3.1 Pro preview',
      toolName: 'Ask-Gemini',
      backend: 'gemini',
      model: 'gemini-3.1-pro-preview',
    },
    {
      label: 'Codex GPT-5.4 mini medium',
      toolName: 'Ask-Codex',
      backend: 'codex',
      model: 'gpt-5.4-mini-medium',
    },
  ],
  high: [
    {
      label: 'Gemini 3.1 Pro preview',
      toolName: 'Ask-Gemini',
      backend: 'gemini',
      model: 'gemini-3.1-pro-preview',
    },
    {
      label: 'Cursor Composer 2',
      toolName: 'Ask-Cursor',
      backend: 'cursor',
      model: 'composer-2',
    },
  ],
  crucial: [
    {
      label: 'Codex GPT-5.5 low',
      toolName: 'Ask-Codex',
      backend: 'codex',
      model: 'gpt-5.5-low',
    },
    {
      label: 'Gemini 3.1 Pro preview',
      toolName: 'Ask-Gemini',
      backend: 'gemini',
      model: 'gemini-3.1-pro-preview',
    },
  ],
  'huge-trivial': [
    {
      label: 'Copilot GPT-5 mini xhigh',
      toolName: 'Ask-OpenCode',
      backend: 'opencode',
      model: 'github-copilot/gpt-5-mini',
      extraArgs: { variant: 'xhigh' },
    },
    {
      label: 'Gemini Flash Lite',
      toolName: 'Ask-Gemini',
      backend: 'gemini',
      model: 'gemini-3.1-flash-lite-preview',
    },
  ],
  'huge-medium': [
    {
      label: 'Copilot GPT-5.4 mini xhigh',
      toolName: 'Ask-OpenCode',
      backend: 'opencode',
      model: 'github-copilot/gpt-5.4-mini',
      extraArgs: { variant: 'xhigh' },
    },
    {
      label: 'Gemini 3.1 Pro preview',
      toolName: 'Ask-Gemini',
      backend: 'gemini',
      model: 'gemini-3.1-pro-preview',
    },
  ],
  'huge-hard': [
    {
      label: 'Copilot GPT-5.2 Codex xhigh',
      toolName: 'Ask-OpenCode',
      backend: 'opencode',
      model: 'github-copilot/gpt-5.2-codex',
      extraArgs: { variant: 'xhigh' },
    },
    {
      label: 'Gemini 3.1 Pro preview',
      toolName: 'Ask-Gemini',
      backend: 'gemini',
      model: 'gemini-3.1-pro-preview',
    },
  ],
};

function isRouterTier(value: string): value is RouterTier {
  return ROUTER_TIER_ORDER.includes(value as RouterTier);
}

function isRouterCandidate(value: unknown): value is RouterCandidate {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<RouterCandidate>;
  return (
    typeof candidate.label === 'string' &&
    typeof candidate.toolName === 'string' &&
    typeof candidate.backend === 'string' &&
    ['gemini', 'opencode', 'cursor', 'codex'].includes(candidate.backend) &&
    typeof candidate.model === 'string' &&
    (candidate.extraArgs === undefined || (typeof candidate.extraArgs === 'object' && candidate.extraArgs !== null))
  );
}

function parseRouterTierOverrides(configPath: string): Partial<Record<RouterTier, RouterCandidate[]>> {
  const parsed = JSON.parse(readFileSync(configPath, 'utf-8')) as unknown;
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('router config must be a JSON object keyed by tier name');
  }

  const overrides: Partial<Record<RouterTier, RouterCandidate[]>> = {};
  for (const [tier, candidates] of Object.entries(parsed)) {
    if (!isRouterTier(tier)) {
      throw new Error(`router config contains unknown tier "${tier}"`);
    }
    if (!Array.isArray(candidates) || !candidates.every(isRouterCandidate)) {
      throw new Error(`router config tier "${tier}" must be an array of router candidates`);
    }
    overrides[tier] = candidates;
  }
  return overrides;
}

export function getRouterTiers(env: NodeJS.ProcessEnv = process.env): Record<RouterTier, RouterCandidate[]> {
  const configPath = env.AGENTMUX_ROUTER_CONFIG?.trim();
  if (!configPath) {
    return ROUTER_TIERS;
  }

  return {
    ...ROUTER_TIERS,
    ...parseRouterTierOverrides(configPath),
  };
}
