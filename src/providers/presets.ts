/**
 * Providers that speak the OpenAI Chat Completions API. Each preset only fills in defaults:
 * `base-url` and `model` inputs always win.
 */
export type OutputMode = 'json_schema' | 'json_object' | 'none';

export interface OpenAICompatiblePreset {
  /** Default base URL (ending in /v1). null = the user must set base-url. */
  url: string | null;
  /** Whether an API key is required (hosted) or optional (self-hosted servers started with --api-key). */
  key: 'required' | 'optional';
  /** Default model, or null when the model depends on the account/server and must be set. */
  model: string | null;
  /** Strongest structured-output mode to try first; Dupe Radar steps down if the server rejects it. */
  output: OutputMode;
  /** Name of the output-length parameter. OpenAI's newer models only accept max_completion_tokens. */
  maxTokensParam: 'max_completion_tokens' | 'max_tokens';
  /** Send temperature 0 (OpenAI's reasoning models reject a temperature, others benefit from it). */
  temperature0: boolean;
  headers?: Record<string, string>;
  /** Shown in errors and docs. */
  label: string;
}

const hosted = (label: string, url: string, model: string | null, output: OutputMode, extra: Partial<OpenAICompatiblePreset> = {}): OpenAICompatiblePreset => ({
  url, key: 'required', model, output, maxTokensParam: 'max_tokens', temperature0: true, label, ...extra,
});
const selfHosted = (label: string, url: string | null, model: string | null): OpenAICompatiblePreset => ({
  url, key: 'optional', model, output: 'json_schema', maxTokensParam: 'max_tokens', temperature0: true, label,
});

export const OPENAI_COMPATIBLE = {
  openai: hosted('OpenAI', 'https://api.openai.com/v1', 'gpt-5.4-nano', 'json_schema', {
    maxTokensParam: 'max_completion_tokens',
    temperature0: false,
  }),
  openrouter: hosted('OpenRouter', 'https://openrouter.ai/api/v1', null, 'json_schema', {
    headers: { 'X-Title': 'Dupe Radar' },
  }),
  groq: hosted('Groq', 'https://api.groq.com/openai/v1', null, 'json_object'),
  together: hosted('Together AI', 'https://api.together.xyz/v1', null, 'json_object'),
  mistral: hosted('Mistral', 'https://api.mistral.ai/v1', 'mistral-small-latest', 'json_object'),
  deepseek: hosted('DeepSeek', 'https://api.deepseek.com/v1', 'deepseek-chat', 'json_object'),
  vllm: selfHosted('vLLM', 'http://localhost:8000/v1', null),
  lmstudio: selfHosted('LM Studio', 'http://localhost:1234/v1', null),
  llamacpp: selfHosted('llama.cpp server', 'http://localhost:8080/v1', 'default'),
  'openai-compatible': selfHosted('OpenAI-compatible server', null, null),
} satisfies Record<string, OpenAICompatiblePreset>;

export type OpenAICompatibleProvider = keyof typeof OPENAI_COMPATIBLE;

export const PROVIDERS = ['none', 'mock', 'anthropic', 'gemini', 'ollama', 'openrouter-decisions', ...(Object.keys(OPENAI_COMPATIBLE) as OpenAICompatibleProvider[])] as const;

export function isOpenAICompatible(p: string): p is OpenAICompatibleProvider {
  return Object.hasOwn(OPENAI_COMPATIBLE, p);
}
