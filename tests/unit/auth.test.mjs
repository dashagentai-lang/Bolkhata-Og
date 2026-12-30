import test from "node:test";
import assert from "node:assert/strict";

import {
  hasAccount,
  createAccount,
  verifyPassword,
  verifyLogin,
  changePassword,
  removeAccount,
  setVoiceGuard,
  voiceGuardEnabled,
  getAccount,
} from "../../lib/auth.js";

function memoryStorage() {
  const map = new Map();
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: (key) => map.delete(key),
    _map: map,
  };
}

test("local login: hashes the password, verifies, changes, locks and removes", async () => {
  const previous = globalThis.localStorage;
  const storage = memoryStorage();
  globalThis.localStorage = storage;
  try {
    assert.equal(hasAccount(), false);
    assert.equal((await createAccount("a", "123456")).ok, false, "username too short");
    assert.equal((await createAccount("Debasish", "123")).ok, false, "password too short");

    const created = await createAccount("Debasish", "secret123");
    assert.equal(created.ok, true);
    assert.equal(created.account.username, "Debasish");
    assert.equal(created.account.voiceGuard, true);
    assert.equal(hasAccount(), true);
    assert.equal(getAccount().username, "Debasish");
    assert.equal(getAccount().hash, undefined, "public account never exposes hash");

    const raw = storage.getItem("bol-khata:account");
    assert.ok(raw.includes("hash"));
    assert.ok(!raw.includes("secret123"), "password is not stored in clear text");

    assert.equal(await verifyPassword("secret123"), true);
    assert.equal(await verifyPassword("wrong"), false);
    assert.equal(await verifyLogin("debasish", "secret123"), true);
    assert.equal(await verifyLogin("Debasish", "wrong"), false);
    assert.equal(await verifyLogin("other", "secret123"), false);

    assert.equal((await createAccount("second", "secret123")).ok, false, "only one local account");

    assert.equal((await changePassword("wrong", "newsecret")).ok, false);
    assert.equal((await changePassword("secret123", "123")).error, "password_short");
    assert.equal((await changePassword("secret123", "newsecret")).ok, true);
    assert.equal(await verifyPassword("secret123"), false);
    assert.equal(await verifyPassword("newsecret"), true);

    assert.equal(voiceGuardEnabled(), true);
    assert.equal(setVoiceGuard(false), true);
    assert.equal(voiceGuardEnabled(), false);
    assert.equal(getAccount().voiceGuard, false);

    assert.equal((await removeAccount("bad")).ok, false);
    assert.equal((await removeAccount("newsecret")).ok, true);
    assert.equal(hasAccount(), false);
    assert.equal(await verifyPassword("newsecret"), false);
  } finally {
    if (previous === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = previous;
  }
});
