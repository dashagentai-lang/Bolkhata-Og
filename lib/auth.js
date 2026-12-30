/**
 * Local login for Bol Khata.
 *
 * The app has no server, so the account lives only on this device in
 * localStorage. Passwords are never stored: a random salt and a PBKDF2-SHA-256
 * hash (Web Crypto) are kept instead. The ledger itself stays in IndexedDB and
 * is not encrypted by this login — the login is a lock for the app screen and
 * settings, not disk encryption.
 */

const ACCOUNT_KEY = "bol-khata:account";
const ITERATIONS = 120000;
export const MIN_PASSWORD = 6;

function storage() {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

function b64(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return globalThis.btoa(binary);
}

function unb64(text) {
  const binary = globalThis.atob(String(text || ""));
  return Uint8Array.from(binary, (ch) => ch.charCodeAt(0));
}

async function derive(password, salt, iterations = ITERATIONS) {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new Error("secure_context_required");
  const key = await subtle.importKey(
    "raw",
    new TextEncoder().encode(String(password ?? "")),
    "PBKDF2",
    false,
    ["deriveBits"]
  );
  const bits = await subtle.deriveBits(
    { name: "PBKDF2", salt, iterations, hash: "SHA-256" },
    key,
    256
  );
  return new Uint8Array(bits);
}

function sameBytes(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a[i] ^ b[i];
  return diff === 0;
}

/** @returns {null | {version:number, username:string, salt:string, hash:string, iterations:number, voiceGuard:boolean, createdAt:number}} */
function readAccount() {
  try {
    const raw = storage()?.getItem(ACCOUNT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (
      !parsed ||
      typeof parsed !== "object" ||
      typeof parsed.username !== "string" ||
      typeof parsed.salt !== "string" ||
      typeof parsed.hash !== "string" ||
      !Number.isFinite(parsed.iterations)
    ) {
      return null;
    }
    return {
      version: 1,
      username: parsed.username,
      salt: parsed.salt,
      hash: parsed.hash,
      iterations: Number(parsed.iterations) || ITERATIONS,
      voiceGuard: parsed.voiceGuard !== false,
      createdAt: Number(parsed.createdAt) || Date.now(),
    };
  } catch {
    return null;
  }
}

function writeAccount(account) {
  try {
    storage()?.setItem(ACCOUNT_KEY, JSON.stringify(account));
    return true;
  } catch {
    return false;
  }
}

function publicAccount(account) {
  return account ? { username: account.username, voiceGuard: account.voiceGuard, createdAt: account.createdAt } : null;
}

export function hasAccount() {
  return Boolean(readAccount());
}

/** Safe-to-display account info, or null. Never includes salt/hash. */
export function getAccount() {
  return publicAccount(readAccount());
}

export async function createAccount(username, password) {
  const name = String(username ?? "").trim();
  const secret = String(password ?? "");
  if (name.length < 2) return { ok: false, error: "username_required" };
  if (secret.length < MIN_PASSWORD) return { ok: false, error: "password_short" };
  if (readAccount()) return { ok: false, error: "account_exists" };
  try {
    const salt = new Uint8Array(16);
    globalThis.crypto.getRandomValues(salt);
    const hashBytes = await derive(secret, salt, ITERATIONS);
    const account = {
      version: 1,
      username: name,
      salt: b64(salt),
      hash: b64(hashBytes),
      iterations: ITERATIONS,
      voiceGuard: true,
      createdAt: Date.now(),
    };
    if (!writeAccount(account)) return { ok: false, error: "storage" };
    return { ok: true, account: publicAccount(account) };
  } catch (err) {
    return { ok: false, error: err?.message === "secure_context_required" ? "secure_context_required" : "storage" };
  }
}

export async function verifyPassword(password) {
  const account = readAccount();
  if (!account) return false;
  try {
    const derived = await derive(password, unb64(account.salt), account.iterations);
    return sameBytes(derived, unb64(account.hash));
  } catch {
    return false;
  }
}

export async function verifyLogin(username, password) {
  const account = readAccount();
  if (!account) return false;
  if (String(username ?? "").trim().toLowerCase() !== account.username.toLowerCase()) return false;
  return verifyPassword(password);
}

export async function changePassword(currentPassword, newPassword) {
  const account = readAccount();
  if (!account) return { ok: false, error: "no_account" };
  if (String(newPassword ?? "").length < MIN_PASSWORD) return { ok: false, error: "password_short" };
  if (!(await verifyPassword(currentPassword))) return { ok: false, error: "wrong_password" };
  try {
    const salt = new Uint8Array(16);
    globalThis.crypto.getRandomValues(salt);
    const hashBytes = await derive(newPassword, salt, ITERATIONS);
    const next = { ...account, salt: b64(salt), hash: b64(hashBytes), iterations: ITERATIONS };
    if (!writeAccount(next)) return { ok: false, error: "storage" };
    return { ok: true, account: publicAccount(next) };
  } catch {
    return { ok: false, error: "storage" };
  }
}

export function setVoiceGuard(enabled) {
  const account = readAccount();
  if (!account) return false;
  account.voiceGuard = Boolean(enabled);
  return writeAccount(account);
}

export function voiceGuardEnabled() {
  const account = readAccount();
  return Boolean(account && account.voiceGuard);
}

export async function removeAccount(password) {
  if (!readAccount()) return { ok: false, error: "no_account" };
  if (!(await verifyPassword(password))) return { ok: false, error: "wrong_password" };
  try {
    storage()?.removeItem(ACCOUNT_KEY);
    return { ok: true };
  } catch {
    return { ok: false, error: "storage" };
  }
}
