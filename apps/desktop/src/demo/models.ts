import type { ModelInfo, ProjectSettings } from '@veeria/contracts';

const m = (provider: string, model: string, name: string, free: boolean, role = 'strong'): ModelInfo => ({
  provider, model, name, free, role, privacy: free ? 'private' : 'retained',
});

export const DEMO_MODELS: ModelInfo[] = [
  m('opencode', 'big-pickle', 'Big Pickle', true),
  m('opencode', 'deepseek-v4.1-flash-free', 'DeepSeek V4.1 Flash', true, 'fast'),
  m('opencode', 'mimo-v2.6-flash-free', 'MiMo V2.6 Flash', true, 'fast'),
  m('openrouter', 'qwen/qwen3-coder:free', 'Qwen3 Coder (free)', true),
  m('openrouter', 'anthropic/claude-sonnet-5.5', 'Claude Sonnet 5.5', false),
];

export const DEMO_SETTINGS: ProjectSettings = {
  answersRequired: false,
  autoApplyMechanical: true,
  explanationDepth: 'brief',
  riskyPaths: [],
  reviewEverything: false,
  model: 'opencode/big-pickle',
  fastModel: 'opencode/deepseek-v4.1-flash-free',
  fallbackModels: [],
};
