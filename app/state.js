/**
 * In-memory projection over the repository.
 * Every mutation is repository -> reload projection. At this scale a full
 * reload is cheaper and safer than incremental state.
 */

import * as repo from "../lib/db/repository.js";
import { dayKey } from "../lib/format.js";
import { sortCustomers, CUSTOMER_SORTS } from "../lib/report.js";

export const state = {
  customers: [],
  txns: [],
  appliedTurns: new Set(),
  undo: null,
  pending: null,
  held: null,
  draft: null,
  lang: "hi",
  filter: "",
  sort: "due",
  report: { period: "today", order: "new" },
  expanded: new Set(),
  busy: false,
  interim: "",
  notice: null,
  storage: "none",
  lastResult: null,
};

const LANG_KEY = "bol-khata:lang";
export const LANGS = ["hi", "en"];
const SORT_KEY = "bol-khata:sort";

export function uuid() {
  try {
    if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  } catch {
    /* fall through */
  }
  return "id-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 10);
}

function normalizeName(name) {
  return String(name || "").trim().toLowerCase().replace(/\s+/g, " ");
}

/** Strip the derived projection fields before writing a customer record. */
function cleanAliases(aliases) {
  const list = Array.isArray(aliases) ? aliases : String(aliases ?? "").split(",");
  return [
    ...new Set(
      list
        .map((alias) => String(alias ?? "").trim().replace(/\s+/g, " "))
        .filter(Boolean)
        .slice(0, 8)
    ),
  ];
}

function customerRecord(customer) {
  const record = { id: customer.id, name: customer.name, createdAt: customer.createdAt };
  if (customer.note) record.note = customer.note;
  if (customer.phone) record.phone = customer.phone;
  const aliases = cleanAliases(customer.aliases);
  if (aliases.length) record.aliases = aliases;
  if (customer.example) record.example = true;
  return record;
}

export async function initState() {
  state.storage = await repo.init();

  try {
    const saved = localStorage.getItem(LANG_KEY);
    if (LANGS.includes(saved)) state.lang = saved;
    const sort = localStorage.getItem(SORT_KEY);
    if (CUSTOMER_SORTS.includes(sort)) state.sort = sort;
  } catch {
    /* storage may be blocked */
  }

  await reload();
  return state.storage;
}

export async function reload() {
  const { customers, txns, meta } = await repo.loadLedger();

  const balances = new Map();
  const lastAt = new Map();
  for (const txn of txns) {
    const delta = txn.kind === "credit" ? txn.amount : -txn.amount;
    balances.set(txn.customerId, (balances.get(txn.customerId) || 0) + delta);
    if (!lastAt.has(txn.customerId) || txn.at > lastAt.get(txn.customerId)) {
      lastAt.set(txn.customerId, txn.at);
    }
  }

  state.txns = txns.slice().sort((a, b) => b.at - a.at);
  state.customers = customers.map((customer) => ({
    ...customer,
    balance: Math.round(balances.get(customer.id) || 0),
    lastActivityAt: lastAt.get(customer.id) ?? null,
  }));
  state.appliedTurns = new Set(Array.isArray(meta.appliedTurns) ? meta.appliedTurns : []);
  state.undo = meta.undo || null;

  state.customers = sortCustomers(state.customers, state.txns, state.sort);
}

export function roster() {
  return state.customers.map((customer) => ({
    id: customer.id,
    name: customer.name,
    aliases: Array.isArray(customer.aliases) ? customer.aliases : [],
    note: customer.note || "",
    balance: customer.balance,
    lastActivityAt: customer.lastActivityAt,
  }));
}

export function findCustomer(name) {
  const target = normalizeName(name);
  return (
    state.customers.find(
      (customer) =>
        normalizeName(customer.name) === target ||
        (Array.isArray(customer.aliases) && customer.aliases.some((alias) => normalizeName(alias) === target))
    ) || null
  );
}

export function findCustomerById(id) {
  return state.customers.find((customer) => customer.id === id) || null;
}

export function txnsFor(customerId) {
  return state.txns.filter((txn) => txn.customerId === customerId);
}

export function totalPending() {
  return state.customers.reduce((sum, customer) => sum + Math.max(0, customer.balance), 0);
}

export function summaryToday(now = Date.now()) {
  const today = dayKey(now);
  let udhaar = 0;
  let jama = 0;
  for (const txn of state.txns) {
    if (dayKey(txn.at) !== today) continue;
    if (txn.kind === "credit") udhaar += txn.amount;
    else jama += txn.amount;
  }
  return { udhaar, jama, net: udhaar - jama };
}

/**
 * @param {string} name
 * @param {{forceNew?: boolean}} [opts] forceNew creates a second customer
 *   even when one with the same name exists (duplicate names are allowed;
 *   identity is the id, and the note tells them apart).
 */
export async function createCustomer(name, { forceNew = false } = {}) {
  const clean = String(name || "").trim();
  if (!clean) throw new Error("Customer name is required");

  const existing = forceNew ? null : findCustomer(clean);
  if (existing) return existing;

  const customer = {
    id: uuid(),
    name: clean,
    createdAt: Date.now(),
  };
  await repo.putCustomer(customer);
  await reload();
  return findCustomerById(customer.id);
}

/**
 * Apply a mutating command exactly once.
 * @returns {Promise<{duplicate?:boolean, customer?:object, txn?:object, created?:boolean}>}
 */
export async function applyCommand(command, turnId, { customerId } = {}) {
  if (!turnId) throw new Error("turnId is required");
  if (state.appliedTurns.has(turnId)) return { duplicate: true };

  let customer = customerId ? findCustomerById(customerId) : findCustomer(command.customer_name);
  let created = false;

  if (!customer) {
    const name = String(command.customer_name || "").trim();
    if (!name) throw new Error("Customer name is required");
    customer = {
      id: uuid(),
      name,
      createdAt: Date.now(),
    };
    await repo.putCustomer(customer);
    created = true;
  }

  const txn = {
    id: uuid(),
    turnId,
    customerId: customer.id,
    kind: command.intent === "add_credit" ? "credit" : "payment",
    amount: Math.round(command.amount),
    items: Array.isArray(command.items) ? command.items : [],
    at: Date.now(),
  };

  await repo.putTxn(txn);

  const applied = [...state.appliedTurns, turnId];
  await repo.putMeta("appliedTurns", applied);
  await repo.putMeta("undo", {
    turnId,
    customerId: customer.id,
    txnId: txn.id,
    removedCustomer: created,
    previousTotalPending: totalPending(),
  });

  await reload();

  return {
    customer: findCustomerById(customer.id),
    txn,
    created,
  };
}

export async function undoLast() {
  const record = state.undo;
  if (!record) return null;

  await repo.deleteTxn(record.txnId);

  if (record.removedCustomer) {
    const remaining = state.txns.filter(
      (txn) => txn.customerId === record.customerId && txn.id !== record.txnId
    );
    if (!remaining.length) await repo.deleteCustomer(record.customerId);
  }

  await repo.putMeta("undo", null);
  await reload();
  return record;
}

/**
 * Update customer details (name, nicknames/aliases, note, phone).
 * Empty fields are removed from the stored record.
 */
export async function updateCustomer(id, fields = {}) {
  const customer = findCustomerById(id);
  if (!customer) throw new Error("Customer not found");
  const record = customerRecord(customer);

  if (fields.name !== undefined) {
    const clean = String(fields.name || "").trim();
    if (!clean) throw new Error("Name cannot be empty");
    record.name = clean;
  }
  if (fields.note !== undefined) {
    const clean = String(fields.note || "").trim();
    if (clean) record.note = clean;
    else delete record.note;
  }
  if (fields.phone !== undefined) {
    const clean = String(fields.phone || "").trim();
    if (clean) record.phone = clean;
    else delete record.phone;
  }
  if (fields.aliases !== undefined) {
    const aliases = cleanAliases(fields.aliases);
    if (aliases.length) record.aliases = aliases;
    else delete record.aliases;
  }

  await repo.putCustomer(record);
  await reload();
  return findCustomerById(id);
}

export async function renameCustomer(id, name) {
  const clean = String(name || "").trim();
  if (!clean) throw new Error("Name cannot be empty");
  return updateCustomer(id, { name: clean });
}

export async function setNote(id, note) {
  return updateCustomer(id, { note });
}

export async function setPhone(id, phone) {
  return updateCustomer(id, { phone });
}

export async function setAliases(id, aliases) {
  return updateCustomer(id, { aliases });
}

/**
 * Import entries read from a paper ledger (already reviewed and approved).
 * Creates missing customers, appends transactions in one reload.
 * @param {Array<{name:string, kind:"credit"|"payment", amount:number, items?:string[], at?:number}>} entries
 * @returns {Promise<{added:number, newCustomers:number}>}
 */
export async function importEntries(entries = []) {
  const list = Array.isArray(entries) ? entries : [];
  const lookup = new Map();
  for (const customer of state.customers) {
    lookup.set(normalizeName(customer.name), customer);
    for (const alias of customer.aliases || []) {
      if (!lookup.has(normalizeName(alias))) lookup.set(normalizeName(alias), customer);
    }
  }
  let added = 0;
  let newCustomers = 0;
  for (const entry of list) {
    if (!entry) continue;
    const name = String(entry.name || "").trim();
    const kind = entry.kind === "credit" || entry.kind === "payment" ? entry.kind : null;
    const amount = Math.round(Number(entry.amount));
    if (!name || !kind || !Number.isFinite(amount) || amount <= 0 || amount > MAX_IMPORT_AMOUNT) continue;

    const key = normalizeName(name);
    let customer = lookup.get(key);
    if (!customer) {
      customer = { id: uuid(), name, createdAt: Date.now() };
      await repo.putCustomer(customer);
      newCustomers += 1;
    }
    lookup.set(key, customer);
    const at = Number.isFinite(entry.at) ? Number(entry.at) : Date.now();
    await repo.putTxn({
      id: uuid(),
      turnId: null,
      customerId: customer.id,
      kind,
      amount,
      items: Array.isArray(entry.items) ? entry.items.map((item) => String(item).trim()).filter(Boolean).slice(0, 5) : [],
      at,
      source: "paper",
    });
    added += 1;
  }
  if (added) await reload();
  return { added, newCustomers };
}

const MAX_IMPORT_AMOUNT = 1000000;

export async function deleteCustomer(id) {
  const txns = txnsFor(id);
  if (txns.length) throw new Error("Customer has entries and cannot be deleted");
  await repo.deleteCustomer(id);
  await reload();
}

export function setSortPersisted(sort) {
  if (!CUSTOMER_SORTS.includes(sort)) return;
  state.sort = sort;
  state.customers = sortCustomers(state.customers, state.txns, sort);
  try {
    localStorage.setItem(SORT_KEY, sort);
  } catch {
    /* ignore */
  }
}

/** Reminder text follows the app language and always uses the net balance. */
export function reminderMessage(customer, lang = "hi") {
  const balance = customer.balance;
  const amount = "₹" + Math.abs(balance).toLocaleString("en-IN");
  if (lang === "en") {
    if (balance > 0) return `Hello ${customer.name}, ${amount} is pending in your account. Please pay when you can. — Bol Khata`;
    if (balance < 0) return `Hello ${customer.name}, you have ${amount} paid in advance. — Bol Khata`;
    return `Hello ${customer.name}, your account is settled. Thank you. — Bol Khata`;
  }
  if (balance > 0) return `नमस्ते ${customer.name} जी, आपका ${amount} उधार बाकी है। कृपया जमा कर दें। — बोल खाता`;
  if (balance < 0) return `नमस्ते ${customer.name} जी, आपका ${amount} एडवांस जमा है। — बोल खाता`;
  return `नमस्ते ${customer.name} जी, आपका हिसाब बराबर है। धन्यवाद। — बोल खाता`;
}

export function setLangPersisted(lang) {
  state.lang = LANGS.includes(lang) ? lang : "hi";
  try {
    localStorage.setItem(LANG_KEY, state.lang);
  } catch {
    /* ignore */
  }
}
