// Shared pieces: the request every provider gets, and the OpenAI-format answers apps get back.

export class RequestError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

/** Text of an OpenAI-format content value (a string, or an array of parts). */
export function textOf(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.filter((p) => p?.type === 'text').map((p) => p.text ?? '').join('');
  return '';
}

/**
 * Checks an OpenAI-format chat request and turns it into the plain shape the providers use:
 * { system, messages: [{ role: 'user'|'assistant', parts: [{ type: 'text', text } | { type: 'image', url }] }], ... }
 */
export function normalize(body) {
  if (!body || typeof body !== 'object') throw new RequestError('Send a JSON body.');
  if (!Array.isArray(body.messages) || !body.messages.length) throw new RequestError('messages must be a non-empty array.');
  if (body.tools || body.functions) throw new RequestError('Roundhouse doesn\'t pass tool calls through yet. Send plain chat messages.');
  if (body.response_format && body.response_format.type !== 'text') throw new RequestError('Roundhouse doesn\'t translate structured outputs (response_format) yet. Ask for JSON in the prompt instead.');
  if (body.n != null && Number(body.n) !== 1) throw new RequestError('Roundhouse returns one answer per request, so n must be 1.');
  const system = [];
  const messages = [];
  for (const m of body.messages) {
    if (!m || typeof m !== 'object') throw new RequestError('Each message must be an object.');
    if (m.role === 'system' || m.role === 'developer') { system.push(textOf(m.content)); continue; }
    if (m.role !== 'user' && m.role !== 'assistant') throw new RequestError(`Unsupported message role "${m.role}".`);
    const parts = [];
    if (typeof m.content === 'string') parts.push({ type: 'text', text: m.content });
    else if (Array.isArray(m.content)) {
      for (const p of m.content) {
        if (p?.type === 'text') parts.push({ type: 'text', text: String(p.text ?? '') });
        else if (p?.type === 'image_url') parts.push({ type: 'image', url: String(p.image_url?.url ?? p.image_url ?? '') });
        else throw new RequestError(`Unsupported content part "${p?.type}".`);
      }
    } else if (m.content != null) throw new RequestError('Message content must be a string or an array of parts.');
    if (!parts.length) continue;
    const last = messages.at(-1);
    if (last && last.role === m.role) last.parts.push(...parts); else messages.push({ role: m.role, parts });
  }
  if (!messages.length || messages[0].role !== 'user') throw new RequestError('The first message (after any system messages) must come from the user.');
  const num = (v, min, max, name) => {
    if (v == null) return undefined;
    const n = Number(v);
    if (!Number.isFinite(n) || n < min || n > max) throw new RequestError(`${name} must be between ${min} and ${max}.`);
    return n;
  };
  const stop = body.stop == null ? [] : Array.isArray(body.stop) ? body.stop.map(String) : [String(body.stop)];
  return {
    system: system.join('\n\n'),
    messages,
    maxTokens: num(body.max_completion_tokens ?? body.max_tokens, 1, 1_000_000, 'max_tokens'),
    temperature: num(body.temperature, 0, 2, 'temperature'),
    topP: num(body.top_p, 0, 1, 'top_p'),
    stop: stop.slice(0, 4),
    stream: Boolean(body.stream),
    raw: body,
  };
}

/** Splits a data: URL into media type and base64 data, or null. */
export function dataUrl(url) {
  const m = /^data:([a-z]+\/[a-z0-9.+-]+);base64,(.+)$/i.exec(url);
  return m ? { mediaType: m[1].toLowerCase(), data: m[2] } : null;
}

export const newId = () => `chatcmpl-${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;

/** A whole OpenAI-format answer. */
export function completion({ id = newId(), model, content, finish, usage }) {
  return {
    id, object: 'chat.completion', created: Math.floor(Date.now() / 1000), model,
    choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: finish ?? 'stop' }],
    usage: { prompt_tokens: usage.input, completion_tokens: usage.output, total_tokens: usage.input + usage.output },
  };
}

/** One OpenAI-format streaming chunk. */
export function chunk({ id, model, delta, finish = null, usage }) {
  const c = { id, object: 'chat.completion.chunk', created: Math.floor(Date.now() / 1000), model, choices: usage && !delta && !finish ? [] : [{ index: 0, delta: delta ?? {}, finish_reason: finish }] };
  if (usage) c.usage = { prompt_tokens: usage.input, completion_tokens: usage.output, total_tokens: usage.input + usage.output };
  return c;
}

/** Reads server-sent events from a fetch response body, calling onData with each event's data. */
export async function readSse(body, onData) {
  const decoder = new TextDecoder();
  let buf = '';
  for await (const piece of body) {
    buf += decoder.decode(piece, { stream: true });
    let i;
    while ((i = buf.search(/\r?\n\r?\n/)) !== -1) {
      const block = buf.slice(0, i);
      buf = buf.slice(i).replace(/^\r?\n\r?\n/, '');
      const data = block.split(/\r?\n/).filter((l) => l.startsWith('data:')).map((l) => l.slice(5).replace(/^ /, '')).join('\n');
      if (data) await onData(data);
    }
  }
  const rest = buf.split(/\r?\n/).filter((l) => l.startsWith('data:')).map((l) => l.slice(5).replace(/^ /, '')).join('\n');
  if (rest) await onData(rest);
}
