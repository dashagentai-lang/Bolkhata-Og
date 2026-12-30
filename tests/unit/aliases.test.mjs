import test from "node:test";
import assert from "node:assert/strict";

import { resolveTurn, matchCustomers, candidatesFrom } from "../../lib/intent/resolve.js";
import { tokenize } from "../../lib/intent/normalize.js";

const ROSTER = [
  { id: "a", name: "Ramesh Kumar", aliases: ["Raju", "Raju bhaiya"], note: "", balance: 0, lastActivityAt: 1 },
  { id: "b", name: "Ramesh Mistri", aliases: ["Raju"], note: "mistri", balance: 50, lastActivityAt: 2 },
  { id: "s", name: "Sunil", aliases: [], note: "", balance: 10, lastActivityAt: 3 },
];

test("nicknames match a saved customer and strip from items", () => {
  const r = resolveTurn("Raju bhaiya ko 200 udhaar chini", ROSTER);
  assert.equal(r.command.intent, "add_credit");
  assert.equal(r.command.amount, 200);
  assert.equal(r.customerId, "a");
  assert.equal(r.command.customer_name, "Ramesh Kumar");
  assert.deepEqual(r.command.items, ["chini"]);
});

test("overlapping nicknames ask which account to use", () => {
  const r = resolveTurn("Raju ko 200 udhaar", ROSTER);
  assert.equal(r.command.intent, "clarify");
  assert.equal(r.hint, "ambiguous_customer");
  assert.deepEqual(r.candidates.map((c) => c.id).sort(), ["a", "b"]);
  assert.deepEqual(r.candidates.map((c) => c.aliases).flat(), ["Raju", "Raju bhaiya", "Raju"]);
});

test("a note still disambiguates shared nicknames", () => {
  const r = resolveTurn("Raju mistri ko 300 udhaar", ROSTER);
  assert.equal(r.command.intent, "add_credit");
  assert.equal(r.customerId, "b");
  assert.equal(r.command.customer_name, "Ramesh Mistri");
});

test("matchCustomers reports all matching customers and their alias keys", () => {
  const { matches, spokenTokens } = matchCustomers(tokenize("Raju bhaiya ko 100"), ROSTER);
  assert.deepEqual(matches.map((m) => m.customer.id), ["a", "b"]);
  assert.ok(spokenTokens.has("raju"));
  assert.ok(candidatesFrom(matches).every((c) => Array.isArray(c.aliases)));
});

test("no alias still behaves like before", () => {
  const r = resolveTurn("Sunil ko 75 udhaar", ROSTER);
  assert.equal(r.command.intent, "add_credit");
  assert.equal(r.customerId, "s");
});
