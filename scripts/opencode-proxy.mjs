#!/usr/bin/env node
/**
 * Tiny local proxy for the OpenCode Console / OpenCode Go inference API.
 *
 * Why: OpenCode's API works server-side but sends no CORS headers, and needs
 * `x-opencode-session`. Browsers therefore cannot call it directly. This
 * proxy listens on 127.0.0.1:8787, adds CORS, injects your OpenCode API key
 * from OPENCODE_API_KEY (or ~/.config/bolkhata-og/keys.env) and forwards:
 *
 *   GET  /v1/models
 *   POST /v1/chat/completions        (text, vision, audio input)
 *
 *   npm run opencode-proxy
 *
 * It has no dependencies (Node 18+). Nothing leaves the machine except the
 * requests you make to OpenCode.
 */

import http from "node:http";
import { readFileSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const PORT = Number(process.env.OPENCODE_PROXY_PORT || process.env.PORT || 8787);
const HOST = process.env.OPENCODE_PROXY_HOST || "127.0.0.1";
const UPSTREAM = (process.env.OPENCODE_UPSTREAM || "https://opencode.ai/inference/go/openai/v1").replace(/\/+$/, "");
const SESSION = process.env.OPENCODE_SESSION || "ses_bolkhataog0000000000000000000000";
const MAX_BODY = 30 * 1024 * 1024; // 30 MB (audio / photos)

function loadKey() {
  if (process.env.OPENCODE_API_KEY) return process.env.OPENCODE_API_KEY.trim();
  const p = join(homedir(), ".config", "bolkhata-og", "keys.env");
  try {
    if (existsSync(p)) {
      for (const line of readFileSync(p, "utf8").split(/\r?\n/)) {
        const match = /^\s*OPENCODE_API_KEY\s*=\s*(.+?)\s*$/.exec(line);
        if (match) return match[1].replace(/^["']|["']$/g, "");
      }
    }
  } catch {
    /* ignore */
  }
  return "";
}

const KEY = loadKey();
if (!KEY) {
  console.error("OpenCode key missing: set OPENCODE_API_KEY or create ~/.config/bolkhata-og/keys.env");
  process.exit(1);
}

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
  "Access-Control-Allow-Headers": "Authorization,Content-Type,x-opencode-session",
  "Access-Control-Max-Age": "600",
};

function send(res, status, body, contentType = "application/json; charset=utf-8") {
  const data = typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body);
  res.writeHead(status, {
    ...CORS,
    "Content-Type": contentType,
    "Content-Length": Buffer.byteLength(data),
    "Cache-Control": "no-store",
  });
  res.end(data);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(new Error("body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

async function forward(res, path, { method = "GET", body } = {}) {
  const headers = {
    Authorization: `Bearer ${KEY}`,
    "x-opencode-session": SESSION,
    "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/140 Safari/537.36",
    Accept: "application/json",
  };
  if (body) headers["Content-Type"] = "application/json";
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 120000);
  let upstream;
  try {
    upstream = await fetch(`${UPSTREAM}${path}`, { method, headers, body, signal: controller.signal });
  } catch (err) {
    clearTimeout(timer);
    const timedOut = err?.name === "AbortError";
    send(res, timedOut ? 504 : 502, { error: { message: timedOut ? "OpenCode timed out" : `OpenCode unreachable: ${err?.message || err}`, code: timedOut ? "timeout" : "network" } });
    return;
  }
  clearTimeout(timer);
  const text = await upstream.text();
  const contentType = upstream.headers.get("content-type") || "application/json; charset=utf-8";
  res.writeHead(upstream.status, {
    ...CORS,
    "Content-Type": contentType,
    "Content-Length": Buffer.byteLength(text),
    "Cache-Control": "no-store",
  });
  res.end(text);
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || "/", `http://${HOST}:${PORT}`);
    if (req.method === "OPTIONS") {
      res.writeHead(204, CORS);
      res.end();
      return;
    }
    if (url.pathname === "/health" || url.pathname === "/") {
      send(res, 200, { ok: true, upstream: UPSTREAM, hasKey: Boolean(KEY), session: SESSION });
      return;
    }
    if (req.method === "GET" && url.pathname === "/v1/models") {
      await forward(res, "/models");
      return;
    }
    if (req.method === "POST" && url.pathname === "/v1/chat/completions") {
      const raw = await readBody(req);
      let body;
      try {
        body = JSON.parse(raw.toString("utf8") || "{}");
      } catch {
        send(res, 400, { error: { message: "Invalid JSON body", code: "bad_request" } });
        return;
      }
      // Force a non-stream reply: the app uses complete JSON responses; a
      // caller asking for stream:true still gets one valid JSON object.
      if (body.stream) delete body.stream;
      await forward(res, "/chat/completions", { method: "POST", body: JSON.stringify(body) });
      return;
    }
    send(res, 404, { error: { message: "Not found", code: "not_found" } });
  } catch (err) {
    send(res, 500, { error: { message: String(err?.message || err), code: "server" } });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`OpenCode proxy on http://${HOST}:${PORT}/v1 -> ${UPSTREAM}`);
});
