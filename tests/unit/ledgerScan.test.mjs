import test from "node:test";
import assert from "node:assert/strict";

import { parseScanResponse, normalizeScanEntries, scanLedgerImage } from "../../lib/ledgerScan.js";

const NOW = new Date(2026, 11, 30, 12).getTime();
const IMG = "data:image/jpeg;base64,AAAA";

test("parseScanResponse accepts fenced JSON and normalises rows", () => {
  const text = '```json\n{"entries":[\n' +
    '{"name":"Ramesh","kind":"credit","amount":"250","date":"29-12-2026","items":["chini"]},\n' +
    '{"name":"Sunil","kind":"jama","amount":500,"date":"2026-12-28"},\n' +
    '{"name":"Bad","kind":"credit","amount":0},\n' +
    '{"name":"NoKind","kind":"other","amount":10}\n' +
    ']}\n```';
  const parsed = parseScanResponse(text, NOW);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.entries.length, 2);
  assert.deepEqual(parsed.entries[0], {
    name: "Ramesh",
    kind: "credit",
    amount: 250,
    at: new Date(2026, 11, 29, 12).getTime(),
    items: ["chini"],
  });
  assert.equal(parsed.entries[1].kind, "payment");
  assert.equal(parsed.entries[1].amount, 500);
  assert.deepEqual(parsed.entries[1].items, []);
});

test("dates: missing or future dates fall back to the scan day", () => {
  const rows = normalizeScanEntries(
    [
      { name: "A", kind: "credit", amount: 10, date: null },
      { name: "B", kind: "payment", amount: 20, date: "2099-01-01" },
    ],
    NOW
  );
  assert.equal(rows[0].at, NOW);
  assert.equal(rows[1].at, NOW);
});

test("bad JSON is reported as bad_response", () => {
  assert.deepEqual(parseScanResponse("not json", NOW), { ok: false, error: "bad_response" });
  assert.deepEqual(parseScanResponse("", NOW), { ok: false, error: "bad_response" });
});

test("scanLedgerImage requires a Gemini/OpenAI key", async () => {
  const result = await scanLedgerImage(IMG, { settings: { intent: "off", keys: {} } });
  assert.equal(result.ok, false);
  assert.equal(result.error, "no_vision_key");
});

test("scanLedgerImage can use OpenCode Go vision through the proxy", async () => {
  let seen = null;
  const fetchImpl = async (url, init) => {
    seen = { url, init, body: JSON.parse(init.body) };
    return {
      ok: true,
      status: 200,
      json: async () => ({
        choices: [
          {
            message: {
              content: JSON.stringify({
                entries: [{ name: "Ramesh", kind: "credit", amount: 180, date: "2026-12-20", items: ["chini"] }],
              }),
            },
          },
        ],
      }),
    };
  };
  const settings = {
    intent: "opencode",
    keys: { opencode: "oc_sk_test" },
    opencodeBase: "http://127.0.0.1:8787/v1",
    models: {},
  };
  const result = await scanLedgerImage(IMG, { settings, now: NOW, fetchImpl, names: ["Ramesh"] });
  assert.equal(result.ok, true);
  assert.equal(result.provider, "opencode");
  assert.equal(result.entries[0].amount, 180);
  assert.equal(seen.url, "http://127.0.0.1:8787/v1/chat/completions");
  assert.equal(seen.body.model, "deepseek-v4.1-flash");
  assert.equal(seen.body.messages[0].content[1].type, "image_url");
  assert.equal(seen.init.headers.Authorization, "Bearer oc_sk_test");
});

test("scanLedgerImage calls mocked Gemini and parses the reply", async () => {
  let called = null;
  const fetchImpl = async (url, init) => {
    called = { url, init };
    return {
      ok: true,
      status: 200,
      json: async () => ({
        candidates: [
          {
            content: {
              parts: [
                {
                  text: JSON.stringify({
                    entries: [{ name: "Ramesh", kind: "credit", amount: 180, date: "2026-12-20", items: ["chini"] }],
                  }),
                },
              ],
            },
          },
        ],
      }),
    };
  };
  const settings = { intent: "gemini", keys: { gemini: "test-key" }, models: {} };
  const result = await scanLedgerImage(IMG, { settings, now: NOW, fetchImpl, names: ["Ramesh"] });
  assert.equal(result.ok, true);
  assert.equal(result.provider, "gemini");
  assert.equal(result.entries[0].amount, 180);
  assert.ok(called.url.includes("generateContent"));
  assert.equal(called.init.headers["x-goog-api-key"], "test-key");
  const body = JSON.parse(called.init.body);
  assert.equal(body.contents[0].parts[1].inline_data.data, "AAAA");
  assert.ok(body.contents[0].parts[0].text.includes("Ramesh"));
});

test("scanLedgerImage falls back to the other provider when the first fails", async () => {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    if (url.includes("generativelanguage")) return { ok: false, status: 500, json: async () => ({}) };
    return {
      ok: true,
      status: 200,
      json: async () => ({
        choices: [{ message: { content: JSON.stringify({ entries: [{ name: "Sunil", kind: "payment", amount: 50 }] }) } }],
      }),
    };
  };
  const settings = { intent: "gemini", keys: { gemini: "g", openai: "o" }, models: {} };
  const result = await scanLedgerImage(IMG, { settings, now: NOW, fetchImpl });
  assert.equal(result.ok, true);
  assert.equal(result.provider, "openai");
  assert.equal(calls.length, 2);
  assert.ok(calls[1].includes("api.openai.com"));
});
