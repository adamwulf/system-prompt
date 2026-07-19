// Chat-completions playground.
//
// Flow:
//   1. The user builds a conversation as a list of messages, each with a role
//      (system / user / assistant) and some content. The message list is the
//      whole input — it's exactly what the Chat Completions API reads.
//   2. Pressing Send posts { messages, model, temperature, max_tokens } to the
//      Netlify function, which holds the OpenAI key server-side and forwards a
//      validated, clamped request to /v1/chat/completions.
//   3. The function returns just the assistant's reply text (plus token usage),
//      which we render on the right. Sampling controls (temperature, max tokens)
//      and the model picker are sent with each request.
//
// The key never reaches the browser; the function is the only place it lives.

const EDITABLE_ROLES = ["system", "user", "assistant"];
const MAX_CONTENT_CHARS = 4000; // must match the cap in netlify/functions/chat.mjs
const MAX_MESSAGES = 40; // must match the cap in the function

// The conversation the demo opens with — a system prompt plus one user turn,
// which is the minimal shape that produces an assistant reply.
const DEFAULT_MESSAGES = [
  { role: "system", content: "You are a helpful assistant that answers concisely." },
  { role: "user", content: "What is the capital of France?" },
];
const DEFAULTS = { temp: 1.0, maxTokens: 512, model: "gpt-4o-mini" };

// The reply panel's empty state. Kept as one constant so every place that
// resets the panel (initial load, reset, a failed send) shows identical text.
const REPLY_EMPTY_HTML = "Press <strong>Send</strong> to get the model's reply.";

const els = {
  messages: document.getElementById("messages"),
  addMsgBtn: document.getElementById("addMsgBtn"),
  sendBtn: document.getElementById("sendBtn"),
  resetBtn: document.getElementById("resetBtn"),
  status: document.getElementById("status"),
  rateLimitBanner: document.getElementById("rateLimitBanner"),
  model: document.getElementById("model"),
  temp: document.getElementById("temp"),
  maxTokens: document.getElementById("maxTokens"),
  tempValue: document.getElementById("tempValue"),
  maxTokensValue: document.getElementById("maxTokensValue"),
  metasHint: document.getElementById("metasHint"),
  reply: document.getElementById("reply"),
  replyMeta: document.getElementById("replyMeta"),
};

// State
// `messages` is the single source of truth for the conversation. Each entry is
// { role, content }; the DOM is rendered from it, and edits write straight back
// into it, so the array always matches what Send will post.
let messages = DEFAULT_MESSAGES.map((m) => ({ ...m }));
let busy = false;
// A monotonically increasing request id guards against an earlier, slower Send
// overwriting the reply from a newer one.
let sendReqId = 0;

// ---- sampling controls (sent with each request) ----

els.temp.addEventListener("input", () => {
  els.tempValue.textContent = Number(els.temp.value).toFixed(2);
  updateMetasHint();
});
els.maxTokens.addEventListener("input", () => {
  els.maxTokensValue.textContent = els.maxTokens.value;
  updateMetasHint();
});
els.model.addEventListener("change", updateMetasHint);

// Compact summary of the current model + sampling settings, shown next to the
// section title when the controls are collapsed.
function updateMetasHint() {
  els.metasHint.textContent =
    `${els.model.value} · temp ${Number(els.temp.value).toFixed(2)} · max ${els.maxTokens.value}`;
}

els.addMsgBtn.addEventListener("click", () => addMessage());
els.sendBtn.addEventListener("click", () => send());
els.resetBtn.addEventListener("click", () => reset());

// ---- initial render ----
renderMessages();
updateMetasHint();

// ---- message list ----

// Append a new empty message and re-render. New rows alternate to whatever isn't
// the last role so the common "user → assistant → user" rhythm needs less
// clicking; falls back to "user" for the first added row.
function addMessage() {
  if (messages.length >= MAX_MESSAGES) {
    setStatus(`That's the maximum of ${MAX_MESSAGES} messages.`, true);
    return;
  }
  const last = messages[messages.length - 1]?.role;
  const role = last === "user" ? "assistant" : "user";
  messages.push({ role, content: "" });
  renderMessages();
  // Focus the textarea of the row we just added so the user can type right away.
  const areas = els.messages.querySelectorAll("textarea");
  areas[areas.length - 1]?.focus();
}

// Remove the message at `index` and re-render. Guarded so the list can't go
// empty — there's always at least one message to edit.
function removeMessage(index) {
  if (messages.length <= 1) {
    setStatus("Keep at least one message.", true);
    return;
  }
  messages.splice(index, 1);
  renderMessages();
}

// Build the message rows from the `messages` array. Each row has a role picker,
// a per-message character counter, a remove button, and a content textarea.
// Edits write straight back into the array so it always reflects the UI.
function renderMessages() {
  els.messages.innerHTML = "";
  messages.forEach((m, i) => {
    const row = document.createElement("div");
    row.className = `msg ${m.role}`;

    // Role picker
    const head = document.createElement("div");
    head.className = "msg-head";
    const select = document.createElement("select");
    select.className = "role-select";
    select.setAttribute("aria-label", `Role for message ${i + 1}`);
    for (const role of EDITABLE_ROLES) {
      const opt = document.createElement("option");
      opt.value = role;
      opt.textContent = role;
      if (role === m.role) opt.selected = true;
      select.appendChild(opt);
    }
    select.addEventListener("change", () => {
      messages[i].role = select.value;
      row.className = `msg ${select.value}`; // recolour the row to the new role
    });

    const counter = document.createElement("span");
    counter.className = "msg-counter";

    const remove = document.createElement("button");
    remove.className = "msg-remove";
    remove.textContent = "✕";
    remove.title = "Remove this message";
    remove.setAttribute("aria-label", `Remove message ${i + 1}`);
    remove.addEventListener("click", () => removeMessage(i));

    head.appendChild(select);
    head.appendChild(counter);
    head.appendChild(remove);

    // Content
    const area = document.createElement("textarea");
    area.value = m.content;
    area.maxLength = MAX_CONTENT_CHARS;
    area.spellcheck = false;
    area.placeholder = placeholderFor(m.role);
    area.setAttribute("aria-label", `Content for message ${i + 1}`);
    const updateCounter = () => {
      const n = area.value.length;
      counter.textContent = `${n} / ${MAX_CONTENT_CHARS}`;
      counter.className = "msg-counter" + (n >= MAX_CONTENT_CHARS ? " limit" : "");
    };
    area.addEventListener("input", () => {
      messages[i].content = area.value;
      updateCounter();
    });
    updateCounter();

    row.appendChild(head);
    row.appendChild(area);
    els.messages.appendChild(row);
  });
}

// A hint of what each role is for, shown as the textarea placeholder.
function placeholderFor(role) {
  if (role === "system") return "Set the assistant's behavior, tone, and rules…";
  if (role === "assistant") return "A prior assistant turn (for multi-turn context)…";
  return "What the user says to the assistant…";
}

// ---- send ----

async function send() {
  if (busy) return;

  // Sync the current textarea values into `messages` (they already are, via the
  // input handlers, but this is a cheap guard) and drop blank rows for the request.
  const outgoing = messages
    .map((m) => ({ role: m.role, content: m.content.trim() }))
    .filter((m) => m.content.length > 0);

  if (outgoing.length === 0) {
    setStatus("Add some message content before sending.", true);
    return;
  }
  if (!outgoing.some((m) => m.role === "user")) {
    setStatus("Add at least one user message for the model to reply to.", true);
    return;
  }

  const reqId = ++sendReqId;
  setBusy(true);
  setStatus("Asking the model…");
  els.reply.className = "reply empty";
  els.reply.textContent = "Thinking…";
  els.replyMeta.hidden = true;

  try {
    const resp = await fetch("/.netlify/functions/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        messages: outgoing,
        model: els.model.value,
        temperature: Number(els.temp.value),
        max_tokens: Number(els.maxTokens.value),
      }),
    });

    // Netlify's per-IP rate limiter returns a 429 with its own (non-JSON) body,
    // so handle it before trying to parse — otherwise resp.json() throws and the
    // user sees a cryptic parse error instead of a helpful message.
    if (resp.status === 429) {
      if (reqId === sendReqId) setRateLimited(true);
      throw new Error("Server is busy (rate limited). Try again in a moment.");
    }

    const data = await resp.json();
    if (reqId !== sendReqId) return; // a newer send superseded this one
    setRateLimited(false); // a response got through — clear any prior 429 banner
    if (!resp.ok) throw new Error(data.error || `Request failed (${resp.status})`);

    renderReply(data);
    setStatus("");
  } catch (err) {
    if (reqId !== sendReqId) return;
    els.reply.className = "reply empty";
    els.reply.innerHTML = REPLY_EMPTY_HTML;
    setStatus(err.message, true);
  } finally {
    if (reqId === sendReqId) setBusy(false);
  }
}

// Render the assistant's reply plus a small metadata line (model, finish reason,
// token usage) below it.
function renderReply(data) {
  const text = data.reply ?? "";
  els.reply.className = "reply" + (text ? "" : " empty");
  els.reply.textContent = text || "(the model returned an empty reply)";

  const parts = [];
  if (data.model) parts.push(`<code>${escapeHtml(data.model)}</code>`);
  if (data.finish_reason) parts.push(`finish: <code>${escapeHtml(data.finish_reason)}</code>`);
  const u = data.usage;
  if (u) {
    parts.push(
      `tokens: <code>${u.prompt_tokens ?? "?"}</code> in · ` +
      `<code>${u.completion_tokens ?? "?"}</code> out · ` +
      `<code>${u.total_tokens ?? "?"}</code> total`
    );
    // "finish: length" means the reply was cut off by max_tokens — call it out.
    if (data.finish_reason === "length") {
      parts.push(`<span class="truncated">(truncated — raise max tokens)</span>`);
    }
  }
  els.replyMeta.innerHTML = parts.join("");
  els.replyMeta.hidden = parts.length === 0;
}

// ---- reset ----

function reset() {
  if (busy) return;
  messages = DEFAULT_MESSAGES.map((m) => ({ ...m }));
  els.model.value = DEFAULTS.model;
  els.temp.value = DEFAULTS.temp;
  els.maxTokens.value = DEFAULTS.maxTokens;
  els.tempValue.textContent = DEFAULTS.temp.toFixed(2);
  els.maxTokensValue.textContent = String(DEFAULTS.maxTokens);
  updateMetasHint();
  renderMessages();
  els.reply.className = "reply empty";
  els.reply.innerHTML = REPLY_EMPTY_HTML;
  els.replyMeta.hidden = true;
  setStatus("");
}

// ---- helpers ----

function setBusy(b) {
  busy = b;
  els.sendBtn.disabled = b;
  els.resetBtn.disabled = b;
  els.addMsgBtn.disabled = b;
  els.sendBtn.textContent = b ? "Sending…" : "Send →";
}

function setStatus(msg, isError = false) {
  els.status.textContent = msg;
  els.status.className = "status" + (isError ? " error" : "");
}

// Show/hide the top-of-page "slow down" banner. Shown when the server returns a
// 429 (rate limited); cleared once a later request gets a response through.
function setRateLimited(on) {
  els.rateLimitBanner.hidden = !on;
}

function escapeHtml(s) {
  return String(s)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}
