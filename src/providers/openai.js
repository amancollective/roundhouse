// OpenAI's Chat Completions API, and any provider that copies it
// (Groq, Mistral, Together, OpenRouter, DeepSeek, Ollama and others).

export function request(req, { baseUrl = 'https://api.openai.com/v1', apiKey, model }) {
  const passthrough = ['frequency_penalty', 'presence_penalty', 'seed', 'response_format', 'logit_bias', 'user', 'n', 'reasoning_effort'];
  const body = { model, messages: req.raw.messages.filter((m) => m && m.role) };
  for (const k of passthrough) if (req.raw[k] !== undefined) body[k] = req.raw[k];
  if (req.maxTokens !== undefined) body.max_completion_tokens = req.maxTokens;
  if (req.temperature !== undefined) body.temperature = req.temperature;
  if (req.topP !== undefined) body.top_p = req.topP;
  if (req.stop.length) body.stop = req.stop;
  if (req.stream) { body.stream = true; body.stream_options = { include_usage: true }; }
  return {
    url: `${baseUrl.replace(/\/+$/, '')}/chat/completions`,
    headers: { 'Content-Type': 'application/json', ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}) },
    body,
  };
}

export function parse(json) {
  const choice = json.choices?.[0] ?? {};
  const content = typeof choice.message?.content === 'string' ? choice.message.content : '';
  return { content, finish: choice.finish_reason ?? 'stop', usage: { input: json.usage?.prompt_tokens ?? 0, output: json.usage?.completion_tokens ?? 0 } };
}

export function streamer() {
  const usage = { input: 0, output: 0 };
  let finish = null;
  return (data) => {
    if (data.trim() === '[DONE]') return { done: true, usage: { ...usage } };
    let e;
    try { e = JSON.parse(data); } catch { return null; }
    if (e.error) return { error: e.error.message ?? 'The provider reported an error.' };
    if (e.usage) { usage.input = e.usage.prompt_tokens ?? usage.input; usage.output = e.usage.completion_tokens ?? usage.output; }
    const c = e.choices?.[0];
    const out = {};
    if (typeof c?.delta?.content === 'string' && c.delta.content) out.delta = c.delta.content;
    if (c?.finish_reason && !finish) { finish = c.finish_reason; out.finish = finish; }
    return Object.keys(out).length ? out : null;
  };
}
