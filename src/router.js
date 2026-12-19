// Sends each request to a model's provider, and on to the next model in its
// fallback list when a provider is down, overloaded or too slow.
import * as anthropic from './providers/anthropic.js';
import * as openai from './providers/openai.js';
import * as gemini from './providers/gemini.js';
import { normalize, completion, chunk, readSse, newId, RequestError } from './providers/common.js';
import { costOf } from './store.js';

const KINDS = { anthropic, openai, gemini };

/** Worth trying the next model: the provider is down, rate limited, overloaded or slow. */
const retriable = (status) => status === 408 || status === 409 || status === 429 || status >= 500;

/** Reads the provider's error message without passing on anything that might hold a key. */
async function providerError(res) {
  const t = await res.text().catch(() => '');
  try {
    const j = JSON.parse(t);
    return String(j.error?.message ?? j.message ?? j.error ?? `HTTP ${res.status}`).slice(0, 300);
  } catch { return `HTTP ${res.status}`; }
}

export function makeRouter({ store, env, fetch: doFetch = fetch, timeoutMs = 60000, now = () => Date.now() }) {
  /** The models to try, in order: the one asked for, then the request's or the model's own fallbacks. */
  function plan(alias, fallback) {
    const first = store.model(alias);
    if (!first) throw new RequestError(`There's no model called "${alias}". See GET /v1/models.`, 404);
    const extra = Array.isArray(fallback) ? fallback : typeof fallback === 'string' ? [fallback] : first.fallbacks;
    const list = [first];
    for (const a of extra.slice(0, 5)) {
      const m = store.model(String(a));
      if (!m) throw new RequestError(`There's no model called "${a}" to fall back to.`, 404);
      if (!list.includes(m)) list.push(m);
    }
    return list;
  }

  function target(m) {
    const p = store.provider(m.provider);
    if (!p) throw new RequestError(`Model "${m.alias}" uses a provider that no longer exists.`, 500);
    const apiKey = p.keyEnv ? env[p.keyEnv] : '';
    return { kind: KINDS[p.kind], provider: p, apiKey, configured: !p.keyEnv || Boolean(apiKey) };
  }

  /** Calls one provider. Resolves { res } for a response, or { error, retry } when it couldn't be reached. */
  async function attempt(m, req) {
    const t = target(m);
    if (!t.configured) return { error: `${t.provider.name} has no API key (set ${t.provider.keyEnv}).`, retry: true, status: 503 };
    let call;
    try { call = t.kind.request(req, { baseUrl: t.provider.baseUrl, apiKey: t.apiKey, model: m.model }); } catch (e) { return { error: e.message, retry: false, status: e.status ?? 400 }; }
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await doFetch(call.url, { method: 'POST', headers: call.headers, body: JSON.stringify(call.body), signal: ctrl.signal });
      if (!res.ok) {
        const msg = await providerError(res);
        clearTimeout(timer);
        return { error: `${t.provider.name} returned ${res.status}: ${msg}`, retry: retriable(res.status), status: res.status };
      }
      return { res, kind: t.kind, provider: t.provider, timer, ctrl };
    } catch (e) {
      clearTimeout(timer);
      return { error: e.name === 'AbortError' ? `${t.provider.name} didn't answer within ${timeoutMs / 1000} s.` : `Couldn't reach ${t.provider.name} (${e.cause?.code ?? e.message}).`, retry: true, status: 504 };
    }
  }

  /**
   * Answers one chat request. `res` is the HTTP response to the app.
   * Logs and counts the attempt that answered (or the last failure).
   */
  async function chat(body, { key, customer, feature }, res) {
    const started = now();
    const req = normalize(body);
    const list = plan(String(body.model ?? ''), body.fallback);
    if (key.models?.length) for (const m of list) if (!key.models.includes(m.alias)) throw new RequestError(`This key isn't allowed to use "${m.alias}".`, 403);
    const log = { at: new Date(started).toISOString(), keyId: key.id, key: key.name, customer, feature, model: list[0].alias, stream: req.stream };
    const failures = [];
    for (const m of list) {
      const a = await attempt(m, req);
      if (!a.res) {
        failures.push(a.error);
        if (a.retry) continue;
        store.record({ ...log, provider: m.provider, served: m.alias, status: a.status, ms: now() - started, error: a.error, input: 0, output: 0, cost: 0 });
        throw new RequestError(a.error, a.status);
      }
      const base = { ...log, provider: a.provider.id, served: m.alias, fallbackFrom: m === list[0] ? undefined : list[0].alias, failures: failures.length ? failures : undefined };
      const id = newId();
      try {
        if (!req.stream) {
          const json = await a.res.json();
          clearTimeout(a.timer);
          const out = a.kind.parse(json);
          const cost = costOf(m, out.usage);
          store.record({ ...base, status: 200, ms: now() - started, input: out.usage.input, output: out.usage.output, cost });
          return send(res, 200, completion({ id, model: m.alias, content: out.content, finish: out.finish, usage: out.usage }), m, a.provider, failures);
        }
        // Streaming: once the first byte reaches the app there's no falling back, so start only now.
        clearTimeout(a.timer);
        res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no', ...headers(m, a.provider, failures) });
        const write = (obj) => res.write(`data: ${JSON.stringify(obj)}\n\n`);
        write(chunk({ id, model: m.alias, delta: { role: 'assistant', content: '' } }));
        const step = a.kind.streamer();
        let usage = { input: 0, output: 0 };
        let finish = null;
        let error = null;
        await readSse(a.res.body, (data) => {
          const p = step(data);
          if (!p) return;
          if (p.error) { error = p.error; return; }
          if (p.delta) write(chunk({ id, model: m.alias, delta: { content: p.delta } }));
          if (p.finish && !finish) finish = p.finish;
          if (p.usage) usage = p.usage;
        });
        if (error) write({ error: { message: error, type: 'provider_error' } });
        write(chunk({ id, model: m.alias, finish: finish ?? 'stop' }));
        if (body.stream_options?.include_usage) write(chunk({ id, model: m.alias, usage }));
        res.end('data: [DONE]\n\n');
        store.record({ ...base, status: error ? 502 : 200, ms: now() - started, input: usage.input, output: usage.output, cost: costOf(m, usage), error: error ?? undefined });
        return;
      } catch (e) {
        clearTimeout(a.timer);
        if (res.headersSent) { res.end(); store.record({ ...base, status: 502, ms: now() - started, error: 'The stream broke off.', input: 0, output: 0, cost: 0 }); return; }
        failures.push(`${a.provider.name} sent an answer Roundhouse couldn't read.`);
      }
    }
    store.record({ ...log, provider: null, served: null, status: 502, ms: now() - started, error: failures.at(-1), failures, input: 0, output: 0, cost: 0 });
    throw new RequestError(`Every model failed. ${failures.join(' ')}`, 502);
  }

  const headers = (m, provider, failures) => ({ 'X-Roundhouse-Model': m.alias, 'X-Roundhouse-Provider': provider.id, ...(failures.length ? { 'X-Roundhouse-Fallbacks': String(failures.length) } : {}) });
  function send(res, status, data, m, provider, failures) {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers(m, provider, failures) });
    res.end(JSON.stringify(data));
  }

  return { chat, plan };
}
