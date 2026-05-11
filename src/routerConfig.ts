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

export type RouterBackend = 'gemini' | 'opencode' | 'cursor';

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
      label: 'Copilot GPT-5 mini',
      toolName: 'Ask-OpenCode',
      backend: 'opencode',
      model: 'github-copilot/gpt-5-mini',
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
      label: 'Copilot GPT-5 mini',
      toolName: 'Ask-OpenCode',
      backend: 'opencode',
      model: 'github-copilot/gpt-5-mini',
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
      label: 'Copilot GPT-5 mini',
      toolName: 'Ask-OpenCode',
      backend: 'opencode',
      model: 'github-copilot/gpt-5-mini',
    },
  ],
  medium: [
    {
      label: 'Ring 2.6 1T',
      toolName: 'Ask-OpenCode',
      backend: 'opencode',
      model: 'opencode/ring-2.6-1t',
    },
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
      label: 'Cursor GPT-5.5 low',
      toolName: 'Ask-Cursor',
      backend: 'cursor',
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
      label: 'Copilot GPT-5 mini',
      toolName: 'Ask-OpenCode',
      backend: 'opencode',
      model: 'github-copilot/gpt-5-mini',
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
      extraArgs: { reasoningEffort: 'xhigh' },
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
      extraArgs: { reasoningEffort: 'xhigh' },
    },
    {
      label: 'Gemini 3.1 Pro preview',
      toolName: 'Ask-Gemini',
      backend: 'gemini',
      model: 'gemini-3.1-pro-preview',
    },
  ],
};
