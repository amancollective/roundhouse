// Keys, models, providers, spend and request logs.
//   data/config.json   keys (hashed), models and extra providers
//   data/spend.json    totals per month, by key, customer, feature and model
//   data/requests.log  one line per request: timings, tokens and cost, never the prompt or answer
// Provider API keys are never stored here: they stay in environment variables.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export class InputError extends Error {}

export const newId = (n = 6) => crypto.randomBytes(n).toString('hex');
export const hashKey = (key) => crypto.createHash('sha256').update(String(key)).digest('hex');
const text = (v, max) => String(v ?? '').trim().slice(0, max);
const ALIAS = /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,79}$/;
const ENV = /^[A-Z][A-Z0-9_]{1,63}$/;
export const KINDS = ['anthropic', 'openai', 'gemini'];
export const BUILT_IN = [
  { id: 'anthropic', name: 'Anthropic', kind: 'anthropic', baseUrl: 'https://api.anthropic.com', keyEnv: 'ANTHROPIC_API_KEY' },
  { id: 'openai', name: 'OpenAI', kind: 'openai', baseUrl: 'https://api.openai.com/v1', keyEnv: 'OPENAI_API_KEY' },
  { id: 'google', name: 'Google Gemini', kind: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com', keyEnv: 'GEMINI_API_KEY' },
];
export const month = (t = Date.now()) => new Date(t).toISOString().slice(0, 7);

export function checkProvider(input, old = {}, ids = []) {
  const id = text(input.id ?? old.id, 40).toLowerCase();
  const p = { id, name: text(input.name ?? old.name, 60) || id, kind: input.kind ?? old.kind ?? 'openai', baseUrl: text(input.baseUrl ?? old.baseUrl, 300).replace(/\/+$/, ''), keyEnv: text(input.keyEnv ?? old.keyEnv, 64) };
  const problems = [];
  if (!/^[a-z][a-z0-9-]{1,39}$/.test(id)) problems.push('A provider ID is 2 to 40 lower-case letters, digits or -.');
  else if (!old.id && ids.includes(id)) problems.push(`There's already a provider called ${id}.`);
  if (!KINDS.includes(p.kind)) problems.push('Pick Anthropic, OpenAI-compatible or Gemini.');
  if (!/^https?:\/\/[^\s]+$/i.test(p.baseUrl)) problems.push('The base URL should start with https:// (or http:// for a provider on your own machine).');
  if (p.keyEnv && !ENV.test(p.keyEnv)) problems.push('The key setting should be an environment variable name like GROQ_API_KEY.');
  if (problems.length) throw new InputError(problems.join(' '));
  return p;
}

export function checkModel(input, old = {}, aliases = [], providerIds = []) {
  const price = (v, name) => {
    if (v === '' || v == null) return null;
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0 || n > 10000) throw new InputError(`${name} should be a price in dollars per million tokens.`);
    return n;
  };
  const m = {
    alias: text(input.alias ?? old.alias, 80),
    provider: text(input.provider ?? old.provider, 40),
    model: text(input.model ?? old.model, 120),
    priceIn: price(input.priceIn !== undefined ? input.priceIn : old.priceIn, 'The input price'),
    priceOut: price(input.priceOut !== undefined ? input.priceOut : old.priceOut, 'The output price'),
    fallbacks: (Array.isArray(input.fallbacks) ? input.fallbacks : old.fallbacks ?? []).map((f) => text(f, 80)).filter(Boolean).slice(0, 5),
  };
  const problems = [];
  if (!ALIAS.test(m.alias)) problems.push('A model name is letters, digits and . _ : / -, like fast or claude-sonnet.');
  else if (!old.alias && aliases.includes(m.alias)) problems.push(`There's already a model called ${m.alias}.`);
  if (!providerIds.includes(m.provider)) problems.push('Pick a provider.');
  if (!m.model) problems.push('Add the provider\'s own model name.');
  if (m.fallbacks.includes(m.alias)) problems.push('A model can\'t fall back to itself.');
  if (problems.length) throw new InputError(problems.join(' '));
  return m;
}

export function checkKey(input, old = {}) {
  const limit = input.monthlyLimit === undefined ? old.monthlyLimit ?? null : input.monthlyLimit === null || input.monthlyLimit === '' ? null : Math.round(Number(input.monthlyLimit));
  const alertAt = Math.round(Number(input.alertAt ?? old.alertAt ?? 80));
  const k = { name: text(input.name ?? old.name, 80), customer: text(input.customer ?? old.customer, 80), monthlyLimit: limit, alertAt, models: (Array.isArray(input.models) ? input.models : old.models ?? []).map((x) => text(x, 80)).filter(Boolean) };
  const problems = [];
  if (!k.name) problems.push('Give the key a name, like acme-prod.');
  if (limit !== null && !(Number.isFinite(limit) && limit >= 0)) problems.push('The monthly limit should be an amount in cents, or empty for no limit.');
  if (!(alertAt >= 1 && alertAt <= 100)) problems.push('Alert at a percentage between 1 and 100.');
  if (problems.length) throw new InputError(problems.join(' '));
  return k;
}

export class Store {
  constructor(dir, { now = () => Date.now() } = {}) {
    this.dir = dir;
    this.now = now;
    fs.mkdirSync(dir, { recursive: true });
    const c = this.#read('config.json', {});
    this.config = { keys: c.keys ?? [], models: c.models ?? [], providers: c.providers ?? [], logRequests: c.logRequests ?? true };
    this.spend = this.#read('spend.json', {});
    this.logFile = path.join(dir, 'requests.log');
    this.dirty = false;
    this.timer = setInterval(() => this.flush(), 5000);
    this.timer.unref();
  }
  #read(rel, fallback) {
    try { return JSON.parse(fs.readFileSync(path.join(this.dir, rel), 'utf8')); } catch (e) {
      if (e.code === 'ENOENT') return fallback;
      throw new Error(`Roundhouse couldn't read ${rel}: ${e.message}`);
    }
  }
  #write(rel, data) {
    const file = path.join(this.dir, rel);
    const tmp = `${file}.${process.pid}.${newId(3)}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data), { mode: 0o600 });
    fs.renameSync(tmp, file);
  }
  saveConfig() { this.#write('config.json', this.config); }
  flush() { if (this.dirty) { this.#write('spend.json', this.spend); this.dirty = false; } }
  close() { clearInterval(this.timer); this.flush(); }

  // ---------- providers and models ----------
  providers() { return [...BUILT_IN, ...this.config.providers]; }
  provider(id) { return this.providers().find((p) => p.id === id) ?? null; }
  addProvider(input) {
    const p = checkProvider(input, {}, this.providers().map((x) => x.id));
    this.config.providers.push(p);
    this.saveConfig();
    return p;
  }
  removeProvider(id) {
    if (this.config.models.some((m) => m.provider === id)) throw new InputError('Some models use this provider. Change or delete them first.');
    this.config.providers = this.config.providers.filter((p) => p.id !== id);
    this.saveConfig();
  }
  model(alias) { return this.config.models.find((m) => m.alias === alias) ?? null; }
  saveModel(input, oldAlias) {
    const old = oldAlias ? this.model(oldAlias) : null;
    if (oldAlias && !old) throw new InputError('No such model.');
    const m = checkModel({ ...input, alias: old ? old.alias : input.alias }, old ?? {}, this.config.models.map((x) => x.alias), this.providers().map((p) => p.id));
    if (old) Object.assign(old, m); else this.config.models.push(m);
    this.saveConfig();
    return m;
  }
  removeModel(alias) { this.config.models = this.config.models.filter((m) => m.alias !== alias); this.saveConfig(); }

  // ---------- keys ----------
  /** Makes a key. The full key is returned once; only its hash is kept. */
  addKey(input) {
    const k = checkKey(input);
    const secret = `rh_${crypto.randomBytes(24).toString('base64url')}`;
    const key = { id: newId(), ...k, prefix: secret.slice(0, 9), hash: hashKey(secret), createdAt: new Date(this.now()).toISOString(), revokedAt: null, alerted: null };
    this.config.keys.push(key);
    this.saveConfig();
    return { key, secret };
  }
  updateKey(id, input) {
    const k = this.config.keys.find((x) => x.id === id);
    if (!k) throw new InputError('No such key.');
    Object.assign(k, checkKey(input, k));
    this.saveConfig();
    return k;
  }
  revokeKey(id) {
    const k = this.config.keys.find((x) => x.id === id);
    if (!k) throw new InputError('No such key.');
    k.revokedAt = k.revokedAt ?? new Date(this.now()).toISOString();
    this.saveConfig();
    return k;
  }
  findKey(secret) {
    if (!/^rh_[A-Za-z0-9_-]{32}$/.test(String(secret ?? ''))) return null;
    const h = hashKey(secret);
    return this.config.keys.find((k) => !k.revokedAt && crypto.timingSafeEqual(Buffer.from(k.hash), Buffer.from(h))) ?? null;
  }

  // ---------- spend ----------
  monthTotals(m = month(this.now())) {
    return (this.spend[m] ??= { requests: 0, fallbacks: 0, errors: 0, cost: 0, byKey: {}, byCustomer: {}, byFeature: {}, byModel: {} });
  }
  /** Cost so far this month for a key, in millionths of a dollar. */
  keySpend(id) { return this.monthTotals().byKey[id] ?? 0; }
  record(entry) {
    const t = this.monthTotals();
    t.requests += 1;
    if (entry.fallbackFrom) t.fallbacks += 1;
    if (entry.status >= 400) t.errors += 1;
    const c = entry.cost ?? 0;
    t.cost += c;
    const add = (bucket, k) => { if (k) bucket[k] = (bucket[k] ?? 0) + c; };
    add(t.byKey, entry.keyId); add(t.byCustomer, entry.customer || '(none)'); add(t.byFeature, entry.feature || '(none)'); add(t.byModel, entry.model);
    const months = Object.keys(this.spend).sort();
    for (const m of months.slice(0, Math.max(0, months.length - 24))) delete this.spend[m];
    this.dirty = true;
    if (this.config.logRequests) {
      fs.appendFileSync(this.logFile, `${JSON.stringify(entry)}\n`);
      try { if (fs.statSync(this.logFile).size > 20 * 1024 * 1024) fs.renameSync(this.logFile, `${this.logFile}.1`); } catch { /* fine */ }
    }
  }
  /** The newest `n` log lines, newest first. */
  recentLogs(n = 200) {
    let txt = '';
    try {
      const fd = fs.openSync(this.logFile, 'r');
      const size = fs.fstatSync(fd).size;
      const len = Math.min(size, 512 * 1024);
      const buf = Buffer.alloc(len);
      fs.readSync(fd, buf, 0, len, size - len);
      fs.closeSync(fd);
      txt = buf.toString('utf8');
    } catch { return []; }
    return txt.split('\n').filter(Boolean).slice(-n).reverse().map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  }
}

/** Cost of a request in millionths of a dollar: tokens times dollars per million tokens. */
export const costOf = (m, usage) => Math.round((usage.input ?? 0) * (m?.priceIn ?? 0) + (usage.output ?? 0) * (m?.priceOut ?? 0));
