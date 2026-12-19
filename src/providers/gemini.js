// Google's Gemini API (generateContent and streamGenerateContent).
import { dataUrl, RequestError } from './common.js';

const FINISH = { STOP: 'stop', MAX_TOKENS: 'length', SAFETY: 'content_filter', RECITATION: 'content_filter', BLOCKLIST: 'content_filter', PROHIBITED_CONTENT: 'content_filter', SPII: 'content_filter' };

export function request(req, { baseUrl = 'https://generativelanguage.googleapis.com', apiKey, model }) {
  const contents = req.messages.map((m) => ({
    role: m.role === 'assistant' ? 'model' : 'user',
    parts: m.parts.map((p) => {
      if (p.type === 'text') return { text: p.text };
      const d = dataUrl(p.url);
      if (d) return { inlineData: { mimeType: d.mediaType, data: d.data } };
      throw new RequestError('For Gemini, send images as data: URLs.');
    }),
  }));
  const body = { contents };
  if (req.system) body.systemInstruction = { parts: [{ text: req.system }] };
  const gc = {};
  if (req.maxTokens !== undefined) gc.maxOutputTokens = req.maxTokens;
  if (req.temperature !== undefined) gc.temperature = req.temperature;
  if (req.topP !== undefined) gc.topP = req.topP;
  if (req.stop.length) gc.stopSequences = req.stop;
  if (Object.keys(gc).length) body.generationConfig = gc;
  const action = req.stream ? 'streamGenerateContent?alt=sse' : 'generateContent';
  return {
    url: `${baseUrl.replace(/\/+$/, '')}/v1beta/models/${encodeURIComponent(model)}:${action}`,
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
    body,
  };
}

const textOf = (json) => (json.candidates?.[0]?.content?.parts ?? []).filter((p) => typeof p.text === 'string' && !p.thought).map((p) => p.text).join('');
const usageOf = (json) => ({ input: json.usageMetadata?.promptTokenCount ?? 0, output: (json.usageMetadata?.candidatesTokenCount ?? 0) + (json.usageMetadata?.thoughtsTokenCount ?? 0) });

export function parse(json) {
  if (!json.candidates?.length && json.promptFeedback?.blockReason) return { content: '', finish: 'content_filter', usage: usageOf(json) };
  return { content: textOf(json), finish: FINISH[json.candidates?.[0]?.finishReason] ?? 'stop', usage: usageOf(json) };
}

export function streamer() {
  let usage = { input: 0, output: 0 };
  return (data) => {
    let e;
    try { e = JSON.parse(data); } catch { return null; }
    if (e.error) return { error: e.error.message ?? 'The provider reported an error.' };
    if (e.usageMetadata) usage = usageOf(e);
    const out = {};
    const t = textOf(e);
    if (t) out.delta = t;
    const f = e.candidates?.[0]?.finishReason;
    if (f) { out.finish = FINISH[f] ?? 'stop'; out.done = true; out.usage = { ...usage }; }
    return Object.keys(out).length ? out : null;
  };
}
