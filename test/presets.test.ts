import { describe, expect, it } from 'vitest';
import { defaultConfig, parseConfig } from '../src/config.js';
import { OpenAICompatibleJudge, createJudge } from '../src/providers/index.js';
import { OPENAI_COMPATIBLE } from '../src/providers/presets.js';
import { Detector } from '../src/rules/detector.js';
import { item } from './helpers.js';

const ANSWER = '{"verdict":"overlaps","confidence":0.7,"reason":"Same area, different fixes."}';
const cfg = (over: Partial<ReturnType<typeof defaultConfig>> = {}) => ({ ...defaultConfig(), ...over });

function candidate() {
  const a = item({ number: 1, title: 'Fix crash when config file is empty', body: 'Fixes #99', files: ['src/config/load.ts'] });
  const b = item({ number: 2, title: 'Handle an empty config file without crashing', body: 'Closes #99', files: ['src/config/load.ts'] });
  return new Detector([a, b], cfg()).score(b, a);
}

/** Fake server: answers 400 to response_format types in `reject`, else returns ANSWER. */
function server(reject: string[] = []) {
  const calls: { url: string; headers: Record<string, string>; body: any }[] = [];
  const f = (async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    calls.push({ url, headers: init.headers as Record<string, string>, body });
    const type = body.response_format?.type ?? 'none';
    if (reject.includes(type)) return new Response(`{"error":"response_format ${type} not supported"}`, { status: 400 });
    return new Response(JSON.stringify({ choices: [{ message: { content: ANSWER } }] }));
  }) as unknown as typeof fetch;
  return { f, calls };
}

describe('OpenAI-compatible presets', () => {
  it.each([
    ['openrouter', 'https://openrouter.ai/api/v1/chat/completions', 'json_schema'],
    ['groq', 'https://api.groq.com/openai/v1/chat/completions', 'json_object'],
    ['together', 'https://api.together.xyz/v1/chat/completions', 'json_object'],
    ['mistral', 'https://api.mistral.ai/v1/chat/completions', 'json_object'],
    ['deepseek', 'https://api.deepseek.com/v1/chat/completions', 'json_object'],
  ] as const)('%s: hosted, key sent as Bearer', async (provider, url, format) => {
    const s = server();
    const judge = createJudge(cfg({ provider, apiKey: 'key-1', model: 'some-model' }), s.f)!;
    expect((await judge.judge(candidate())).verdict).toBe('overlaps');
    expect(s.calls[0]!.url).toBe(url);
    expect(s.calls[0]!.headers.authorization).toBe('Bearer key-1');
    expect(s.calls[0]!.body.response_format.type).toBe(format);
    expect(s.calls[0]!.body.temperature).toBe(0);
    expect(s.calls[0]!.body.max_tokens).toBe(2000);
  });

  it.each([
    ['vllm', 'http://localhost:8000/v1/chat/completions'],
    ['lmstudio', 'http://localhost:1234/v1/chat/completions'],
    ['llamacpp', 'http://localhost:8080/v1/chat/completions'],
  ] as const)('%s: self-hosted, works without a key', async (provider, url) => {
    const s = server();
    await createJudge(cfg({ provider, model: 'Qwen/Qwen2.5-7B-Instruct' }), s.f)!.judge(candidate());
    expect(s.calls[0]!.url).toBe(url);
    expect(s.calls[0]!.headers.authorization).toBeUndefined();
    expect(s.calls[0]!.body.response_format.type).toBe('json_schema');
  });

  it('self-hosted servers still get a key when one is given (vllm --api-key)', async () => {
    const s = server();
    await createJudge(cfg({ provider: 'vllm', model: 'm', apiKey: 'local', baseUrl: 'http://gpu-box:8000/v1/' }), s.f)!.judge(candidate());
    expect(s.calls[0]!.url).toBe('http://gpu-box:8000/v1/chat/completions');
    expect(s.calls[0]!.headers.authorization).toBe('Bearer local');
  });

  it('openrouter sends an app title; openai keeps max_completion_tokens and no temperature', async () => {
    const s = server();
    await createJudge(cfg({ provider: 'openrouter', apiKey: 'k', model: 'qwen/qwen-2.5-7b-instruct' }), s.f)!.judge(candidate());
    expect(s.calls[0]!.headers['X-Title']).toBe('Dupe Radar');
    const o = server();
    await createJudge(cfg({ provider: 'openai', apiKey: 'k' }), o.f)!.judge(candidate());
    expect(o.calls[0]!.body.max_completion_tokens).toBe(2000);
    expect(o.calls[0]!.body.temperature).toBeUndefined();
  });

  it('explains missing model, key or base-url', () => {
    expect(() => createJudge(cfg({ provider: 'openrouter', apiKey: 'k' }))).toThrow(/needs a model/);
    expect(() => createJudge(cfg({ provider: 'groq', model: 'm' }))).toThrow(/needs an API key/);
    expect(() => createJudge(cfg({ provider: 'openai-compatible', model: 'm' }))).toThrow(/needs base-url/);
    expect(() => createJudge(cfg({ provider: 'vllm' }))).toThrow(/needs a model/);
    expect(createJudge(cfg({ provider: 'deepseek', apiKey: 'k' }))).toBeInstanceOf(OpenAICompatibleJudge);
  });

  it('steps down json_schema -> json_object -> none on HTTP 400, and remembers', async () => {
    const s = server(['json_schema', 'json_object']);
    const judge = createJudge(cfg({ provider: 'vllm', model: 'm' }), s.f) as OpenAICompatibleJudge;
    expect((await judge.judge(candidate())).verdict).toBe('overlaps');
    expect(s.calls.map((c) => c.body.response_format?.type ?? 'none')).toEqual(['json_schema', 'json_object', 'none']);
    expect(judge.outputMode).toBe('none');
    await judge.judge(candidate());
    expect(s.calls).toHaveLength(4); // went straight to the mode that worked
  });

  it('gives up with a non-fatal error when even prompt-only mode gets a 400', async () => {
    const s = server(['json_schema', 'json_object', 'none']);
    const judge = createJudge(cfg({ provider: 'vllm', model: 'm' }), s.f)!;
    await expect(judge.judge(candidate())).rejects.toMatchObject({ fatal: false });
  });

  it('every preset is a valid provider input', () => {
    for (const p of Object.keys(OPENAI_COMPATIBLE)) expect(parseConfig((k) => (k === 'provider' ? p : '')).provider).toBe(p);
  });
});
