/**
 * OpenCode Console adapter (OpenCode Go plan).
 *
 * The OpenCode gateway is OpenAI-compatible but does not send CORS headers and
 * needs a stable x-opencode-session header. In the browser we therefore talk to
 * a tiny local proxy (scripts/opencode-proxy.mjs, default
 * http://127.0.0.1:8787/v1) which injects the server-side key, the session
 * header and CORS. A different proxy URL can be set in Settings.
 *
 * - Speech-to-text: chat completions with a WAV audio part (gemini-4-argon).
 * - Understanding: JSON-mode chat completions (deepseek-v4.1-flash).
 * - Text-to-speech is not offered by OpenCode Go; the app keeps using the
 *   browser's speechSynthesis for spoken replies.
 */

import { ProviderError, requestJson, parseJsonText, blobToBase64 } from "./http.js";
import { TRANSCRIBE_INSTRUCTION, intentInstruction } from "./prompts.js";

export const OPENCODE_DEFAULT_BASE = "http://127.0.0.1:8787/v1";
export const OPENCODE_DIRECT_BASE = "https://opencode.ai/inference/go/openai/v1";
const SESSION_KEY = "bol-khata:opencode-session";

function rawBase(override) {
  if (typeof override === "string" && override.trim()) return override.trim();
  try {
    const parsed = JSON.parse(globalThis.localStorage?.getItem("bol-khata:settings") || "{}");
    if (typeof parsed.opencodeBase === "string" && parsed.opencodeBase.trim()) return parsed.opencodeBase.trim();
    if (globalThis.localStorage && !parsed.opencodeBase) return OPENCODE_DEFAULT_BASE;
  } catch {
    /* no localStorage */
  }
  return OPENCODE_DEFAULT_BASE;
}

export function openCodeBase(override) {
  return rawBase(override).replace(/\/+$/, "");
}

function sessionId() {
  try {
    let id = globalThis.localStorage?.getItem(SESSION_KEY);
    if (!id || !/^ses_[A-Za-z0-9_-]{8,}$/.test(id)) {
      id = "ses_bolkhataog0000000000000000000000";
      globalThis.localStorage?.setItem(SESSION_KEY, id);
    }
    return id;
  } catch {
    return "ses_bolkhataog0000000000000000000000";
  }
}

function headers(key, base) {
  const h = {
    "Content-Type": "application/json",
    "x-opencode-session": sessionId(),
  };
  // The local proxy injects the real key from keys.env; sending the app key
  // too lets a direct/custom proxy authenticate normally.
  if (key) h.Authorization = `Bearer ${key}`;
  return h;
}

/** @type {import("./index.js").Provider} */
export const opencode = {
  id: "opencode",
  label: "OpenCode Go",
  sttLabel: "OpenCode (Gemini 4 Argon audio)",
  intentLabel: "OpenCode (DeepSeek V4.1 Flash)",
  capabilities: ["stt", "intent"],
  needsKey: true,
  keyUrl: "https://opencode.ai/console",
  keyPrefix: "oc_sk_",
  note: "Uses your OpenCode Go plan through a local proxy (no CORS on OpenCode's API). Audio goes to OpenCode.",
  models: { stt: "gemini-4-argon", intent: "deepseek-v4.1-flash" },
  audioFormat: "wav",

  async test(key, { base, signal } = {}) {
    const b = openCodeBase(base);
    if (!b) throw new ProviderError("no_key");
    const body = await requestJson(`${b}/models`, {
      headers: { ...(key ? { Authorization: `Bearer ${key}` } : {}), "x-opencode-session": sessionId() },
      timeoutMs: 12000,
      signal,
    });
    const ids = Array.isArray(body?.data) ? body.data.map((m) => String(m.id)) : [];
    return { ok: true, models: ids };
  },

  async transcribe(audio, { key, model, prompt, signal, base } = {}) {
    const b = openCodeBase(base);
    const data = await blobToBase64(audio);
    const body = await requestJson(`${b}/chat/completions`, {
      method: "POST",
      headers: headers(key, b),
      body: JSON.stringify({
        model: model || this.models.stt,
        temperature: 0,
        max_tokens: 400,
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: `${TRANSCRIBE_INSTRUCTION}\n${prompt || ""}` },
              { type: "input_audio", input_audio: { data, format: "wav" } },
            ],
          },
        ],
      }),
      timeoutMs: 35000,
      signal,
    });
    const content = body?.choices?.[0]?.message?.content;
    if (typeof content !== "string") throw new ProviderError("bad_response", "No transcript");
    return { text: content.replace(/^["“]|["”]$/g, "").trim() };
  },

  async parseIntent(transcript, { key, model, names = [], signal, timeoutMs = 15000, base } = {}) {
    const b = openCodeBase(base);
    const body = await requestJson(`${b}/chat/completions`, {
      method: "POST",
      headers: headers(key, b),
      body: JSON.stringify({
        model: model || this.models.intent,
        temperature: 0,
        reasoning_effort: "low",
        max_tokens: 1200,
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: intentInstruction(names) },
          { role: "user", content: String(transcript).slice(0, 500) },
        ],
      }),
      timeoutMs,
      signal,
    });
    const content = body?.choices?.[0]?.message?.content;
    if (typeof content !== "string") throw new ProviderError("bad_response", "No message content");
    return parseJsonText(content);
  },
};
