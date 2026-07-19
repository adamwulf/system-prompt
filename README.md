# Chat Completions Playground

A small web demo for a screen-recorded teaching video: **how the `system`, `user`, and `assistant` message roles shape a chat model's reply.**

Build a conversation out of messages — each with a role and content — then call OpenAI's Chat Completions API and see the model's answer. The teaching point: the **same** user question produces very different answers as you change the **system** prompt, and prior **assistant** turns steer the model (few-shot prompting). The OpenAI key stays server-side in a Netlify Function and is never sent to the browser.

## Features

- **Message builder** — add/remove messages, pick each one's role (`system` / `user` / `assistant`), and edit its content. Rows are colour-coded by role so the conversation's shape is obvious.
- **Live reply** — press **Send** to call the model; the assistant's reply appears on the right with a metadata line (model, finish reason, token usage).
- **Model & sampling** (collapsible) — pick the model (`gpt-4o-mini` / `gpt-3.5-turbo`), the **temperature** (0–2), and **max tokens** (16–1024). These are sent with each request; the function clamps them server-side.
- **Truncation callout** — if the reply hits the max-tokens cap (`finish_reason: "length"`), the metadata line flags it so you know to raise the limit.
- **Rate-limit banner** — a top-of-page alert appears if the server returns a 429 (per-IP rate limit).
- **Reset** — restores the default conversation and settings.

### The teaching moment

Keep the user message fixed (e.g. *"What is the capital of France?"*) and change only the system prompt:

- `You are a helpful assistant that answers concisely.` → *"The capital of France is Paris."*
- `You are a pirate. Answer in character.` → *"Arrr, the capital of France be Paris, matey!"*
- `You only respond in French.` → *"La capitale de la France est Paris."*

Then add an `assistant` turn before the user's question to show **few-shot** steering — a couple of example Q&A pairs and the model mimics their format.

## Files

| File | What it is |
|------|------------|
| `index.html` | The page (markup + CSS). |
| `app.js` | Front-end: builds the message list, posts it, renders the reply. |
| `netlify/functions/chat.mjs` | Proxies `/v1/chat/completions`. Holds the API key; validates and clamps every field. |
| `netlify.toml` | Netlify config (no build step). |

## Run locally

Needs [Node.js](https://nodejs.org) and the Netlify CLI. This is all you need to record the video — nothing is exposed on the internet.

```bash
npm install -g netlify-cli
export OPENAI_API_KEY="sk-...your key..."
netlify dev              # serves the page + function, usually on http://localhost:8888
```

`netlify dev` reads `OPENAI_API_KEY` from your shell (or a `.env` file at the repo root — git-ignored, never commit it). Open the URL and start editing messages.

## How it works

```
Browser → POST /.netlify/functions/chat { messages, model, temperature, max_tokens }
        → chat.mjs  (OPENAI_API_KEY lives here)
        → OpenAI /v1/chat/completions
        → returns only { reply, model, finish_reason, usage }
```

The function validates and bounds everything so the endpoint can only run this demo — it can't be abused as a general OpenAI proxy:

- **Roles** must be `system` / `user` / `assistant`; anything else is rejected.
- **Model** must be one of the allow-listed chat models (else it falls back to `gpt-4o-mini`).
- **Temperature** is clamped to `[0, 2]`; **max_tokens** to `[1, 1024]`.
- At most **40 messages**, each truncated to **4000 chars**. Blank messages are dropped, and the request must include at least one `user` message.
- On an OpenAI error, the function surfaces OpenAI's `error.message` but never anything about the key.

It returns only the assistant's reply text plus token usage — not a raw passthrough of OpenAI's response.

## Why a chat model (and which one)

Message **roles only exist in the Chat Completions API** (`/v1/chat/completions`) — that's the whole subject of this demo, so it uses a chat model, not a text-completion model.

- **`gpt-4o-mini`** (default) — cheap, fast, strong instruction-following. Cause → effect stays clean, which is what you want on camera.
- **`gpt-3.5-turbo`** — the classic, useful for contrast.

Both are inexpensive. `gpt-4o` is deliberately left out: it's ~17× the cost of `gpt-4o-mini` (~$2.50/$10.00 vs ~$0.15/$0.60 per 1M tokens) and doesn't teach the role-steering point any better, so it's not worth the bill risk on a public URL. Add it back to `ALLOWED_MODELS` in `chat.mjs` (and the dropdown in `index.html`) if you want it.

Avoid o-series / reasoning models here: they rename `system` to `developer` and add hidden reasoning that muddies the point of the demo.

## Deploy to Netlify

Only needed if you want a live URL for students; recording just uses `netlify dev`. No build step — `netlify.toml` handles it.

**From Git:** push the repo, then in Netlify **Add new site → Import an existing project** and pick it (empty build command, publish dir `.`).

**From the CLI:**

```bash
netlify login
netlify init
netlify env:set OPENAI_API_KEY "sk-...your key..."
netlify deploy --prod
```

**Add the key** (either path): Netlify **Site configuration → Environment variables → Add** `OPENAI_API_KEY`, scope **Functions**, then redeploy. The function reads `process.env.OPENAI_API_KEY`; it never reaches the browser.

### Before going public

The function URL is public — visitors can't see the key but can spend your credits. Set up both:

**1. OpenAI spend cap** (the real backstop — do this first).
platform.openai.com → **Settings → Organization → [Limits](https://platform.openai.com/settings/organization/limits)**. Set a low **monthly hard limit** (e.g. $5) — OpenAI stops serving requests at the cap. Put the demo's key in its own [project](https://platform.openai.com/settings/organization/projects) so the cap only affects the demo.

**2. Netlify rate limiting** (per-IP). The function already declares a `config` export (it can't go in `netlify.toml`):

```js
// ~1 req/sec per IP; 429 after that
export const config = {
  rateLimit: { windowSize: 60, windowLimit: 60, aggregateBy: ["ip"] },
};
```

`windowSize` is in seconds (max 180). Tune `windowLimit` and redeploy. See [Netlify rate limiting](https://docs.netlify.com/manage/security/secure-access-to-sites/rate-limiting/). It's only enforced on deployed Netlify, so local `netlify dev` stays unthrottled.
