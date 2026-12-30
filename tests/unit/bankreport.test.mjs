import test from "node:test";
import assert from "node:assert/strict";

import {
  buildBankStatement,
  bankStatementCsv,
  bankStatementHtml,
  parseDateInput,
  defaultBankRange,
  dateText,
} from "../../lib/bankreport.js";

const at = (y, m, d, h = 12) => new Date(y, m - 1, d, h, 0, 0, 0).getTime();

const CUSTOMERS = [
  { id: "c1", name: "Ramesh Kumar" },
  { id: "c2", name: "Sunil, Sons & Co" },
];
const TXNS = [
  { id: "t0", customerId: "c1", kind: "credit", amount: 100, at: at(2026, 11, 30), items: [] },
  { id: "t1", customerId: "c1", kind: "credit", amount: 200, at: at(2026, 12, 2), items: ["chini"] },
  { id: "t2", customerId: "c1", kind: "payment", amount: 50, at: at(2026, 12, 5), items: [] },
  { id: "t3", customerId: "c2", kind: "credit", amount: 300, at: at(2026, 12, 10), items: ["tel", "aata"] },
  { id: "t4", customerId: "c2", kind: "payment", amount: 400, at: at(2026, 12, 15), items: [] },
];

const data = buildBankStatement({
  customers: CUSTOMERS,
  txns: TXNS,
  from: at(2026, 12, 1, 0),
  to: at(2026, 12, 31, 23),
});

test("bank statement: period totals, opening and closing dues", () => {
  assert.equal(data.summary.openingOutstanding, 100);
  assert.equal(data.summary.creditGiven, 500);
  assert.equal(data.summary.paymentsReceived, 450);
  assert.equal(data.summary.netMovement, 50);
  assert.equal(data.summary.closingOutstanding, 250);
  assert.equal(data.summary.entryCount, 4);
  assert.deepEqual(data.rows.map((r) => r.customer), ["Ramesh Kumar", "Ramesh Kumar", "Sunil, Sons & Co", "Sunil, Sons & Co"]);
  assert.equal(data.rows[1].type, "Payment received (Jama)");
  assert.deepEqual(data.dues, [{ name: "Ramesh Kumar", balance: 250 }]);
});

test("bank CSV has summary, entries, escaping and dues", () => {
  const csv = bankStatementCsv(data, { now: at(2026, 12, 31, 18) });
  assert.ok(csv.includes("Opening outstanding (receivables),100"));
  assert.ok(csv.includes("Credit given (udhaar) during period,500"));
  assert.ok(csv.includes("Payments received (jama) during period,450"));
  assert.ok(csv.includes("Closing outstanding (receivables),250"));
  assert.ok(csv.includes('Date,Customer,Type,Items / note,Amount (INR)'));
  assert.ok(csv.includes('02-12-2026,Ramesh Kumar,Credit given (Udhaar),chini,200'));
  assert.ok(csv.includes('"Sunil, Sons & Co"'), "commas are quoted");
  assert.ok(csv.includes("Customer dues as on,31-12-2026"));
  assert.ok(csv.endsWith("\r\n"));
});

test("bank HTML is printable, escaped and has no outstanding zero-dues customer", () => {
  const html = bankStatementHtml(data, { now: at(2026, 12, 31, 18) });
  assert.ok(html.startsWith("<!doctype html>"));
  assert.ok(html.includes("Credit &amp; Cashflow Statement"));
  assert.ok(html.includes("Sunil, Sons &amp; Co"));
  assert.ok(html.includes("<td>Ramesh Kumar</td><td class=\"num\">₹250</td>"));
  assert.ok(!html.includes("<td>Sunil, Sons &amp; Co</td><td class=\"num\">₹"));
  assert.ok(html.includes("@media print"));

  const nasty = bankStatementHtml(
    buildBankStatement({
      customers: [{ id: "x", name: "<script>alert(1)</script>" }],
      txns: [{ id: "t", customerId: "x", kind: "credit", amount: 10, at: at(2026, 12, 2) }],
      from: at(2026, 12, 1, 0),
      to: at(2026, 12, 31, 23),
    }),
    { now: at(2026, 12, 31) }
  );
  assert.ok(!nasty.includes("<script>alert(1)</script>"));
  assert.ok(nasty.includes("&lt;script&gt;alert(1)&lt;/script&gt;"));
});

test("date inputs and defaults", () => {
  assert.equal(parseDateInput("2026-12-05"), at(2026, 12, 5, 0));
  assert.equal(parseDateInput("2026-02-30"), null);
  assert.equal(parseDateInput("bad"), null);
  assert.equal(defaultBankRange(at(2026, 12, 31, 10)).from, "2026-12-01");
  assert.equal(defaultBankRange(at(2026, 12, 31, 10)).to, "2026-12-31");
  assert.equal(dateText(at(2026, 1, 2)), "02-01-2026");
});
