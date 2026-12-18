import type { Config } from '../config.js';
import type { Candidate, Verdict } from '../types.js';
import { DECISIONS_URL, DecisionsJudge } from './decisions.js';
import { VERDICT_SCHEMA, buildPrompt, parseVerdict } from './prompt.js';
import { OPENAI_COMPATIBLE, type OpenAICompatiblePreset, type OutputMode, isOpenAICompatible } from './presets.js';
import { type Fetch, type Judge, ProviderError, type ProviderOptions, postJson } from './types.js';

/** Providers with their own API (the OpenAI-compatible ones are in presets.ts). */
export const DEFAULT_MODELS = {
  anthropic: 'claude-haiku-5-5',
  gemini: 'gemini-3.5-flash-lite',
  ollama: 'qwen2.5:3b',
} as const;

const DEFAULT_URLS = {
  anthropic: 'https://api.anthropic.com/v1',
  gemini: 'https://generativelanguage.googleapis.com/v1beta',
  ollama: 'http://localhost:11434',
} as const;

const OUTPUT_MODES: OutputMode[] = ['json_schema', 'json_object', 'none'];

const trimSlash = (u: string) => u.replace(/\/+$/, '');

/** Deterministic stand-in for tests and dry runs: maps the rules score to a verdict. No network. */
export class MockJudge implements Judge {
  readonly name = 'mock';
  calls = 0;
  constructor(private readonly answer?: (c: Candidate) => string) {}
  async judge(c: Candidate): Promise<Verdict> {
    this.calls++;
    if (this.answer) return parseVerdict(this.answer(c));
    const verdict = c.score >= 0.8 ? 'duplicate' : c.score >= 0.5 ? 'overlaps' : 'different';
    return { verdict, confidence: c.score, reason: `Mock verdict from rules score ${c.score.toFixed(2)}.`, source: 'model' };
  }
}

/**
 * OpenAI Chat Completions and every server that speaks it: OpenRouter, Groq, Together, Mistral,
 * DeepSeek, vLLM, LM Studio, llama.cpp, or any other via base-url.
 * Structured output support varies, so on an HTTP 400 it steps down json_schema -> json_object -> none
 * and remembers the mode that worked. The answer is parsed strictly either way.
 */
export class OpenAICompatibleJudge implements Judge {
  private mode: OutputMode;
  constructor(
    readonly name: string,
    private readonly o: ProviderOptions,
    private readonly preset: OpenAICompatiblePreset,
  ) {
    this.mode = preset.output;
  }

  get outputMode(): OutputMode {
    return this.mode;
  }

  private body(system: string, user: string): Record<string, unknown> {
    const body: Record<string, unknown> = {
      model: this.o.model,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user },
      ],
      [this.preset.maxTokensParam]: 2000,
    };
    if (this.preset.temperature0) body.temperature = 0;
    if (this.mode === 'json_schema') {
      body.response_format = { type: 'json_schema', json_schema: { name: 'verdict', strict: true, schema: VERDICT_SCHEMA } };
    } else if (this.mode === 'json_object') {
      body.response_format = { type: 'json_object' };
    }
    return body;
  }

  async judge(c: Candidate): Promise<Verdict> {
    const { system, user } = buildPrompt(c);
    const headers: Record<string, string> = { ...this.preset.headers };
    if (this.o.apiKey) headers.authorization = `Bearer ${this.o.apiKey}`;
    for (;;) {
      try {
        const res = (await postJson(`${trimSlash(this.o.baseUrl)}/chat/completions`, headers, this.body(system, user), {
          provider: this.name,
          timeoutMs: this.o.timeoutMs ?? (this.preset.key === 'optional' ? 120_000 : 30_000),
          fetch: this.o.fetch,
        })) as { choices?: { message?: { content?: string | null; refusal?: string | null } }[] };
        const msg = res.choices?.[0]?.message;
        if (msg?.refusal) throw new ProviderError(`${this.name}: model refused`);
        return parseVerdict(msg?.content ?? '');
      } catch (e) {
        const next = OUTPUT_MODES[OUTPUT_MODES.indexOf(this.mode) + 1];
        if (e instanceof ProviderError && / HTTP 400 /.test(e.message) && next) {
          this.mode = next; // server does not support this response_format; try a simpler one
          continue;
        }
        throw e;
      }
    }
  }
}

export class AnthropicJudge implements Judge {
  readonly name = 'anthropic';
  constructor(private readonly o: ProviderOptions) {}
  async judge(c: Candidate): Promise<Verdict> {
    const { system, user } = buildPrompt(c);
    const res = (await postJson(
      `${trimSlash(this.o.baseUrl)}/messages`,
      { 'x-api-key': this.o.apiKey, 'anthropic-version': '2023-06-01' },
      { model: this.o.model, max_tokens: 400, system, messages: [{ role: 'user', content: user }] },
      { provider: this.name, timeoutMs: this.o.timeoutMs, fetch: this.o.fetch },
    )) as { content?: { type: string; text?: string }[] };
    const text = (res.content ?? []).filter((b) => b.type === 'text').map((b) => b.text ?? '').join('');
    return parseVerdict(text);
  }
}

export class GeminiJudge implements Judge {
  readonly name = 'gemini';
  constructor(private readonly o: ProviderOptions) {}
  async judge(c: Candidate): Promise<Verdict> {
    const { system, user } = buildPrompt(c);
    const res = (await postJson(
      `${trimSlash(this.o.baseUrl)}/models/${encodeURIComponent(this.o.model)}:generateContent`,
      { 'x-goog-api-key': this.o.apiKey },
      {
        systemInstruction: { parts: [{ text: system }] },
        contents: [{ role: 'user', parts: [{ text: user }] }],
        generationConfig: {
          responseMimeType: 'application/json',
          responseSchema: {
            type: 'OBJECT',
            properties: {
              verdict: { type: 'STRING', enum: ['duplicate', 'overlaps', 'different'] },
              confidence: { type: 'NUMBER' },
              reason: { type: 'STRING' },
            },
            required: ['verdict', 'confidence', 'reason'],
          },
        },
      },
      { provider: this.name, timeoutMs: this.o.timeoutMs, fetch: this.o.fetch },
    )) as { candidates?: { content?: { parts?: { text?: string }[] } }[] };
    const text = (res.candidates?.[0]?.content?.parts ?? []).map((p) => p.text ?? '').join('');
    return parseVerdict(text);
  }
}

/** A local model through Ollama's /api/chat with a JSON-schema `format`. */
export class OllamaJudge implements Judge {
  readonly name = 'ollama';
  constructor(private readonly o: ProviderOptions) {}
  async judge(c: Candidate): Promise<Verdict> {
    const { system, user } = buildPrompt(c);
    const res = (await postJson(
      `${trimSlash(this.o.baseUrl)}/api/chat`,
      {},
      {
        model: this.o.model,
        stream: false,
        format: VERDICT_SCHEMA,
        options: { temperature: 0 },
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ],
      },
      { provider: this.name, timeoutMs: this.o.timeoutMs ?? 120_000, fetch: this.o.fetch },
    )) as { message?: { content?: string } };
    return parseVerdict(res.message?.content ?? '');
  }
}

/** Build the configured judge, or null for rules-only mode. */
export function createJudge(config: Config, fetchImpl?: Fetch): Judge | null {
  const p = config.provider;
  if (p === 'none') return null;
  if (p === 'mock') return new MockJudge();

  if (isOpenAICompatible(p)) {
    const preset = OPENAI_COMPATIBLE[p];
    const baseUrl = config.baseUrl || preset.url;
    const model = config.model || preset.model;
    if (!baseUrl) throw new Error(`Provider "${p}" needs base-url, e.g. https://your-server/v1.`);
    if (!model) throw new Error(`Provider "${p}" (${preset.label}) needs a model: set the model input.`);
    if (preset.key === 'required' && !config.apiKey) {
      throw new Error(`Provider "${p}" (${preset.label}) needs an API key: pass api-key: \${{ secrets.YOUR_KEY }}.`);
    }
    return new OpenAICompatibleJudge(p, { model, apiKey: config.apiKey, baseUrl, fetch: fetchImpl }, preset);
  }

  if (p === 'openrouter-decisions') {
    if (!config.model) throw new Error('Provider "openrouter-decisions" needs a model from OpenRouter\'s Decisions list, e.g. perplexity/pplx-decider-flash-v1.3.');
    if (!config.apiKey) throw new Error('Provider "openrouter-decisions" needs an API key: pass api-key: \${{ secrets.OPENROUTER_API_KEY }}.');
    return new DecisionsJudge({ model: config.model, apiKey: config.apiKey, baseUrl: config.baseUrl || DECISIONS_URL, fetch: fetchImpl });
  }

  if (p !== 'ollama' && !config.apiKey) {
    throw new Error(`Provider "${p}" needs an API key: pass api-key: \${{ secrets.YOUR_KEY }}.`);
  }
  const opts: ProviderOptions = {
    model: config.model || DEFAULT_MODELS[p],
    apiKey: config.apiKey,
    baseUrl: config.baseUrl || DEFAULT_URLS[p],
    fetch: fetchImpl,
  };
  switch (p) {
    case 'anthropic':
      return new AnthropicJudge(opts);
    case 'gemini':
      return new GeminiJudge(opts);
    case 'ollama':
      return new OllamaJudge(opts);
  }
}
