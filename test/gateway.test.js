import test from 'node:test';
import assert from 'node:assert/strict';
import { start, HI, events } from './helpers.js';
import { normalize } from '../src/providers/common.js';
import * as anthropic from '../src/providers/anthropic.js';
import * as gemini from '../src/providers/gemini.js';
import { staticFile } from '../server.mjs';

test('one request format reaches each provider in its own format, and comes back the same', async () => {
  const s = await start();
  try {
    for (const [model, text] of [['claude', 'Hello from Claude'], ['gpt', 'Hello from OpenAI'], ['gemini', 'Hello from Gemini']]) {
      const r = await s.chat({ model, ...HI, max_tokens: 50 });
      assert.equal(r.status, 200, model);
      const j = await r.json();
      assert.equal(j.object, 'chat.completion');
      assert.equal(j.model, model);
      assert.equal(j.choices[0].message.content, text);
      assert.equal(j.choices[0].finish_reason, 'stop');
      assert.ok(j.usage.prompt_tokens > 0 && j.usage.completion_tokens > 0);
      assert.equal(r.headers.get('x-roundhouse-model'), model);
    }
    const [a, o, g] = ['anthropic', 'openai', 'google'].map((n) => s.fake.seen.find((x) => x.name === n));
    assert.equal(a.headers['x-api-key'], 'sk-ant-test');
    assert.equal(a.headers['anthropic-version'], '2023-06-01');
    assert.equal(a.body.system, 'Be brief.');
    assert.deepEqual(a.body.messages, [{ role: 'user', content: [{ type: 'text', text: 'Say hello' }] }]);
    assert.equal(a.body.model, 'claude-sonnet-5-5');
    assert.equal(a.body.max_tokens, 50);
    assert.equal(o.headers.authorization, 'Bearer sk-oa-test');
    assert.equal(o.body.model, 'some-openai-model');
    assert.equal(o.body.max_completion_tokens, 50);
    assert.equal(g.headers['x-goog-api-key'], 'g-test');
    assert.match(g.url, /\/v1beta\/models\/some-gemini-model:generateContent$/);
    assert.deepEqual(g.body.systemInstruction, { parts: [{ text: 'Be brief.' }] });
    assert.equal(g.body.generationConfig.maxOutputTokens, 50);
  } finally { await s.close(); }
});

test('streams from each provider in the OpenAI streaming format', async () => {
  const s = await start();
  try {
    for (const [model, text] of [['claude', 'Hello from Claude'], ['gpt', 'Hello from OpenAI'], ['gemini', 'Hello from Gemini']]) {
      const r = await s.chat({ model, ...HI, stream: true, stream_options: { include_usage: true } });
      assert.equal(r.headers.get('content-type'), 'text/event-stream; charset=utf-8');
      const ev = await events(r);
      assert.equal(ev.at(-1), '[DONE]');
      const chunks = ev.slice(0, -1);
      assert.equal(chunks.map((c) => c.choices[0]?.delta?.content ?? '').join(''), text, model);
      assert.ok(chunks.some((c) => c.choices[0]?.finish_reason === 'stop'));
      assert.ok(chunks.at(-1).usage.completion_tokens > 0, `${model} usage`);
    }
  } finally { await s.close(); }
});

test('falls back when a provider is down or slow, but not when the request is wrong', async () => {
  const s = await start();
  try {
    s.fake.mode.anthropic = 'down';
    let r = await s.chat({ model: 'claude', fallback: ['gpt'], ...HI });
    assert.equal(r.status, 200);
    assert.equal((await r.json()).model, 'gpt');
    assert.equal(r.headers.get('x-roundhouse-fallbacks'), '1');

    s.fake.mode.anthropic = 'slow';
    r = await s.chat({ model: 'claude', fallback: ['gemini'], ...HI, stream: true });
    const ev = await events(r);
    assert.equal(ev.slice(0, -1).map((c) => c.choices[0]?.delta?.content ?? '').join(''), 'Hello from Gemini');

    s.fake.mode.anthropic = 'bad';
    r = await s.chat({ model: 'claude', fallback: ['gpt'], ...HI });
    assert.equal(r.status, 400);
    assert.match((await r.json()).error.message, /bad request from provider/);

    s.fake.mode.anthropic = 'down'; s.fake.mode.openai = 'down';
    r = await s.chat({ model: 'claude', fallback: ['gpt'], ...HI });
    assert.equal(r.status, 502);
    assert.match((await r.json()).error.message, /Every model failed/);

    // A model's own fallbacks apply when the request doesn't name any.
    s.fake.mode.openai = 'ok';
    await s.call('/api/models/claude', { method: 'PUT', body: { fallbacks: ['gpt'] } });
    r = await s.chat({ model: 'claude', ...HI });
    assert.equal((await r.json()).model, 'gpt');
  } finally { await s.close(); }
});

test('tracks cost by key, customer, feature and model, and logs no prompts', async () => {
  const s = await start();
  try {
    await s.chat({ model: 'claude', ...HI }, { 'X-Roundhouse-Feature': 'search' });
    await s.chat({ model: 'gpt', ...HI, metadata: { customer: 'northwind', feature: 'summaries' } });
    s.fake.mode.anthropic = 'down';
    await s.chat({ model: 'claude', fallback: ['gemini'], ...HI });
    const st = await (await s.call('/api/state')).json();
    // claude: 12 in x $3 + 5 out x $15 = 111 millionths; gpt: 10 x 2 + 4 x 8 = 52; gemini: 8 x 1 + 3 x 4 = 20
    assert.equal(st.totals.cost, 183);
    assert.equal(st.totals.requests, 3);
    assert.equal(st.totals.fallbacks, 1);
    assert.deepEqual(st.totals.byCustomer, { acme: 131, northwind: 52 });
    assert.deepEqual(st.totals.byFeature, { search: 111, summaries: 52, '(none)': 20 });
    assert.deepEqual(st.totals.byModel, { claude: 131, gpt: 52 });
    assert.equal(st.keys[0].spent, 183);
    const { logs } = await (await s.call('/api/logs')).json();
    assert.equal(logs.length, 3);
    assert.equal(logs[0].served, 'gemini');
    assert.equal(logs[0].fallbackFrom, 'claude');
    assert.doesNotMatch(JSON.stringify(logs), /Say hello|Hello from|Be brief/);
    assert.equal(st.keys[0].hash, undefined);
    assert.doesNotMatch(JSON.stringify(st), /sk-ant-test|sk-oa-test/);
  } finally { await s.close(); }
});

test('keys: wrong, revoked, limited to some models, and over their spend limit', async () => {
  const s = await start();
  try {
    assert.equal((await s.chat({ model: 'claude', ...HI }, {}, 'rh_wrong')).status, 401);
    const { key, secret } = await (await s.call('/api/keys', { method: 'POST', body: { name: 'tests', monthlyLimit: 0, models: ['gpt'] } })).json();
    assert.match(secret, /^rh_[A-Za-z0-9_-]{32}$/);
    let r = await s.chat({ model: 'gpt', ...HI }, {}, secret);
    assert.equal(r.status, 429);
    assert.match((await r.json()).error.message, /monthly spend limit of \$0.00/);
    await s.call(`/api/keys/${key.id}`, { method: 'PUT', body: { monthlyLimit: 100 } });
    assert.equal((await s.chat({ model: 'gpt', ...HI }, {}, secret)).status, 200);
    assert.equal((await s.chat({ model: 'claude', ...HI }, {}, secret)).status, 403);
    const models = await (await fetch(`${s.base}/v1/models`, { headers: { Authorization: `Bearer ${secret}` } })).json();
    assert.deepEqual(models.data.map((m) => m.id), ['gpt']);
    await s.call(`/api/keys/${key.id}/revoke`, { method: 'POST' });
    assert.equal((await s.chat({ model: 'gpt', ...HI }, {}, secret)).status, 401);
  } finally { await s.close(); }
});

test('sends one spend alert when a key passes its alert level', async () => {
  const hooks = [];
  const realFetch = fetch;
  const s = await start({ ROUNDHOUSE_ALERT_WEBHOOK: 'https://hooks.example/alert' }, { fetch: (u, i) => { if (String(u).startsWith('https://hooks.example')) { hooks.push(JSON.parse(i.body)); return Promise.resolve(new Response('ok')); } return realFetch(u, i); } });
  try {
    await s.call('/api/models/claude', { method: 'PUT', body: { priceIn: 10000, priceOut: 10000 } });
    const { secret } = await (await s.call('/api/keys', { method: 'POST', body: { name: 'small', monthlyLimit: 100, alertAt: 60 } })).json();
    // 17 tokens at $10,000 per million = $0.17 a request. The limit is $1.00, the alert at $0.60.
    for (let i = 0; i < 3; i++) await s.chat({ model: 'claude', ...HI }, {}, secret);
    assert.equal(hooks.length, 0);
    await s.chat({ model: 'claude', ...HI }, {}, secret);
    await s.chat({ model: 'claude', ...HI }, {}, secret);
    assert.equal(hooks.length, 1);
    assert.match(hooks[0].text, /key small has used 68% of its \$1.00 monthly limit/);
  } finally { await s.close(); }
});

test('refuses requests it can\'t pass on faithfully', async () => {
  const s = await start();
  try {
    for (const [body, re] of [[{ model: 'claude' }, /messages/], [{ model: 'claude', messages: [{ role: 'assistant', content: 'hi' }] }, /first message/], [{ model: 'claude', ...HI, tools: [{}] }, /tool calls/], [{ model: 'nope', ...HI }, /no model called "nope"/], [{ model: 'claude', ...HI, temperature: 9 }, /temperature/], [{ model: 'claude', ...HI, response_format: { type: 'json_object' } }, /structured outputs/], [{ model: 'claude', ...HI, n: 3 }, /n must be 1/]]) {
      const r = await s.chat(body);
      assert.ok(r.status >= 400 && r.status < 500, JSON.stringify(body));
      assert.match((await r.json()).error.message, re);
    }
  } finally { await s.close(); }
});

test('translates images and merges same-role turns', () => {
  const req = normalize({ model: 'x', messages: [{ role: 'user', content: [{ type: 'text', text: 'What is this?' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } }] }, { role: 'user', content: 'Be brief' }] });
  assert.equal(req.messages.length, 1);
  const a = anthropic.request(req, { apiKey: 'k', model: 'm' }).body.messages[0].content;
  assert.deepEqual(a[1], { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } });
  const g = gemini.request(req, { apiKey: 'k', model: 'm' }).body.contents[0].parts;
  assert.deepEqual(g[1], { inlineData: { mimeType: 'image/png', data: 'AAAA' } });
  assert.equal(anthropic.parse({ content: [{ type: 'text', text: 'x' }], stop_reason: 'max_tokens', usage: { input_tokens: 1, output_tokens: 2, cache_read_input_tokens: 3 } }).finish, 'length');
  assert.equal(gemini.parse({ promptFeedback: { blockReason: 'SAFETY' } }).finish, 'content_filter');
});

test('the dashboard only opens on this computer until a password is set', async () => {
  const s = await start({ ROUNDHOUSE_PASSWORD: 'pw' });
  try {
    assert.equal((await s.call('/api/state')).status, 200);
    s.signOut();
    assert.equal((await s.call('/api/state')).status, 401);
    const r = await s.call('/api/login', { method: 'POST', body: { password: 'pw' } });
    assert.equal(r.status, 200);
    const cookie = r.headers.get('set-cookie').split(';')[0];
    assert.equal((await s.call('/api/state', { headers: { Cookie: cookie } })).status, 200);
  } finally { await s.close(); }
  assert.equal(staticFile('/../server.mjs'), null);
  assert.equal(staticFile('/data/config.json'), null);
});
