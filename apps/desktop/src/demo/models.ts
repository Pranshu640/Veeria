import type { AgentCli, ModelInfo, ProjectSettings } from '@veeria/contracts';

const m = (provider: string, model: string, name: string, free: boolean, role = 'strong'): ModelInfo => ({
  provider, model, name, free, role, privacy: free ? 'private' : 'retained',
});

export const DEMO_MODELS: ModelInfo[] = [
  m('opencode', 'big-pickle', 'Big Pickle', true),
  m('opencode', 'deepseek-v4.1-flash-free', 'DeepSeek V4.1 Flash', true, 'fast'),
  m('opencode', 'mimo-v2.6-flash-free', 'MiMo V2.6 Flash', true, 'fast'),
  m('openrouter', 'qwen/qwen3-coder:free', 'Qwen3 Coder (free)', true),
  m('openrouter', 'anthropic/claude-sonnet-5.5', 'Claude Sonnet 5.5', false),
  m('groq', 'openai/gpt-oss-120b', 'GPT OSS 120B', true),
  m('freeai', 'qwen7b', 'Qwen 7B', true, 'fast'),
  m('gmi', 'deepseek-ai/DeepSeek-V3.2', 'DeepSeek V3.2', false),
  m('anthropic', 'claude-opus-5-5', 'Claude Opus 5.5', false),
  m('codex', 'gpt-6.2-sol', 'GPT-6.2-Sol', false),
  m('claude-code', 'sonnet', 'Claude Sonnet (latest)', false),
  m('claude-code', 'opus', 'Claude Opus (latest)', false),
];

/** Key providers whose demo models show only once a key is "saved". */
export const DEMO_KEYED = ['openrouter', 'groq', 'freeai', 'gmi', 'anthropic'];

/** The demo computer has Codex and Claude Code signed in, Gemini CLI signed out. */
export const DEMO_AGENTS: AgentCli[] = [
  { id: 'codex', name: 'Codex', plan: 'ChatGPT plan', state: 'ready', detail: 'ChatGPT plus', fix: null },
  { id: 'claude-code', name: 'Claude Code', plan: 'Claude plan', state: 'ready', detail: null, fix: null },
  { id: 'gemini-cli', name: 'Gemini CLI', plan: 'Google account', state: 'signed-out', detail: null, fix: 'gemini (then choose Log in with Google)' },
  { id: 'antigravity', name: 'Antigravity', plan: 'Google account', state: 'not-installed', detail: null, fix: 'Install Antigravity CLI: antigravity.google/docs/cli' },
];

export const DEMO_SETTINGS: ProjectSettings = {
  answersRequired: false,
  autoApplyMechanical: true,
  explanationDepth: 'brief',
  riskyPaths: [],
  folderTrust: [],
  reviewEverything: false,
  workAhead: true,
  model: 'opencode/big-pickle',
  fastModel: 'auto',
  fallbackModels: [],
};
