import assert from 'node:assert/strict';
import { test } from 'node:test';
import { configureProviders, createLlm, fromOpenAi, toOpenAiInput, anthropicSettings } from '../tools/llm.mjs';

const MODELS = { anthropic: { fast: 'a-fast', standard: 'a-std' }, openai: { fast: 'o-fast', standard: 'o-std' } };
const names = (env) => configureProviders(env, MODELS).map((p) => p.name);
const both = { ANTHROPIC_API_KEY: 'a', OPENAI_API_KEY: 'o' };

test('picks primary and fallback from settings or keys', () => {
  assert.deepEqual(names(both), ['anthropic']);
  assert.deepEqual(names({ OPENAI_API_KEY: 'o' }), ['openai']);
  assert.deepEqual(names({ ...both, LLM_PRIMARY_PROVIDER: 'OpenAI', LLM_FALLBACK_PROVIDER: 'anthropic' }), ['openai', 'anthropic']);
  assert.throws(() => names({}), /No API key/);
  assert.throws(() => names({ ANTHROPIC_API_KEY: 'a', LLM_FALLBACK_PROVIDER: 'openai' }), /OPENAI_API_KEY is not set/);
  assert.throws(() => names({ ...both, LLM_PRIMARY_PROVIDER: 'other' }), /must be anthropic or openai/);
});

test('chooses the model by tier, unless one is forced', () => {
  const [plain] = configureProviders(both, MODELS);
  assert.equal(plain.model('fast'), 'a-fast');
  assert.equal(plain.model(undefined), 'a-std');
  assert.equal(configureProviders({ ...both, ANTHROPIC_MODEL: 'mine' }, MODELS)[0].model('fast'), 'mine');
});

// Providers whose behaviour each test scripts, with no waiting between retries.
function scripted(env, behaviour) {
  const calls = [];
  const waits = [];
  const sender = (name) => () => async () => {
    calls.push(name);
    const outcome = behaviour(name, calls.filter((c) => c === name).length);
    if (typeof outcome === 'number') throw Object.assign(new Error('boom'), { status: outcome });
    return { content: [], stop_reason: 'end_turn', from: name };
  };
  const llm = createLlm(configureProviders(env, MODELS), {
    env: {}, attempts: 3, sleep: async (ms) => waits.push(ms),
    senders: { anthropic: sender('anthropic'), openai: sender('openai') },
  });
  return { llm, calls, waits };
}
const withFallback = { ...both, LLM_FALLBACK_PROVIDER: 'openai' };

test('retries a busy provider, then falls back', async () => {
  const { llm, calls, waits } = scripted(withFallback, (name) => (name === 'anthropic' ? 529 : 'ok'));
  assert.equal((await llm.complete({})).from, 'openai');
  assert.deepEqual(calls, ['anthropic', 'anthropic', 'anthropic', 'openai']);
  assert.deepEqual(waits, [2000, 4000]);
  await llm.complete({});
  assert.equal(calls.filter((c) => c === 'anthropic').length, 6, 'a busy primary is tried again');
});

test('moves on at once from an error that will not pass', async () => {
  const { llm, calls } = scripted(withFallback, (name) => (name === 'anthropic' ? 401 : 'ok'));
  await llm.complete({});
  await llm.complete({});
  assert.deepEqual(calls, ['anthropic', 'openai', 'openai']);
});

test('without a fallback the last error is raised', async () => {
  const { llm, calls } = scripted(both, () => 401);
  await assert.rejects(llm.complete({}), { status: 401 });
  await assert.rejects(llm.complete({}), { status: 401 });
  assert.equal(calls.length, 2);
});

test('translates a tool round trip, replaying reasoning', () => {
  const reasoning = { type: 'reasoning', encrypted_content: 'x' };
  const call = { type: 'function_call', call_id: 'c1', name: 'write_file', arguments: '{"a":1}' };
  const { content, stop_reason: stop } = fromOpenAi({ status: 'completed', output: [reasoning, call] });
  assert.equal(stop, 'tool_use');
  assert.deepEqual(content[0].input, { a: 1 });
  const messages = [
    { role: 'user', content: 'go' },
    { role: 'assistant', content },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'c1', content: 'done' }] },
  ];
  assert.deepEqual(toOpenAiInput(messages), [
    { role: 'user', content: 'go' }, reasoning, call, { type: 'function_call_output', call_id: 'c1', output: 'done' },
  ]);
});

test('reports a cut-off OpenAI answer without running its tool call', () => {
  const result = fromOpenAi({
    status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' },
    output: [{ type: 'function_call', call_id: 'c1', name: 'write_file', arguments: '{"a":' }],
  });
  assert.equal(result.stop_reason, 'max_tokens');
  assert.deepEqual(result.content, []);
});

test('each Claude model is sent only settings it accepts', () => {
  assert.deepEqual(anthropicSettings('claude-sonnet-5-5'), { thinking: { type: 'between_tools' } });
  assert.deepEqual(anthropicSettings('claude-haiku-4-5-20251001'), { temperature: 0 });
  assert.deepEqual(anthropicSettings('claude-opus-5-5'), {});
});
