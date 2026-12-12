// Preloaded into the pipeline by pipeline.test.mjs (node --import). Stands in for
// the model provider on the loopback address, so a full run costs nothing and
// nothing leaves the machine.

import { appendFileSync } from 'node:fs';
import http from 'node:http';

const EMPTY = { resources: [], models: [], routes: [], central_tables: [], tenant_tables: [], components: [{ name: 'stub' }], errors: 0, warnings: 0 };
const PAGE = '# Stub page\n';

// The path the writer was told to use, from the first user message.
const target = (first) => /OUTPUT_PATH=(\S+)/.exec(JSON.stringify(first).replaceAll('\\n', '\n').replaceAll('"', ' '))?.[1];

// STUB_REVIEW=withdrawn makes the accuracy review report an error it takes back;
// STUB_REVIEW=real makes it report one whose two values differ, every time;
// STUB_REVIEW=once reports it on the first review only, so one fix round clears it.
let reviewed = false;
function review(system) {
  if (!process.env.STUB_REVIEW || !String(system).includes('# Accuracy Reviewer')) return null;
  if (process.env.STUB_REVIEW === 'once') {
    if (reviewed) return null;
    reviewed = true;
  }
  const finding = process.env.STUB_REVIEW !== 'withdrawn'
    ? { severity: 'ERROR', page: 'Components.md', what_doc_says: '5 components', what_manifest_says: '4 components' }
    : { severity: 'ERROR', page: 'Components.md', what_doc_says: '5 components', what_manifest_says: '5 components. This finding is withdrawn.' };
  return { errors: 1, warnings: 0, findings: [finding] };
}

function anthropic(body) {
  const text = (value) => ({ stop_reason: 'end_turn', content: [{ type: 'text', text: value }] });
  const reply = () => {
    if (!body.tools?.length) return text(JSON.stringify(review(body.system) ?? EMPTY));
    const last = body.messages.at(-1);
    if (Array.isArray(last.content) && last.content.some((c) => c.type === 'tool_result')) return text('Done.');
    return {
      stop_reason: 'tool_use',
      content: [{ type: 'tool_use', id: 'toolu_stub', name: 'write_file', input: { file_path: target(body.messages[0].content), content: PAGE } }],
    };
  };
  return { id: 'msg_stub', type: 'message', role: 'assistant', model: body.model, usage: { input_tokens: 1, output_tokens: 1 }, ...reply() };
}

function openai(body) {
  const message = (value) => ({ type: 'message', content: [{ type: 'output_text', text: value }] });
  const reply = () => {
    if (!body.tools?.length) return [message(JSON.stringify(EMPTY))];
    if (body.input.at(-1).type === 'function_call_output') return [message('Done.')];
    const args = JSON.stringify({ file_path: target(body.input[0].content), content: PAGE });
    return [{ type: 'function_call', call_id: 'call_stub', name: 'write_file', arguments: args }];
  };
  return { status: 'completed', usage: { input_tokens: 1, output_tokens: 1 }, output: reply() };
}

// STUB_REJECT=anthropic or openai makes that provider refuse its key.
// STUB_RECORD=<file> keeps each request body, one per line.
const server = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (d) => { raw += d; });
  req.on('end', () => {
    if (process.env.STUB_RECORD) appendFileSync(process.env.STUB_RECORD, `${JSON.stringify(JSON.parse(raw))}\n`);
    const name = req.url.startsWith('/v1/responses') ? 'openai' : 'anthropic';
    const send = (status, value) => {
      res.writeHead(status, { 'content-type': 'application/json', connection: 'close' });
      res.end(JSON.stringify(value));
    };
    if (process.env.STUB_REJECT === name) return send(401, { error: { message: 'stub: key refused' } });
    return send(200, (name === 'openai' ? openai : anthropic)(JSON.parse(raw)));
  });
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
server.unref();

process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${server.address().port}`;
process.env.OPENAI_BASE_URL = process.env.ANTHROPIC_BASE_URL;
