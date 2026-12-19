// The Roundhouse dashboard: spend, keys, models and logs.
(() => {
  const $ = (id) => document.getElementById(id);
  let state = null;
  let editingKey = null;
  let editingModel = null;
  let current = 'overview';

  function el(tag, attrs = {}, ...kids) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
      else if (k === 'text') e.textContent = v;
      else e.setAttribute(k, v === true ? '' : v);
    }
    for (const kid of kids.flat()) if (kid != null && kid !== false) e.append(kid);
    return e;
  }
  let toastTimer;
  function toast(msg) { const t = $('toast'); t.textContent = msg; t.hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, 3500); }
  async function api(path, { method = 'GET', body } = {}) {
    const res = await fetch(`/api${path}`, { method, headers: { Accept: 'application/json', ...(method !== 'GET' ? { 'Content-Type': 'application/json', 'X-Roundhouse': '1' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { const e = new Error(data.error || `Something went wrong (${res.status}).`); e.status = res.status; e.data = data; throw e; }
    return data;
  }
  const field = (form, name) => form.elements.namedItem(name);
  /** Millionths of a dollar as money. Small amounts keep more decimals. */
  const usd = (micro) => {
    const d = micro / 1e6;
    return d !== 0 && Math.abs(d) < 1 ? `$${d.toFixed(d < 0.01 ? 4 : 3)}` : new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD' }).format(d);
  };
  const cents = (c) => new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD' }).format(c / 100);
  const time = (iso) => new Date(iso).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit' });

  $('login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    $('login-error').hidden = true;
    try { await api('/login', { method: 'POST', body: { password: $('login-password').value } }); $('login-password').value = ''; await load(); } catch (err) { $('login-error').textContent = err.message; $('login-error').hidden = false; }
  });
  $('logout').addEventListener('click', async () => { await api('/logout', { method: 'POST' }).catch(() => {}); location.reload(); });

  async function load(tab) {
    try { state = await api('/state'); } catch (e) {
      if (e.status === 401) {
        $('dash').hidden = true; $('login').hidden = false;
        if (e.data?.passwordSet === false) $('login-lead').textContent = 'This dashboard only opens on the computer running Roundhouse until ROUNDHOUSE_PASSWORD is set.';
        return;
      }
      return toast(e.message);
    }
    $('login').hidden = true; $('dash').hidden = false;
    $('logout').hidden = !state.setup.passwordSet;
    renderOverview(); renderKeys(); renderModels();
    show(tab ?? current);
  }
  function show(tab) {
    current = tab;
    for (const b of document.querySelectorAll('.tabs button')) b.setAttribute('aria-current', b.dataset.tab === tab ? 'page' : 'false');
    for (const t of ['overview', 'keys', 'models', 'logs']) $(`t-${t}`).hidden = t !== tab;
    if (tab === 'logs') loadLogs();
  }
  for (const b of document.querySelectorAll('.tabs button')) b.addEventListener('click', () => show(b.dataset.tab));

  // ---------- spend ----------
  function bars(target, bucket) {
    const rows = Object.entries(bucket).sort((a, b) => b[1] - a[1]);
    const top = rows.slice(0, 6);
    const rest = rows.slice(6).reduce((a, [, v]) => a + v, 0);
    if (rest) top.push(['everything else', rest]);
    const max = Math.max(1, ...top.map(([, v]) => v));
    target.replaceChildren(...top.map(([name, v]) => {
      const fill = el('div', { class: 'fill' });
      fill.style.width = `${Math.max(2, (v / max) * 100)}%`;
      return el('li', {}, el('div', { class: 'label' }, el('span', { text: name }), el('span', { text: usd(v) })), el('div', { class: 'track' }, fill));
    }));
    if (!top.length) target.append(el('li', { class: 'mute', text: 'Nothing yet this month.' }));
  }
  function renderOverview() {
    const t = state.totals;
    $('month-title').textContent = new Date(`${state.month}-01T00:00:00Z`).toLocaleDateString(undefined, { month: 'long', year: 'numeric', timeZone: 'UTC' });
    $('o-cost').textContent = usd(t.cost);
    $('o-requests').textContent = t.requests.toLocaleString();
    $('o-fallbacks').textContent = t.fallbacks.toLocaleString();
    $('o-errors').textContent = t.errors.toLocaleString();
    bars($('by-customer'), t.byCustomer); bars($('by-feature'), t.byFeature); bars($('by-model'), t.byModel);
    const item = (ok, title, help) => el('li', {}, el('span', { class: `mark ${ok ? 'ok' : 'todo'}`, 'aria-hidden': 'true', text: ok ? '✓' : '!' }), el('div', {}, el('strong', { text: `${ok ? '' : 'To do: '}${title}` }), el('p', { class: 'mute', text: help })));
    const ready = state.providers.filter((p) => p.configured && p.keyEnv);
    const unpriced = state.models.filter((m) => m.priceIn == null || m.priceOut == null);
    $('setup').replaceChildren(
      item(ready.length > 0, 'A provider key', ready.length ? `Keys found for ${ready.map((p) => p.name).join(', ')}.` : 'Set ANTHROPIC_API_KEY, OPENAI_API_KEY or GEMINI_API_KEY and restart Roundhouse.'),
      item(state.models.length > 0, 'Your models', state.models.length ? `${state.models.length} model${state.models.length === 1 ? '' : 's'} set up.` : 'Add a model on the Models tab: a short name, the provider and its model name.'),
      item(!unpriced.length, 'Prices', unpriced.length ? `Add prices for ${unpriced.map((m) => m.alias).join(', ')}, or their cost shows as $0.` : 'Every model has a price, so spend is counted.'),
      item(state.keys.some((k) => !k.revokedAt), 'A Roundhouse key', state.keys.length ? 'Your apps call Roundhouse with these.' : 'Make a key on the Keys tab for each app.'),
      item(state.setup.passwordSet, 'Dashboard password', state.setup.passwordSet ? 'Set with ROUNDHOUSE_PASSWORD.' : 'Set ROUNDHOUSE_PASSWORD before putting this on a server.'),
    );
    const model = state.models[0]?.alias ?? 'fast';
    $('snippet').textContent = `curl ${location.origin}/v1/chat/completions \\
  -H "Authorization: Bearer $ROUNDHOUSE_KEY" \\
  -H "Content-Type: application/json" \\
  -H "X-Roundhouse-Feature: search" \\
  -d '{"model": "${model}", "messages": [{"role": "user", "content": "Hello"}]}'

# With the OpenAI SDK (Python or JavaScript), change two settings:
#   base_url = "${location.origin}/v1"
#   api_key  = your Roundhouse key`;
  }

  // ---------- keys ----------
  function renderKeys() {
    $('keys').replaceChildren(...state.keys.map((k) => {
      const spentCents = k.spent / 1e4;
      const meter = k.monthlyLimit != null ? (() => {
        const pct = k.monthlyLimit ? Math.min(100, (spentCents / k.monthlyLimit) * 100) : 100;
        const fill = el('div', { class: `fill ${pct >= 100 ? 'over' : pct >= k.alertAt ? 'warn' : ''}` });
        fill.style.width = `${pct}%`;
        return el('div', { class: 'meter' }, el('span', { class: 'mute', text: `${cents(k.monthlyLimit)} a month · alert at ${k.alertAt}%` }), el('div', { class: 'track' }, fill));
      })() : el('span', { class: 'mute', text: 'No limit' });
      return el('tr', {},
        el('td', {}, el('strong', { text: k.name }), ' ', k.revokedAt ? el('span', { class: 'pill paused', text: 'Revoked' }) : null, el('span', { class: 'sub mono', text: `${k.prefix}…` })),
        el('td', { text: k.customer || '—' }),
        el('td', { class: 'num', text: usd(k.spent) }),
        el('td', {}, meter),
        el('td', { text: k.models?.length ? k.models.join(', ') : 'All' }),
        el('td', { class: 'acts' }, k.revokedAt ? null : [
          el('button', { class: 'btn small', type: 'button', onclick: () => keyForm(k), text: 'Edit' }), ' ',
          el('button', { class: 'btn small danger', type: 'button', onclick: () => revoke(k), text: 'Revoke' })]));
    }));
    if (!state.keys.length) $('keys').append(el('tr', {}, el('td', { colspan: '6', class: 'mute', text: 'No keys yet.' })));
  }
  function keyForm(k) {
    editingKey = k ?? null;
    const f = $('key-form');
    f.reset();
    $('new-secret').hidden = true;
    $('kf-title').textContent = k ? `Edit ${k.name}` : 'Make a key';
    $('kf-error').hidden = true;
    field(f, 'name').value = k?.name ?? '';
    field(f, 'customer').value = k?.customer ?? '';
    field(f, 'limit').value = k?.monthlyLimit != null ? (k.monthlyLimit / 100).toFixed(2) : '';
    field(f, 'alertAt').value = k?.alertAt ?? 80;
    field(f, 'models').value = (k?.models ?? []).join('\n');
    f.hidden = false;
    field(f, 'name').focus();
  }
  $('add-key').addEventListener('click', () => keyForm());
  $('kf-cancel').addEventListener('click', () => { $('key-form').hidden = true; });
  $('key-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    const limit = field(f, 'limit').value;
    const body = { name: field(f, 'name').value, customer: field(f, 'customer').value, monthlyLimit: limit === '' ? null : Math.round(Number(limit) * 100), alertAt: Number(field(f, 'alertAt').value), models: field(f, 'models').value.split(/[\n,]/).map((s) => s.trim()).filter(Boolean) };
    try {
      if (editingKey) { await api(`/keys/${editingKey.id}`, { method: 'PUT', body }); f.hidden = true; toast('Saved.'); await load('keys'); return; }
      const out = await api('/keys', { method: 'POST', body });
      f.hidden = true;
      await load('keys');
      $('secret').value = out.secret;
      $('new-secret').hidden = false;
      $('secret').focus(); $('secret').select();
    } catch (err) { $('kf-error').textContent = err.message; $('kf-error').hidden = false; }
  });
  $('copy-secret').addEventListener('click', async () => { try { await navigator.clipboard.writeText($('secret').value); toast('Key copied.'); } catch { $('secret').select(); } });
  async function revoke(k) {
    if (!confirm(`Revoke ${k.name}? Apps using it stop working straight away. This can't be undone.`)) return;
    try { await api(`/keys/${k.id}/revoke`, { method: 'POST' }); await load('keys'); } catch (e) { toast(e.message); }
  }

  // ---------- models and providers ----------
  function renderModels() {
    const provName = (id) => state.providers.find((p) => p.id === id)?.name ?? id;
    $('models').replaceChildren(...state.models.map((m) => el('tr', {},
      el('td', { class: 'mono', text: m.alias }),
      el('td', {}, provName(m.provider), el('span', { class: 'sub mono', text: m.model })),
      el('td', { class: 'num', text: m.priceIn ?? '—' }),
      el('td', { class: 'num', text: m.priceOut ?? '—' }),
      el('td', { class: 'mono', text: m.fallbacks.join(' → ') || '—' }),
      el('td', { class: 'acts' }, el('button', { class: 'btn small', type: 'button', onclick: () => modelForm(m), text: 'Edit' })))));
    if (!state.models.length) $('models').append(el('tr', {}, el('td', { colspan: '6', class: 'mute', text: 'No models yet. Add one to start.' })));
    $('mf-provider').replaceChildren(...state.providers.map((p) => el('option', { value: p.id, text: `${p.name}${p.configured ? '' : ' (no key yet)'}` })));
    $('providers').replaceChildren(...state.providers.map((p) => el('li', {},
      el('div', {}, el('strong', { text: p.name }), ' ', el('span', { class: 'mono mute', text: p.baseUrl }), el('div', { class: p.configured ? 'mute ok-text' : 'mute', text: p.keyEnv ? (p.configured ? `Key found in ${p.keyEnv}` : `No key: set ${p.keyEnv}`) : 'No key needed' })),
      p.builtIn ? null : el('button', { class: 'btn small danger', type: 'button', onclick: () => removeProvider(p), text: 'Remove' }))));
  }
  function modelForm(m) {
    editingModel = m ?? null;
    const f = $('model-form');
    f.reset();
    $('mf-title').textContent = m ? `Edit ${m.alias}` : 'Add a model';
    $('mf-delete').hidden = !m;
    $('mf-error').hidden = true;
    field(f, 'alias').value = m?.alias ?? '';
    field(f, 'alias').disabled = Boolean(m);
    field(f, 'provider').value = m?.provider ?? state.providers.find((p) => p.configured && p.keyEnv)?.id ?? 'anthropic';
    field(f, 'model').value = m?.model ?? '';
    field(f, 'fallbacks').value = (m?.fallbacks ?? []).join(', ');
    field(f, 'priceIn').value = m?.priceIn ?? '';
    field(f, 'priceOut').value = m?.priceOut ?? '';
    f.hidden = false;
    field(f, m ? 'model' : 'alias').focus();
  }
  $('add-model').addEventListener('click', () => modelForm());
  $('mf-cancel').addEventListener('click', () => { $('model-form').hidden = true; });
  $('model-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    const body = { alias: field(f, 'alias').value, provider: field(f, 'provider').value, model: field(f, 'model').value, fallbacks: field(f, 'fallbacks').value.split(',').map((s) => s.trim()).filter(Boolean), priceIn: field(f, 'priceIn').value, priceOut: field(f, 'priceOut').value };
    try {
      if (editingModel) await api(`/models/${encodeURIComponent(editingModel.alias)}`, { method: 'PUT', body }); else await api('/models', { method: 'POST', body });
      f.hidden = true; toast('Saved.'); await load('models');
    } catch (err) { $('mf-error').textContent = err.message; $('mf-error').hidden = false; }
  });
  $('mf-delete').addEventListener('click', async () => {
    if (!editingModel || !confirm(`Delete ${editingModel.alias}? Apps asking for it will get an error.`)) return;
    try { await api(`/models/${encodeURIComponent(editingModel.alias)}`, { method: 'DELETE' }); $('model-form').hidden = true; await load('models'); } catch (err) { toast(err.message); }
  });
  $('add-provider').addEventListener('click', () => { $('provider-form').reset(); $('pf-error').hidden = true; $('provider-form').hidden = false; });
  $('pf-cancel').addEventListener('click', () => { $('provider-form').hidden = true; });
  $('provider-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    try {
      await api('/providers', { method: 'POST', body: { id: field(f, 'id').value, name: field(f, 'id').value, kind: field(f, 'kind').value, baseUrl: field(f, 'baseUrl').value, keyEnv: field(f, 'keyEnv').value } });
      f.hidden = true; toast('Provider added. Set its key and restart Roundhouse if you haven\'t.'); await load('models');
    } catch (err) { $('pf-error').textContent = err.message; $('pf-error').hidden = false; }
  });
  async function removeProvider(p) {
    if (!confirm(`Remove ${p.name}?`)) return;
    try { await api(`/providers/${p.id}`, { method: 'DELETE' }); await load('models'); } catch (e) { toast(e.message); }
  }

  // ---------- logs ----------
  async function loadLogs() {
    $('log-toggle').checked = state.logRequests;
    try {
      const { logs } = await api('/logs');
      $('logs').replaceChildren(...logs.map((l) => {
        const status = l.status >= 400 ? el('span', { class: 'status-bad', title: l.error ?? '', text: `${l.status}` }) : l.fallbackFrom ? el('span', { class: 'status-fb', title: (l.failures ?? []).join(' '), text: `200 via ${l.served}` }) : el('span', { class: 'status-ok', text: '200' });
        return el('tr', {},
          el('td', { class: 'mono', text: time(l.at) }),
          el('td', { text: l.key }),
          el('td', { text: l.feature || '—' }),
          el('td', { class: 'mono', text: `${l.model}${l.stream ? ' (stream)' : ''}` }),
          el('td', {}, status),
          el('td', { class: 'num', text: `${(l.ms / 1000).toFixed(2)} s` }),
          el('td', { class: 'num', text: `${l.input} / ${l.output}` }),
          el('td', { class: 'num', text: usd(l.cost) }));
      }));
      if (!logs.length) $('logs').append(el('tr', {}, el('td', { colspan: '8', class: 'mute', text: state.logRequests ? 'No requests yet.' : 'Request logs are switched off.' })));
    } catch (e) { toast(e.message); }
  }
  $('refresh-logs').addEventListener('click', loadLogs);
  $('log-toggle').addEventListener('change', async (e) => {
    try { await api('/settings', { method: 'PUT', body: { logRequests: e.target.checked } }); state.logRequests = e.target.checked; toast(e.target.checked ? 'Logging requests.' : 'Request logs switched off.'); } catch (err) { toast(err.message); }
  });

  load();
})();
