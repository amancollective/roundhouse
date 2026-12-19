// Anthropic's Messages API (https://docs.anthropic.com/en/api/messages).
import { dataUrl, RequestError } from './common.js';

const FINISH = { end_turn: 'stop', stop_sequence: 'stop', max_tokens: 'length', refusal: 'content_filter', tool_use: 'tool_calls', pause_turn: 'stop' };

export function request(req, { baseUrl = 'https://api.anthropic.com', apiKey, model }) {
  const messages = req.messages.map((m) => ({
    role: m.role,
    content: m.parts.map((p) => {
      if (p.type === 'text') return { type: 'text', text: p.text };
      const d = dataUrl(p.url);
      if (d) return { type: 'image', source: { type: 'base64', media_type: d.mediaType, data: d.data } };
      if (/^https:\/\//i.test(p.url)) return { type: 'image', source: { type: 'url', url: p.url } };
      throw new RequestError('Images must be https:// URLs or data: URLs.');
    }),
  }));
  const body = { model, max_tokens: req.maxTokens ?? 4096, messages };
  if (req.system) body.system = req.system;
  if (req.temperature !== undefined) body.temperature = Math.min(1, req.temperature);
  if (req.topP !== undefined) body.top_p = req.topP;
  if (req.stop.length) body.stop_sequences = req.stop;
  if (req.stream) body.stream = true;
  return {
    url: `${baseUrl.replace(/\/+$/, '')}/v1/messages`,
    headers: { 'Content-Type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
    body,
  };
}

export function parse(json) {
  return {
    content: (json.content ?? []).filter((b) => b.type === 'text').map((b) => b.text).join(''),
    finish: FINISH[json.stop_reason] ?? 'stop',
    usage: { input: (json.usage?.input_tokens ?? 0) + (json.usage?.cache_read_input_tokens ?? 0) + (json.usage?.cache_creation_input_tokens ?? 0), output: json.usage?.output_tokens ?? 0 },
  };
}

/** Turns streamed events into { delta, finish, usage } pieces. */
export function streamer() {
  const usage = { input: 0, output: 0 };
  return (data) => {
    let e;
    try { e = JSON.parse(data); } catch { return null; }
    if (e.type === 'message_start') {
      const u = e.message?.usage ?? {};
      usage.input = (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);
      usage.output = u.output_tokens ?? 0;
      return null;
    }
    if (e.type === 'content_block_delta' && e.delta?.type === 'text_delta') return { delta: e.delta.text };
    if (e.type === 'message_delta') {
      if (e.usage?.output_tokens != null) usage.output = e.usage.output_tokens;
      return { finish: FINISH[e.delta?.stop_reason] ?? 'stop' };
    }
    if (e.type === 'message_stop') return { done: true, usage: { ...usage } };
    if (e.type === 'error') return { error: e.error?.message ?? 'The provider reported an error.' };
    return null;
  };
}
