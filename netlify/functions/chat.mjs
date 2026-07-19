// Netlify Function: chat
//
// Server-side proxy for the chat-completions demo. The OpenAI API key lives ONLY
// here as an environment variable and is never sent to the browser. The browser
// calls /.netlify/functions/chat with { messages, model?, temperature?,
// max_tokens? }; the function validates and clamps everything, then forwards a
// hard-shaped request to OpenAI's /v1/chat/completions endpoint. It returns only
// the assistant's reply text (plus token usage), never a raw passthrough — so
// this endpoint can only run the demo, it can't be abused as a general proxy.
//
// This is a CHAT demo: the caller builds a conversation out of system /
// assistant / user messages and asks the model to produce the next assistant
// turn. That's what the /v1/chat/completions endpoint is for — the model reads
// the whole message list (roles included) and replies as the assistant.
//
// Netlify per-IP rate limiting is enabled below (see the `config` export): ~1
// req/sec. For a public deploy, also set an OpenAI project spend cap as the real
// cost backstop. Neither affects the local `netlify dev` workflow — the rate
// limit is only enforced on deployed Netlify.

const OPENAI_URL = "https://api.openai.com/v1/chat/completions";

// The models the demo is allowed to call. Anything else the caller sends is
// rejected, so this endpoint can never be pointed at an arbitrary model.
// Kept to cheap chat models so a public deploy can't run up a big bill: gpt-4o
// is deliberately NOT here (~17x the cost of gpt-4o-mini, and it doesn't teach
// the role-steering point any better).
const ALLOWED_MODELS = ["gpt-4o-mini", "gpt-3.5-turbo"];
const DEFAULT_MODEL = "gpt-4o-mini";

// Only these three roles are valid in the message list.
const ALLOWED_ROLES = new Set(["system", "user", "assistant"]);

// Bounds to keep cost/abuse in check. The caller can pick a temperature and a
// max_tokens, but both are clamped to these ranges server-side.
const MAX_MESSAGES = 40; // most messages allowed in one conversation
const MAX_CONTENT_CHARS = 4000; // per-message content cap
const MAX_OUTPUT_TOKENS = 1024; // hard ceiling on the reply length
const DEFAULT_MAX_TOKENS = 512;

// Netlify per-IP rate limiting (declared here, not in netlify.toml). ~1 req/sec:
// 60 requests per 60-second sliding window per IP; the next request gets a 429.
// windowSize is in seconds (max 180). Enforced on deployed Netlify only.
export const config = {
  rateLimit: { windowSize: 60, windowLimit: 60, aggregateBy: ["ip"] },
};

export default async (req) => {
  if (req.method !== "POST") {
    return json({ error: "Method not allowed. Use POST." }, 405);
  }

  if (!process.env.OPENAI_API_KEY) {
    return json(
      { error: "Server is missing OPENAI_API_KEY. See README for setup." },
      500
    );
  }

  let payload;
  try {
    payload = await req.json();
  } catch {
    return json({ error: "Request body must be valid JSON." }, 400);
  }

  // ---- validate + sanitize the message list ----
  if (!Array.isArray(payload?.messages)) {
    return json({ error: "`messages` must be an array." }, 400);
  }
  if (payload.messages.length === 0) {
    return json({ error: "Add at least one message before sending." }, 400);
  }
  if (payload.messages.length > MAX_MESSAGES) {
    return json({ error: `Too many messages (max ${MAX_MESSAGES}).` }, 400);
  }

  const messages = [];
  for (const m of payload.messages) {
    const role = m?.role;
    if (!ALLOWED_ROLES.has(role)) {
      return json(
        { error: `Invalid message role "${role}". Use system, user, or assistant.` },
        400
      );
    }
    // Trim to the per-message cap. Drop empty messages silently so a stray blank
    // row in the UI doesn't error the whole request.
    const content = String(m?.content ?? "").slice(0, MAX_CONTENT_CHARS);
    if (!content.trim()) continue;
    messages.push({ role, content });
  }

  if (messages.length === 0) {
    return json({ error: "All messages were empty. Add some content first." }, 400);
  }
  // A chat request needs at least one user turn to respond to.
  if (!messages.some((m) => m.role === "user")) {
    return json({ error: "Add at least one user message for the model to reply to." }, 400);
  }

  // ---- validate + clamp the sampling controls ----
  const model = ALLOWED_MODELS.includes(payload?.model) ? payload.model : DEFAULT_MODEL;

  // Temperature: default 1.0, clamp to [0, 2] (OpenAI's valid range).
  let temperature = Number(payload?.temperature);
  if (!Number.isFinite(temperature)) temperature = 1.0;
  temperature = Math.min(2, Math.max(0, temperature));

  // max_tokens: default 512, clamp to [1, MAX_OUTPUT_TOKENS].
  let maxTokens = Math.floor(Number(payload?.max_tokens));
  if (!Number.isFinite(maxTokens) || maxTokens < 1) maxTokens = DEFAULT_MAX_TOKENS;
  maxTokens = Math.min(MAX_OUTPUT_TOKENS, Math.max(1, maxTokens));

  const body = {
    model,
    messages,
    temperature,
    max_tokens: maxTokens,
  };

  let openaiResp;
  try {
    openaiResp = await fetch(OPENAI_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${process.env.OPENAI_API_KEY}`,
      },
      body: JSON.stringify(body),
    });
  } catch (err) {
    return json({ error: "Could not reach OpenAI: " + err.message }, 502);
  }

  if (!openaiResp.ok) {
    // Surface OpenAI's error message but never anything about the key.
    let detail = "";
    try {
      const errBody = await openaiResp.json();
      detail = errBody?.error?.message || "";
    } catch {
      /* ignore parse failure */
    }
    return json(
      { error: `OpenAI request failed (${openaiResp.status}). ${detail}`.trim() },
      openaiResp.status
    );
  }

  const data = await openaiResp.json();
  const choice = data?.choices?.[0];
  const reply = choice?.message?.content;

  if (typeof reply !== "string") {
    return json({ error: "OpenAI response did not include a reply." }, 502);
  }

  // Return only what the UI needs: the assistant's text, the model used, why it
  // stopped, and token usage. Not a raw passthrough of OpenAI's response.
  return json({
    reply,
    model: data?.model || model,
    finish_reason: choice?.finish_reason || null,
    usage: data?.usage || null,
  });
};

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}
