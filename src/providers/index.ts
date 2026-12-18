import type { Config } from '../config.js';
import type { Candidate, Verdict } from '../types.js';
import { VERDICT_SCHEMA, buildPrompt, parseVerdict } from './prompt.js';
import { type Fetch, type Judge, ProviderError, type ProviderOptions, postJson } from './types.js';

export const DEFAULT_MODELS = {
  openai: 'gpt-5.4-nano',
  anthropic: 'claude-haiku-5-5',
  gemini: 'gemini-3.5-flash-lite',
  ollama: 'qwen2.5:3b',
} as const;

const DEFAULT_URLS = {
  openai: 'https://api.openai.com/v1',
  anthropic: 'https://api.anthropic.com/v1',
  gemini: 'https://generativelanguage.googleapis.com/v1beta',
  ollama: 'http://localhost:11434',
} as const;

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

/** OpenAI Chat Completions, or any OpenAI-compatible server (Azure, OpenRouter, Groq, vLLM) via base-url. */
export class OpenAIJudge implements Judge {
  readonly name = 'openai';
  constructor(private readonly o: ProviderOptions) {}
  async judge(c: Candidate): Promise<Verdict> {
    const { system, user } = buildPrompt(c);
    const res = (await postJson(
      `${trimSlash(this.o.baseUrl)}/chat/completions`,
      { authorization: `Bearer ${this.o.apiKey}` },
      {
        model: this.o.model,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ],
        response_format: { type: 'json_schema', json_schema: { name: 'verdict', strict: true, schema: VERDICT_SCHEMA } },
        max_completion_tokens: 2000,
      },
      { provider: this.name, timeoutMs: this.o.timeoutMs, fetch: this.o.fetch },
    )) as { choices?: { message?: { content?: string | null; refusal?: string | null } }[] };
    const msg = res.choices?.[0]?.message;
    if (msg?.refusal) throw new ProviderError('openai: model refused');
    return parseVerdict(msg?.content ?? '');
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
    case 'openai':
      return new OpenAIJudge(opts);
    case 'anthropic':
      return new AnthropicJudge(opts);
    case 'gemini':
      return new GeminiJudge(opts);
    case 'ollama':
      return new OllamaJudge(opts);
  }
}
