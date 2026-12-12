// One interface over Anthropic and OpenAI, with an optional fallback provider.
//
// Requests and responses use the Anthropic message shape (text, tool_use and
// tool_result blocks), because the pipeline and its checkpoints already do.
// OpenAI calls are translated to and from the Responses API.

import Anthropic from '@anthropic-ai/sdk';

const KEYS = { anthropic: 'ANTHROPIC_API_KEY', openai: 'OPENAI_API_KEY' };
const MODEL_OVERRIDES = { anthropic: 'ANTHROPIC_MODEL', openai: 'OPENAI_MODEL' };

// Returns the providers to try, in order.
export function configureProviders(env, models) {
  const value = (name) => String(env[name] ?? '').trim();
  const known = (name, setting) => {
    if (!Object.hasOwn(KEYS, name)) throw new Error(`${setting} must be anthropic or openai, not "${name}"`);
    return name;
  };

  let primary = value('LLM_PRIMARY_PROVIDER').toLowerCase();
  if (!primary) {
    primary = Object.keys(KEYS).find((p) => value(KEYS[p]));
    if (!primary) throw new Error('No API key set. Add ANTHROPIC_API_KEY or OPENAI_API_KEY to .env.');
  }
  const chain = [known(primary, 'LLM_PRIMARY_PROVIDER')];
  const fallback = value('LLM_FALLBACK_PROVIDER').toLowerCase();
  if (fallback && fallback !== primary) chain.push(known(fallback, 'LLM_FALLBACK_PROVIDER'));

  return chain.map((name) => {
    const apiKey = value(KEYS[name]);
    if (!apiKey) throw new Error(`${KEYS[name]} is not set, and ${name} is configured as a provider.`);
    const override = value(MODEL_OVERRIDES[name]);
    return { name, apiKey, model: (tier) => override || models[name][tier] || models[name].standard };
  });
}

export function toOpenAiInput(messages) {
  const input = [];
  for (const { role, content } of messages) {
    if (typeof content === 'string') {
      input.push({ role, content });
      continue;
    }
    for (const block of content) {
      // Reasoning models need their own output items replayed unchanged.
      if (block.openai_output) input.push(...block.openai_output);
      else if (block.type === 'tool_use') {
        input.push({ type: 'function_call', call_id: block.id, name: block.name, arguments: JSON.stringify(block.input ?? {}) });
      } else if (block.type === 'tool_result') {
        const output = typeof block.content === 'string' ? block.content : JSON.stringify(block.content);
        input.push({ type: 'function_call_output', call_id: block.tool_use_id, output });
      } else if (block.type === 'text') input.push({ role, content: block.text });
    }
  }
  return input;
}

export function fromOpenAi(body) {
  if (body.status === 'failed') throw new Error(`OpenAI response failed: ${body.error?.message ?? 'no detail'}`);
  const truncated = body.status === 'incomplete';
  const content = [];
  let pending = [];
  for (const item of body.output ?? []) {
    pending.push(item);
    if (item.type === 'message') {
      for (const part of item.content ?? []) {
        if (part.type === 'output_text') content.push({ type: 'text', text: part.text });
      }
    } else if (item.type === 'function_call' && !truncated) {
      content.push({ type: 'tool_use', id: item.call_id, name: item.name, input: JSON.parse(item.arguments), openai_output: pending });
      pending = [];
    }
  }
  let stop = content.some((c) => c.type === 'tool_use') ? 'tool_use' : 'end_turn';
  if (truncated) stop = body.incomplete_details?.reason === 'max_output_tokens' ? 'max_tokens' : 'incomplete';
  return { content, stop_reason: stop, usage: body.usage };
}

// Anthropic rejects fields it does not know, which matters after a fallback.
const forAnthropic = (messages) => messages.map(({ role, content }) => ({
  role,
  content: typeof content === 'string' ? content : content.map(({ openai_output: _drop, ...block }) => block),
}));

// Newer Claude models reject temperature, so only the ones known to take it get
// it. Sonnet 5.5 thinks by default; the pipeline does not replay thinking blocks,
// so it runs at the lowest thinking setting.
export function anthropicSettings(model) {
  if (/^claude-(haiku-4-5|sonnet-4)/.test(model)) return { temperature: 0 };
  if (model.startsWith('claude-sonnet-5-5')) return { thinking: { type: 'between_tools' } };
  return {};
}

function anthropicSender(provider, env) {
  const client = new Anthropic({ apiKey: provider.apiKey, baseURL: env.ANTHROPIC_BASE_URL || undefined, maxRetries: 0 });
  return ({ model, system, messages, tools, maxTokens, timeoutMs }) => client.messages.create(
    { model, system, messages: forAnthropic(messages), max_tokens: maxTokens, ...anthropicSettings(model), ...(tools?.length ? { tools } : {}) },
    { timeout: timeoutMs },
  );
}

function openAiSender(provider, env) {
  const url = `${(env.OPENAI_BASE_URL || 'https://api.openai.com').replace(/\/+$/, '')}/v1/responses`;
  // Reasoning tokens count against this limit, so it is higher than Anthropic's.
  const floor = Number.parseInt(env.OPENAI_MAX_OUTPUT_TOKENS || '', 10) || 32000;
  return async ({ model, system, messages, tools, maxTokens, timeoutMs }) => {
    const res = await fetch(url, {
      method: 'POST',
      headers: { authorization: `Bearer ${provider.apiKey}`, 'content-type': 'application/json' },
      signal: AbortSignal.timeout(timeoutMs),
      body: JSON.stringify({
        model,
        instructions: system,
        input: toOpenAiInput(messages),
        max_output_tokens: Math.max(maxTokens, floor),
        store: false,
        ...(tools?.length ? { tools: tools.map((t) => ({ type: 'function', name: t.name, description: t.description, parameters: t.input_schema, strict: false })) } : {}),
      }),
    });
    const text = await res.text();
    if (!res.ok) {
      const err = new Error(`OpenAI HTTP ${res.status}: ${text.slice(0, 300)}`);
      err.status = res.status;
      err.headers = { 'retry-after': res.headers.get('retry-after') };
      throw err;
    }
    return fromOpenAi(JSON.parse(text));
  };
}

// Worth trying the same provider again: no status means network or timeout.
const retryable = (status) => !status || status === 408 || status === 409 || status === 429 || status >= 500;

export function createLlm(providers, {
  env = process.env,
  attempts = Number.parseInt(env.VERITY_RETRY_ATTEMPTS || '', 10) || 4,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  senders = { anthropic: anthropicSender, openai: openAiSender },
  onEvent = () => {},
} = {}) {
  const chain = providers.map((p) => ({ ...p, send: senders[p.name](p, env), rejected: false }));

  // What happens is also reported to onEvent, for the run summary and capture. A
  // listener that fails never stops a request.
  const report = (event) => { try { onEvent(event); } catch { /* counting must not break a run */ } };

  async function complete({ tier = 'standard', label = 'model', ...request }) {
    let lastError;
    const usable = chain.filter((p) => !p.rejected);
    for (const [index, provider] of usable.entries()) {
      const model = provider.model(tier);
      for (let attempt = 1; attempt <= attempts; attempt += 1) {
        const started = Date.now();
        console.log(`  ↳ ${label} request: ${provider.name} model=${model}`);
        try {
          const response = await provider.send({ ...request, model });
          const { input_tokens: input = '?', output_tokens: output = '?' } = response.usage ?? {};
          console.log(`  ↳ ${label} response: stop=${response.stop_reason} in=${input} out=${output} ms=${Date.now() - started}`);
          report({ type: 'call', label, tier, provider: provider.name, model, usage: response.usage, ms: Date.now() - started, request: { tier, label, ...request }, response });
          return response;
        } catch (err) {
          lastError = err;
          const status = err?.status;
          console.warn(`  ↳ ${label} failed: ${provider.name} ${status ? `HTTP ${status}` : 'network or timeout'}: ${String(err.message).slice(0, 200)}`);
          report({ type: 'failure', label, tier, provider: provider.name, model, status });
          if (!retryable(status) || attempt === attempts) {
            // A refused key will not start working later in the run.
            if ((status === 401 || status === 403) && index < usable.length - 1) provider.rejected = true;
            break;
          }
          report({ type: 'retry', label, tier, provider: provider.name, model });
          const after = Number.parseInt(err?.headers?.['retry-after'] ?? '', 10);
          await sleep(Number.isFinite(after) ? after * 1000 : Math.min(120000, 2000 * 2 ** (attempt - 1)));
        }
      }
      const next = usable[index + 1];
      if (next) {
        console.warn(`  ↳ ${label}: falling back from ${provider.name} to ${next.name}`);
        report({ type: 'fallback', label, tier, from: provider.name, to: next.name });
      }
    }
    throw lastError;
  }

  return { complete, names: chain.map((p) => p.name) };
}
