import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createServer } from '../server.mjs';

export const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'roundhouse-'));

/**
 * Pretend providers on one local server: /anthropic, /openai and /google.
 * `mode[name]` can be 'ok', 'down' (503), 'slow' (never answers), 'bad' (400) or 'garbled'.
 */
export async function fakeProviders() {
  const mode = { anthropic: 'ok', openai: 'ok', google: 'ok' };
  const seen = [];
  const sse = (res, events) => { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); for (const e of events) res.write(`data: ${JSON.stringify(e)}\n\n`); res.end(); };
  const server = http.createServer(async (req, res) => {
    let raw = '';
    for await (const c of req) raw += c;
    const body = raw ? JSON.parse(raw) : {};
    const name = req.url.split('/')[1];
    seen.push({ name, url: req.url, headers: req.headers, body });
    const m = mode[name];
    if (m === 'down') { res.writeHead(503, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ error: { message: 'overloaded' } })); }
    if (m === 'bad') { res.writeHead(400, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ error: { message: 'bad request from provider' } })); }
    if (m === 'slow') return;
    if (m === 'garbled') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{not json'); }
    if (name === 'anthropic') {
      if (body.stream) return sse(res, [
        { type: 'message_start', message: { usage: { input_tokens: 12, output_tokens: 1 } } },
        { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
        { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Hello' } },
        { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: ' from Claude' } },
        { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 5 } },
        { type: 'message_stop' },
      ]);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ id: 'msg_1', type: 'message', role: 'assistant', content: [{ type: 'text', text: 'Hello from Claude' }], stop_reason: 'end_turn', usage: { input_tokens: 12, output_tokens: 5 } }));
    }
    if (name === 'openai') {
      if (body.stream) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        for (const e of [{ choices: [{ delta: { role: 'assistant' } }] }, { choices: [{ delta: { content: 'Hello' } }] }, { choices: [{ delta: { content: ' from OpenAI' }, finish_reason: 'stop' }] }, { choices: [], usage: { prompt_tokens: 10, completion_tokens: 4 } }]) res.write(`data: ${JSON.stringify(e)}\n\n`);
        return res.end('data: [DONE]\n\n');
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ id: 'x', choices: [{ message: { role: 'assistant', content: 'Hello from OpenAI' }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 4 } }));
    }
    if (name === 'google') {
      if (req.url.includes('streamGenerateContent')) return sse(res, [
        { candidates: [{ content: { parts: [{ text: 'Hello' }] } }] },
        { candidates: [{ content: { parts: [{ text: ' from Gemini' }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 8, candidatesTokenCount: 3 } },
      ]);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ candidates: [{ content: { parts: [{ text: 'Hello from Gemini' }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 8, candidatesTokenCount: 3 } }));
    }
    res.writeHead(404); res.end();
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}`;
  return { url, mode, seen, close: () => { server.closeAllConnections?.(); return new Promise((r) => server.close(r)); } };
}

/** A Roundhouse with three providers pointing at the pretend ones, and a model for each. */
export async function start(env = {}, opts = {}) {
  const fake = await fakeProviders();
  const dataDir = tmpDir();
  const server = createServer({ env: { ANTHROPIC_API_KEY: 'sk-ant-test', OPENAI_API_KEY: 'sk-oa-test', GEMINI_API_KEY: 'g-test', ROUNDHOUSE_TIMEOUT: '1', ...env }, dataDir, log: () => {}, ...opts });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = (p, { method = 'GET', body, headers = {} } = {}) => fetch(base + p, { method, headers: { ...(method !== 'GET' ? { 'X-Roundhouse': '1' } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
  if (env.ROUNDHOUSE_PASSWORD) cookie = (await call('/api/login', { method: 'POST', body: { password: env.ROUNDHOUSE_PASSWORD } })).headers.get('set-cookie').split(';')[0];
  // Point the built-in providers at the pretend server by adding look-alike providers.
  for (const [id, kind, keyEnv, suffix] of [['fake-anthropic', 'anthropic', 'ANTHROPIC_API_KEY', '/anthropic'], ['fake-openai', 'openai', 'OPENAI_API_KEY', '/openai'], ['fake-google', 'gemini', 'GEMINI_API_KEY', '/google']]) {
    await call('/api/providers', { method: 'POST', body: { id, name: id, kind, baseUrl: fake.url + suffix, keyEnv } });
  }
  await call('/api/models', { method: 'POST', body: { alias: 'claude', provider: 'fake-anthropic', model: 'claude-sonnet-5-5', priceIn: 3, priceOut: 15 } });
  await call('/api/models', { method: 'POST', body: { alias: 'gpt', provider: 'fake-openai', model: 'some-openai-model', priceIn: 2, priceOut: 8 } });
  await call('/api/models', { method: 'POST', body: { alias: 'gemini', provider: 'fake-google', model: 'some-gemini-model', priceIn: 1, priceOut: 4 } });
  const { secret, key } = await (await call('/api/keys', { method: 'POST', body: { name: 'acme-prod', customer: 'acme' } })).json();
  const chat = (body, headers = {}, k = secret) => fetch(`${base}/v1/chat/completions`, { method: 'POST', headers: { Authorization: `Bearer ${k}`, 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
  return { server, base, call, chat, signOut: () => { cookie = ''; }, secret, key, fake, dataDir, close: async () => { await new Promise((r) => server.close(r)); await fake.close(); } };
}

export const HI = { messages: [{ role: 'system', content: 'Be brief.' }, { role: 'user', content: 'Say hello' }] };

/** Reads an SSE response into its data lines. */
export async function events(res) {
  const t = await res.text();
  return t.split('\n\n').filter(Boolean).map((b) => b.replace(/^data: /, '')).map((d) => (d === '[DONE]' ? d : JSON.parse(d)));
}
