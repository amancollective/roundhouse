// Runs Roundhouse.
//   /v1/chat/completions   the one API your apps call, in the OpenAI chat format
//   /v1/models             the models you've set up
//   /app/                  the dashboard: spend, keys, models and logs
// Settings:
//   PORT, HOST                 where to listen (default 127.0.0.1:8080; set HOST=0.0.0.0 on a server)
//   ROUNDHOUSE_PASSWORD        your dashboard password (needed when not on your own computer)
//   ANTHROPIC_API_KEY, OPENAI_API_KEY, GEMINI_API_KEY, and any others you name for extra providers
//   ROUNDHOUSE_ALERT_WEBHOOK   optional: a Slack (or similar) incoming-webhook URL for spend alerts
//   ROUNDHOUSE_TIMEOUT         seconds to wait for a provider to start answering before falling back (default 60)
//   ROUNDHOUSE_DATA_DIR        where everything is kept (default ./data)
//   ROUNDHOUSE_TRUST_PROXY     set to 1 behind a proxy such as Render's
//   ROUNDHOUSE_SECRET          signs sign-in cookies (made and kept in the data folder if not set)
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Store, InputError, month } from './src/store.js';
import { makeRouter } from './src/router.js';
import { RequestError } from './src/providers/common.js';
import { sameText, loadSecret, sessions, readCookie, sessionCookie, limiter, COOKIE } from './src/auth.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const SITE = path.join(here, 'site');
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8' };
const CSP = "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
const MAX_BODY = 25 * 1024 * 1024;
const LOOPBACK = (ip) => ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';

export function staticFile(urlPath) {
  let rel;
  try { rel = decodeURIComponent(urlPath); } catch { return null; }
  if (rel.endsWith('/')) rel += 'index.html';
  const parts = rel.split('/').filter(Boolean);
  if (!parts.length || !['app', 'shared', 'fonts', 'logo.svg', 'favicon.svg'].includes(parts[0])) return null;
  if (parts.some((p) => p === '..' || p.startsWith('.'))) return null;
  const file = path.join(SITE, ...parts);
  return file.startsWith(SITE + path.sep) ? file : null;
}

export function createServer({ env = process.env, dataDir, fetch: doFetch = fetch, log = console.log, now = () => Date.now() } = {}) {
  const dir = dataDir ?? env.ROUNDHOUSE_DATA_DIR ?? path.join(here, 'data');
  const store = new Store(dir, { now });
  const router = makeRouter({ store, env, fetch: doFetch, timeoutMs: (Number(env.ROUNDHOUSE_TIMEOUT) || 60) * 1000, now });
  const password = env.ROUNDHOUSE_PASSWORD || '';
  const trustProxy = env.ROUNDHOUSE_TRUST_PROXY === '1';
  const alertHook = env.ROUNDHOUSE_ALERT_WEBHOOK || '';
  const auth = sessions(loadSecret(env, dir), { now });
  const version = crypto.createHash('sha256').update(password).digest('hex').slice(0, 12);
  const loginLimit = limiter({ max: 10, windowMs: 15 * 60e3, now });
  const badKeyLimit = limiter({ max: 30, windowMs: 60e3, now });

  const send = (res, status, data, extra = {}) => {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...extra });
    res.end(JSON.stringify(data));
  };
  const apiError = (res, status, message, type = 'invalid_request_error') => send(res, status, { error: { message, type } });
  const remoteOf = (req) => {
    const fwd = req.headers['x-forwarded-for'];
    return trustProxy ? String(fwd || '').split(',').pop().trim() || req.socket.remoteAddress : req.socket.remoteAddress;
  };
  const isAdmin = (req) => {
    const s = auth.read(readCookie(req.headers.cookie, COOKIE));
    if (s?.who === 'admin' && password && s.version === version) return true;
    return !password && LOOPBACK(remoteOf(req)) && !(req.headers['x-forwarded-for'] && !trustProxy);
  };
  async function readJson(req, max = MAX_BODY) {
    const chunks = [];
    let size = 0;
    for await (const c of req) { size += c.length; if (size > max) throw new InputError('That request is too big.'); chunks.push(c); }
    try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { throw new InputError("The request isn't valid JSON."); }
  }

  /** Posts one spend alert per key per month, when a key passes its alert level. */
  function maybeAlert(key) {
    if (!key.monthlyLimit) return;
    const spent = store.keySpend(key.id) / 1e4; // millionths of a dollar to cents
    const m = month(now());
    if (spent < key.monthlyLimit * (key.alertAt / 100) || key.alerted === m) return;
    key.alerted = m;
    store.saveConfig();
    const text = `Roundhouse: key ${key.name}${key.customer ? ` (${key.customer})` : ''} has used ${Math.round((spent / key.monthlyLimit) * 100)}% of its $${(key.monthlyLimit / 100).toFixed(2)} monthly limit.`;
    log(text);
    if (alertHook) doFetch(alertHook, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text }) }).catch((e) => log(`Roundhouse: couldn't send the alert: ${e.message}`));
  }

  async function v1(req, res, route) {
    const m = /^Bearer\s+(\S+)$/i.exec(String(req.headers.authorization || '')) ?? [null, req.headers['x-api-key']];
    const key = store.findKey(m[1]);
    if (!key) {
      if (!badKeyLimit.take(remoteOf(req))) return apiError(res, 429, 'Too many requests with a wrong key.', 'rate_limit_error');
      return apiError(res, 401, 'Send a Roundhouse key as "Authorization: Bearer rh_...".', 'authentication_error');
    }
    if (route === '/v1/models' && req.method === 'GET') {
      return send(res, 200, { object: 'list', data: store.config.models.filter((x) => !key.models?.length || key.models.includes(x.alias)).map((x) => ({ id: x.alias, object: 'model', owned_by: x.provider })) });
    }
    if (route === '/v1/chat/completions' && req.method === 'POST') {
      if (key.monthlyLimit != null && store.keySpend(key.id) / 1e4 >= key.monthlyLimit) return apiError(res, 429, `This key has reached its monthly spend limit of $${(key.monthlyLimit / 100).toFixed(2)}.`, 'spend_limit_reached');
      const body = await readJson(req);
      const customer = String(req.headers['x-roundhouse-customer'] ?? body.metadata?.customer ?? key.customer ?? '').slice(0, 80);
      const feature = String(req.headers['x-roundhouse-feature'] ?? body.metadata?.feature ?? '').slice(0, 80);
      try {
        await router.chat(body, { key, customer, feature }, res);
      } catch (e) {
        if (!(e instanceof RequestError)) throw e;
        if (!res.headersSent) apiError(res, e.status, e.message, e.status >= 500 ? 'provider_error' : 'invalid_request_error');
      } finally {
        maybeAlert(key);
      }
      return;
    }
    return apiError(res, 404, 'Roundhouse answers POST /v1/chat/completions and GET /v1/models.');
  }

  async function api(req, res, url) {
    const method = req.method;
    const route = url.pathname.replace(/\/+$/, '');
    let m;
    if (route === '/api/login' && method === 'POST') {
      if (req.headers['x-roundhouse'] !== '1') return send(res, 403, { error: 'Sign in from the dashboard.' });
      if (!loginLimit.take(remoteOf(req))) return send(res, 429, { error: 'Too many tries. Wait 15 minutes and try again.' });
      const b = await readJson(req, 10000);
      if (!password || !sameText(String(b.password ?? ''), password)) return send(res, 401, { error: password ? 'That password isn\'t right.' : 'Set ROUNDHOUSE_PASSWORD to sign in from another computer.' });
      return send(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie(auth.make('admin', version), { secure: trustProxy || req.socket.encrypted }) });
    }
    if (route === '/api/logout' && method === 'POST') return send(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie('', {}) });
    if (!isAdmin(req)) return send(res, 401, { error: 'Please sign in.', passwordSet: Boolean(password) });
    if (method !== 'GET' && req.headers['x-roundhouse'] !== '1') return send(res, 403, { error: 'Changes must come from the dashboard.' });

    if (route === '/api/state' && method === 'GET') {
      const months = Object.keys(store.spend).sort().slice(-6);
      return send(res, 200, {
        month: month(now()),
        totals: store.monthTotals(),
        history: months.map((mm) => ({ month: mm, cost: store.spend[mm].cost, requests: store.spend[mm].requests })),
        providers: store.providers().map((p) => ({ ...p, builtIn: !store.config.providers.includes(p), configured: !p.keyEnv || Boolean(env[p.keyEnv]) })),
        models: store.config.models,
        keys: store.config.keys.map(({ hash, ...k }) => ({ ...k, spent: store.keySpend(k.id) })),
        logRequests: store.config.logRequests,
        setup: { passwordSet: Boolean(password), alerts: Boolean(alertHook) },
      });
    }
    if (route === '/api/logs' && method === 'GET') return send(res, 200, { logs: store.recentLogs(Math.min(1000, Number(url.searchParams.get('n')) || 200)) });
    if (route === '/api/settings' && method === 'PUT') {
      const b = await readJson(req, 10000);
      if (b.logRequests !== undefined) store.config.logRequests = Boolean(b.logRequests);
      store.saveConfig();
      return send(res, 200, { ok: true });
    }
    if (route === '/api/keys' && method === 'POST') { const out = store.addKey(await readJson(req, 10000)); const { hash, ...key } = out.key; return send(res, 201, { key, secret: out.secret }); }
    if ((m = /^\/api\/keys\/([a-f0-9]{12})(\/revoke)?$/.exec(route))) {
      if (m[2] && method === 'POST') { const { hash, ...k } = store.revokeKey(m[1]); return send(res, 200, { key: k }); }
      if (!m[2] && method === 'PUT') { const { hash, ...k } = store.updateKey(m[1], await readJson(req, 10000)); return send(res, 200, { key: k }); }
      return send(res, 405, { error: 'Not allowed.' });
    }
    if (route === '/api/models' && method === 'POST') return send(res, 201, { model: store.saveModel(await readJson(req, 10000)) });
    if ((m = /^\/api\/models\/(.+)$/.exec(route))) {
      const alias = decodeURIComponent(m[1]);
      if (method === 'PUT') return send(res, 200, { model: store.saveModel(await readJson(req, 10000), alias) });
      if (method === 'DELETE') { store.removeModel(alias); return send(res, 200, { ok: true }); }
      return send(res, 405, { error: 'Not allowed.' });
    }
    if (route === '/api/providers' && method === 'POST') return send(res, 201, { provider: store.addProvider(await readJson(req, 10000)) });
    if ((m = /^\/api\/providers\/([a-z][a-z0-9-]{1,39})$/.exec(route)) && method === 'DELETE') { store.removeProvider(m[1]); return send(res, 200, { ok: true }); }
    return send(res, 404, { error: 'Not found.' });
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    try {
      if (url.pathname === '/health') return send(res, 200, { ok: true });
      if (url.pathname.startsWith('/v1/')) return await v1(req, res, url.pathname.replace(/\/+$/, ''));
      if (url.pathname.startsWith('/api/')) return await api(req, res, url);
      if (url.pathname === '/' || url.pathname === '/app') { res.writeHead(302, { Location: '/app/' }); return res.end(); }
      if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405, { Allow: 'GET, HEAD' }); return res.end(); }
      const file = staticFile(url.pathname);
      if (!file || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('Not found.'); }
      const headers = { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' };
      if (file.endsWith('.html')) headers['Content-Security-Policy'] = CSP;
      res.writeHead(200, headers);
      if (req.method === 'HEAD') return res.end();
      fs.createReadStream(file).pipe(res);
    } catch (e) {
      const status = e instanceof InputError ? 400 : e instanceof RequestError ? e.status : 500;
      if (status === 500) log(e);
      if (res.headersSent) return res.end();
      if (url.pathname.startsWith('/v1/')) return apiError(res, status, status === 500 ? 'Something went wrong.' : e.message);
      send(res, status, { error: status === 500 ? 'Something went wrong.' : e.message });
    }
  });
  server.on('close', () => store.close());
  Object.assign(server, { store, password });
  return server;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT) || 8080;
  let server;
  try { server = createServer(); } catch (e) { console.error(e.message); process.exit(1); }
  server.listen(port, process.env.HOST || '127.0.0.1', () => {
    console.log(`Roundhouse is running at http://localhost:${port}/app/ and answering at http://localhost:${port}/v1`);
    const keys = ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'GEMINI_API_KEY'].filter((k) => process.env[k]);
    console.log(keys.length ? `  Provider keys found: ${keys.join(', ')}.` : '  No provider keys set yet. Add ANTHROPIC_API_KEY, OPENAI_API_KEY or GEMINI_API_KEY.');
    if (!server.password) console.log('  No ROUNDHOUSE_PASSWORD set, so the dashboard only works from this computer.');
  });
  const stop = () => { server.store.close(); process.exit(0); };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}
