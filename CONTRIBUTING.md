# Contributing to Roundhouse

Thanks for helping. Roundhouse sits in front of every AI call an app makes. Changes that keep it fast, keep requests private, and never charge or count a request twice are the easiest to accept.

## Before you start

- **Bugs:** open an issue with the "Something's broken" form. Say what you did, what you expected and what you saw.
- **Ideas:** open an issue with the "Idea" form before writing code, so we can agree on the shape first.
- **Small fixes** (typos, docs, a clear bug) can go straight to a pull request.

## Working on the code

You need [Node.js](https://nodejs.org) 22 or newer. There's nothing to install: Roundhouse uses only what comes with Node.

```bash
npm run dev     # the dashboard at http://localhost:8080
npm test        # run the tests (they use pretend providers)
```

How it fits together:

| Path | What it does |
| --- | --- |
| `server.mjs` | The HTTP routes: the dashboard and the /v1 API your apps call. |
| `src/router.js` | Picks a provider for each request and falls back to the next when one fails. |
| `src/providers/` | One file per kind of provider: Anthropic, OpenAI-compatible and Google. Each turns the one request format into the provider's own and back. |
| `src/store.js` | Keys, models, spend and request logs, kept as JSON files. |
| `src/auth.js` | The dashboard password and sign-in sessions. |
| `site/app/` | The dashboard: spend, keys, models and logs. |
| `test/` | Tests using Node's built-in test runner and pretend providers. |

## Guidelines

- **One format in, one format out.** Apps send the OpenAI chat format and always get it back, whichever provider answered.
- **Prompts stay private.** Logs keep timings, tokens and cost, never what was asked or answered.
- **Count once.** A request that falls back is billed and logged as the attempt that answered.
- **No dependencies.** The server uses only Node; the dashboard uses only the browser.
- **Plain language.** Messages and docs are read by people who aren't developers. Say what to do, not what went wrong inside.
- Add or update tests with your change, and run `npm test` before opening a pull request.

## Pull requests

Keep each one to a single change, describe what someone would see before and after, and add a screenshot for anything visual.

By contributing, you agree that your contribution is licensed under the [MIT licence](LICENSE).

## Be kind

Assume good intent, keep feedback about the work, and help newcomers. Harassment of any kind isn't welcome here.
