<p align="center">
  <picture>
    <source media="(prefers-color-scheme: light)" srcset="assets/brand/roundhouse-logo-on-light.svg">
    <img src="assets/brand/roundhouse-logo.svg" alt="Roundhouse" width="280">
  </picture>
</p>

<p align="center"><b>Every AI model your app calls, through one door.</b><br>One API for Anthropic, OpenAI and Google, backup models when a provider fails, monthly limits per key, and a clear bill by customer and feature. You host it.</p>

<p align="center">
  <a href="#install-it"><b>Install it</b></a> ·
  <a href="#call-it-from-your-app">Call it from your app</a> ·
  <a href="#backups">Backups</a> ·
  <a href="https://amancollective.github.io/roundhouse/">Website</a>
</p>

![The Roundhouse dashboard: this month's AI spend, requests, backups used and failures, spend by customer and by feature, and a short list of recent requests.](docs/example.png)

## What it does

If your product calls AI models, you soon have three problems. Each provider has its own way of being called. When one is down, your feature is down. And the monthly bill arrives as one number, with no way to tell which customer or feature ran it up. Roundhouse sits between your app and the providers and takes care of all three.

- **One way to call every model.** Your app sends the common chat format that most AI libraries already speak (the OpenAI one). Roundhouse turns each request into what Anthropic, OpenAI or Google expects, and turns the answer back. Streaming works too.
- **Short names you control.** Your code asks for `fast` or `smart`. On the dashboard you choose which real model each name means, and you can change it later without touching your code.
- **Backups when a provider fails.** Give each name a list of backups. If the first model is down, overloaded or too slow, Roundhouse quietly tries the next.
- **Spend you can see and cap.** Give each app or customer its own Roundhouse key with a monthly limit and an alert to Slack. The dashboard splits spend by customer, feature, key and model.
- **Your keys stay yours.** Provider keys live only on your server. Roundhouse counts tokens and costs. It never stores what your users wrote or what the model answered.
- **No markup and no per-request fee.** You pay the providers directly.

## Install it

Roundhouse is a small Node app with no dependencies. It needs to run somewhere that's always on, close to your app. Pick one way:

### On Render

1. Fork this repository on GitHub.
2. In [Render](https://render.com), click **New**, then **Blueprint**, and pick your fork. Render reads `render.yaml` and sets everything up, with a small disk for your settings and totals. The disk needs a paid plan; on the free plan everything would be lost each time the app restarts.
3. Render asks for your provider keys. Fill in the ones you use (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`) and leave the others empty. `ROUNDHOUSE_ALERT_WEBHOOK` is optional; see [Settings](#settings).
4. Open your app's address and sign in. The password is the `ROUNDHOUSE_PASSWORD` value Render made for you, under **Environment**.

### With Docker

```bash
docker build -t roundhouse .
docker run -d -p 8080:8080 -v roundhouse-data:/data \
  -e ROUNDHOUSE_PASSWORD='choose-a-long-password' \
  -e ANTHROPIC_API_KEY='sk-ant-...' \
  roundhouse
```

Open `http://your-server:8080` and sign in with that password. Put it behind HTTPS (a reverse proxy such as Caddy, or your host's load balancer) before your apps call it over the internet, and set `ROUNDHOUSE_TRUST_PROXY=1` when you do.

### On your own computer, to try it

You need [Node.js](https://nodejs.org) 22 or newer.

```bash
git clone https://github.com/amancollective/roundhouse.git
cd roundhouse
ANTHROPIC_API_KEY='sk-ant-...' npm start
```

Open [http://localhost:8080](http://localhost:8080). Without a password, the dashboard only opens on the computer running it.

## Set it up

The dashboard's **Spend** tab has a checklist that shows what's left. In short:

1. **Add your models.** On the **Models** tab, click **Add a model**. Give it a short name your code will use (like `fast`), pick the provider, and type that provider's model name exactly as their documentation spells it. Add its prices per million tokens, from the provider's pricing page, so Roundhouse can count the cost.
2. **Add backups.** Edit a model and list other short names to try if it fails, like `fast-backup`. Backups from a different provider help most, since a provider's outage usually takes all its models down together.
3. **Make a key for each app.** On the **Keys** tab, click **Make a key**. Name it, add the customer it belongs to if it's for one, and set a monthly limit if you want one. Roundhouse shows the key once, so copy it straight away.

## Call it from your app

Anything that can call OpenAI's chat API can call Roundhouse. Change two settings: the address, to your Roundhouse address followed by `/v1`, and the key, to your Roundhouse key. Then ask for your own short names.

With the OpenAI library for JavaScript:

```js
import OpenAI from 'openai';

const ai = new OpenAI({
  baseURL: 'https://your-roundhouse.example.com/v1',
  apiKey: process.env.ROUNDHOUSE_KEY,
});

const answer = await ai.chat.completions.create({
  model: 'fast',
  messages: [{ role: 'user', content: 'Write a subject line for this email…' }],
}, { headers: { 'X-Roundhouse-Feature': 'email-drafts', 'X-Roundhouse-Customer': 'acme' } });
```

With Python:

```python
import os
from openai import OpenAI

ai = OpenAI(base_url="https://your-roundhouse.example.com/v1", api_key=os.environ["ROUNDHOUSE_KEY"])
answer = ai.chat.completions.create(
    model="smart",
    messages=[{"role": "user", "content": "Summarise this support ticket…"}],
    extra_headers={"X-Roundhouse-Feature": "ticket-summary"},
)
```

Or with plain `curl`:

```bash
curl https://your-roundhouse.example.com/v1/chat/completions \
  -H "Authorization: Bearer $ROUNDHOUSE_KEY" \
  -H "Content-Type: application/json" \
  -d '{"model": "fast", "messages": [{"role": "user", "content": "Hello"}]}'
```

The two optional headers are how the bill gets split:

| Header | What it does |
| --- | --- |
| `X-Roundhouse-Feature` | Which part of your product made the call, like `search` or `email-drafts`. |
| `X-Roundhouse-Customer` | Which of your customers it was for. If you leave it out, the customer set on the key is used. |

Each answer comes back with `X-Roundhouse-Model` (the short name that answered) and `X-Roundhouse-Provider`, and `X-Roundhouse-Fallbacks` when a backup had to step in.

**What's supported:** text and images in, text out, streamed or not, with `max_tokens`, `temperature`, `top_p` and `stop`. Tool calling and structured outputs aren't translated yet; Roundhouse refuses those requests with a clear error rather than sending something half right.

## Backups

When Roundhouse tries a model and the provider is down (an error starting with 5), overloaded (429), or doesn't start answering within the timeout, it tries the next backup in the list. When the provider says the request itself is wrong (a bad model name, a prompt that's too long), it stops and sends that error back, because a backup would fail the same way.

A streamed answer can only switch to a backup before its first words are sent. Once the answer has started, Roundhouse keeps to that model.

You can also choose backups per request, which replaces the model's own list for that call:

```json
{ "model": "smart", "fallback": ["smart-backup", "fast"], "messages": [ ... ] }
```

## Limits and alerts

A key with a monthly limit is refused, with error `spend_limit_reached`, once that month's cost reaches the limit. It works again on the 1st. Spend is counted from the prices you entered, so it's an estimate: your providers' own bills are the final word.

When a key passes its alert level (80% by default), Roundhouse posts one message that month to `ROUNDHOUSE_ALERT_WEBHOOK`, if you've set one.

## Settings

| Setting | What it does |
| --- | --- |
| `ROUNDHOUSE_PASSWORD` | Your dashboard password. Needed on any server. |
| `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY` | Your provider keys. Set only the ones you use. |
| `ROUNDHOUSE_ALERT_WEBHOOK` | Optional. A Slack incoming-webhook address (or anything that accepts the same message) for spend alerts. |
| `ROUNDHOUSE_TIMEOUT` | Seconds to wait for a provider to start answering before trying a backup. Default 60. |
| `ROUNDHOUSE_DATA_DIR` | Where settings, totals and logs are kept. Default `./data`. |
| `ROUNDHOUSE_TRUST_PROXY` | Set to `1` behind a proxy such as Render's. |
| `PORT`, `HOST` | Where to listen. Default `127.0.0.1:8080`; use `HOST=0.0.0.0` on a server. |

**Other providers.** Many hosts (Groq, Together, Mistral, OpenRouter, a model you run yourself with Ollama or vLLM) speak OpenAI's format. On the **Models** tab, click **Add a provider**, choose the OpenAI format, give its address and the name of the setting that holds its key, then set that setting and restart.

**Request logs.** The **Logs** tab lists recent requests: time, key, feature, model, result, time taken and cost. Logs never include prompts or answers. You can switch them off; the monthly totals are kept either way.

## Limits

- **Chat only.** Embeddings, images, audio and the newer "responses" style of API aren't handled.
- **No tool calling or structured outputs** yet, as above.
- **Prices are yours to keep up to date.** Roundhouse doesn't fetch them.
- **One server.** Totals are kept in files, so run one copy of Roundhouse, not several behind a load balancer.

## Making changes

```bash
npm test     # the tests use made-up providers, so they need no keys and cost nothing
```

The server is `server.mjs`; each provider's translation is in `src/providers/`; backups and streaming are in `src/router.js`; keys, models and totals are in `src/store.js`; the dashboard is in `site/app/`. See [CONTRIBUTING.md](CONTRIBUTING.md).

## Want help?

Roundhouse is made by **Aman Dudeja**. If you'd like it set up for your product, or your AI costs looked over, get in touch at **[amandudeja.com](https://amandudeja.com)**.

## Licence

Roundhouse is released under the [MIT licence](LICENSE). You can use it, change it and build it into your own product, including a paid one. We chose MIT because a gateway is plumbing that sits inside other people's systems, and they should be free to adapt it without legal review.

The fonts are under the SIL Open Font Licence (see [site/fonts](site/fonts/README.md)). The example apps and customers are made up. The Roundhouse name and logo identify this project; see [docs/brand.md](docs/brand.md) for how to use them. Anthropic, OpenAI and Google are named only to say which services Roundhouse works with; it isn't made by or connected with any of them.

## Contributing

Bug reports, ideas and fixes are welcome. Start with [CONTRIBUTING.md](CONTRIBUTING.md).
