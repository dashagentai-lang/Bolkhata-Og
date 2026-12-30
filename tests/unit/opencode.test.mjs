import test from "node:test";
import assert from "node:assert/strict";

import { opencode, openCodeBase } from "../../lib/providers/opencode.js";

const BASE = "http://127.0.0.1:8787/v1";

test("openCodeBase: override, settings value and local default", () => {
  assert.equal(openCodeBase("http://example.test/v1/"), "http://example.test/v1");
  assert.equal(openCodeBase(""), "http://127.0.0.1:8787/v1");
});

test("opencode.test lists models through the proxy with session header", async () => {
  const previous = globalThis.fetch;
  let seen = null;
  globalThis.fetch = async (url, init) => {
    seen = { url, init };
    return { ok: true, status: 200, json: async () => ({ data: [{ id: "deepseek-v4.1-flash" }, { id: "gemini-4-argon" }] }) };
  };
  try {
    const res = await opencode.test("oc_sk_test1234", { base: BASE });
    assert.equal(res.ok, true);
    assert.deepEqual(res.models, ["deepseek-v4.1-flash", "gemini-4-argon"]);
    assert.equal(seen.url, `${BASE}/models`);
    assert.equal(seen.init.headers.Authorization, "Bearer oc_sk_test1234");
    assert.match(seen.init.headers["x-opencode-session"], /^ses_[A-Za-z0-9_-]{8,}$/);
  } finally {
    globalThis.fetch = previous;
  }
});

test("opencode.transcribe sends WAV audio through chat completions", async () => {
  const previous = globalThis.fetch;
  let seen = null;
  globalThis.fetch = async (url, init) => {
    seen = { url, init, body: JSON.parse(init.body) };
    return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: "रमेश को 500 रुपये उधार" } }] }) };
  };
  try {
    const audio = new Blob([new Uint8Array([1, 2, 3, 4])], { type: "audio/wav" });
    const res = await opencode.transcribe(audio, { key: "oc_sk_x", model: "", prompt: "Names: Ramesh", base: BASE });
    assert.equal(res.text, "रमेश को 500 रुपये उधार");
    assert.equal(seen.url, `${BASE}/chat/completions`);
    assert.equal(seen.body.model, "gemini-4-argon");
    assert.equal(seen.body.messages[0].content[1].type, "input_audio");
    assert.equal(seen.body.messages[0].content[1].input_audio.format, "wav");
    assert.equal(seen.body.messages[0].content[1].input_audio.data, "AQIDBA==");
  } finally {
    globalThis.fetch = previous;
  }
});

test("opencode.parseIntent uses deepseek JSON mode", async () => {
  const previous = globalThis.fetch;
  let seen = null;
  globalThis.fetch = async (url, init) => {
    seen = { url, body: JSON.parse(init.body) };
    return {
      ok: true,
      status: 200,
      json: async () => ({ choices: [{ message: { content: '{"intent":"add_credit","customer_name":"Ramesh","amount":500}' } }] }),
    };
  };
  try {
    const res = await opencode.parseIntent("Ramesh ko 500 udhaar", { key: "oc_sk_x", names: ["Ramesh"], base: BASE });
    assert.deepEqual(res, { intent: "add_credit", customer_name: "Ramesh", amount: 500 });
    assert.equal(seen.url, `${BASE}/chat/completions`);
    assert.equal(seen.body.model, "deepseek-v4.1-flash");
    assert.equal(seen.body.response_format.type, "json_object");
    assert.equal(seen.body.reasoning_effort, "low");
    assert.ok(seen.body.messages[0].content.includes("Ramesh"));
  } finally {
    globalThis.fetch = previous;
  }
});
