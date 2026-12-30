/**
 * Bank-ready cashflow statement: the shop's credit (udhaar) and receipts
 * (jama) for a chosen date range, with opening/closing outstanding dues.
 *
 * Pure functions only — the browser builds the CSV and the printable HTML
 * from this data; nothing leaves the device.
 */

const pad2 = (n) => String(n).padStart(2, "0");

/** dd-mm-yyyy in local time. */
export function dateText(ts) {
  const d = new Date(Number(ts));
  if (Number.isNaN(d.getTime())) return "";
  return `${pad2(d.getDate())}-${pad2(d.getMonth() + 1)}-${d.getFullYear()}`;
}

function stampText(ts) {
  const d = new Date(Number(ts));
  if (Number.isNaN(d.getTime())) return "";
  return `${dateText(ts)} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/** "YYYY-MM-DD" (an <input type="date"> value) -> local timestamp. */
export function parseDateInput(value, endOfDay = false) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value || "").trim());
  if (!match) return null;
  const [, y, m, d] = match;
  const date = new Date(Number(y), Number(m) - 1, Number(d), endOfDay ? 23 : 0, endOfDay ? 59 : 0, endOfDay ? 59 : 0, endOfDay ? 999 : 0);
  if (date.getFullYear() !== Number(y) || date.getMonth() !== Number(m) - 1 || date.getDate() !== Number(d)) return null;
  return date.getTime();
}

/** Default bank range: first day of this month to today. */
export function defaultBankRange(now = Date.now()) {
  const today = new Date(now);
  const start = new Date(today.getFullYear(), today.getMonth(), 1);
  const iso = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  return { from: iso(start), to: iso(today) };
}

function outstandingAsOf(txns, beforeTs) {
  const balances = new Map();
  for (const txn of txns) {
    if (txn.at >= beforeTs) continue;
    const delta = txn.kind === "credit" ? txn.amount : -txn.amount;
    balances.set(txn.customerId, (balances.get(txn.customerId) || 0) + delta);
  }
  let total = 0;
  for (const value of balances.values()) if (value > 0) total += value;
  return total;
}

/**
 * @returns {{
 *   from:number, to:number,
 *   rows: Array<{date:string, at:number, customer:string, kind:string, type:string, items:string, amount:number}>,
 *   summary: {openingOutstanding:number, creditGiven:number, paymentsReceived:number, netMovement:number, closingOutstanding:number, entryCount:number},
 *   dues: Array<{name:string, balance:number}>
 * }}
 */
export function buildBankStatement({ customers = [], txns = [], from, to, now = Date.now() } = {}) {
  let start = Number.isFinite(from) ? from : defaultBankRange(now).from;
  let end = Number.isFinite(to) ? to : now;
  if (typeof from === "string") start = parseDateInput(from, false) ?? start;
  if (typeof to === "string") end = parseDateInput(to, true) ?? end;
  if (start > end) [start, end] = [end, start];

  const names = new Map(customers.map((c) => [c.id, c.name]));
  const rows = txns
    .filter((txn) => txn.at >= start && txn.at <= end)
    .slice()
    .sort((a, b) => a.at - b.at)
    .map((txn) => ({
      date: dateText(txn.at),
      at: txn.at,
      customer: names.get(txn.customerId) || "—",
      kind: txn.kind,
      type: txn.kind === "credit" ? "Credit given (Udhaar)" : "Payment received (Jama)",
      items: Array.isArray(txn.items) ? txn.items.join(", ") : "",
      amount: Math.round(Number(txn.amount) || 0),
    }));

  let creditGiven = 0;
  let paymentsReceived = 0;
  for (const row of rows) {
    if (row.kind === "credit") creditGiven += row.amount;
    else paymentsReceived += row.amount;
  }

  const closingBalances = new Map();
  for (const txn of txns) {
    if (txn.at > end) continue;
    const delta = txn.kind === "credit" ? txn.amount : -txn.amount;
    closingBalances.set(txn.customerId, (closingBalances.get(txn.customerId) || 0) + delta);
  }
  const dues = [...closingBalances.entries()]
    .filter(([, balance]) => balance > 0)
    .map(([id, balance]) => ({ name: names.get(id) || "—", balance: Math.round(balance) }))
    .sort((a, b) => b.balance - a.balance || a.name.localeCompare(b.name));

  return {
    from: start,
    to: end,
    rows,
    summary: {
      openingOutstanding: outstandingAsOf(txns, start),
      creditGiven,
      paymentsReceived,
      netMovement: creditGiven - paymentsReceived,
      closingOutstanding: dues.reduce((sum, item) => sum + item.balance, 0),
      entryCount: rows.length,
    },
    dues,
  };
}

function csvCell(value) {
  const text = String(value ?? "");
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

const csvLine = (cells) => cells.map(csvCell).join(",");

export function bankStatementCsv(data, { now = Date.now() } = {}) {
  const { rows, summary } = data;
  const lines = [
    csvLine(["Bol Khata — Credit & Cashflow Statement"]),
    csvLine(["Period", `${dateText(data.from)} to ${dateText(data.to)}`]),
    csvLine(["Generated on", stampText(now)]),
    "",
    csvLine(["Summary"]),
    csvLine(["Opening outstanding (receivables)", summary.openingOutstanding]),
    csvLine(["Credit given (udhaar) during period", summary.creditGiven]),
    csvLine(["Payments received (jama) during period", summary.paymentsReceived]),
    csvLine(["Net movement (credit - payments)", summary.netMovement]),
    csvLine(["Closing outstanding (receivables)", summary.closingOutstanding]),
    "",
    csvLine(["Date", "Customer", "Type", "Items / note", "Amount (INR)"]),
    ...rows.map((row) => csvLine([row.date, row.customer, row.type, row.items, row.amount])),
    "",
    csvLine(["Customer dues as on", dateText(data.to)]),
    csvLine(["Customer", "Outstanding (INR)"]),
    ...data.dues.map((due) => csvLine([due.name, due.balance])),
    "",
  ];
  return lines.join("\r\n");
}

const esc = (value) =>
  String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

const inr = (value) => `₹${Number(value || 0).toLocaleString("en-IN")}`;

/** Standalone printable HTML (the browser's Print → Save as PDF makes the PDF). */
export function bankStatementHtml(data, { now = Date.now(), shopName = "Bol Khata" } = {}) {
  const { rows, summary, dues } = data;
  const rowHtml = rows.length
    ? rows
        .map(
          (row) => `<tr>
            <td>${esc(row.date)}</td>
            <td>${esc(row.customer)}</td>
            <td class="${row.kind === "credit" ? "cr" : "dr"}">${esc(row.type)}</td>
            <td>${esc(row.items || "—")}</td>
            <td class="num">${esc(inr(row.amount))}</td>
          </tr>`
        )
        .join("")
    : `<tr><td colspan="5" class="empty">No entries in this period.</td></tr>`;
  const duesHtml = dues.length
    ? dues
        .map((due) => `<tr><td>${esc(due.name)}</td><td class="num">${esc(inr(due.balance))}</td></tr>`)
        .join("")
    : `<tr><td colspan="2" class="empty">No outstanding dues.</td></tr>`;

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>${esc(shopName)} — Credit &amp; Cashflow Statement ${esc(dateText(data.from))} to ${esc(dateText(data.to))}</title>
<style>
  * { box-sizing: border-box; }
  body { font-family: system-ui, -apple-system, "Segoe UI", Roboto, Arial, sans-serif; color: #111827; margin: 28px; font-size: 12.5px; }
  h1 { font-size: 21px; margin: 0 0 4px; }
  h2 { font-size: 14px; margin: 20px 0 8px; }
  .sub { color: #4b5563; margin: 0 0 16px; }
  .grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; margin: 14px 0 18px; }
  .box { border: 1px solid #d1d5db; border-radius: 8px; padding: 10px 12px; }
  .box span { display: block; color: #6b7280; font-size: 10.5px; text-transform: uppercase; letter-spacing: .03em; }
  .box b { display: block; font-size: 17px; margin-top: 2px; }
  table { width: 100%; border-collapse: collapse; margin-top: 6px; }
  th, td { border-bottom: 1px solid #e5e7eb; text-align: left; padding: 6px 6px; vertical-align: top; }
  th { background: #f3f4f6; font-size: 11px; text-transform: uppercase; letter-spacing: .03em; color: #374151; }
  .num { text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; }
  .cr { color: #b91c1c; }
  .dr { color: #047857; }
  .empty { text-align: center; color: #6b7280; padding: 14px; }
  .sign { display: flex; justify-content: space-between; margin-top: 46px; color: #374151; }
  .sign div { border-top: 1px solid #111827; width: 220px; padding-top: 5px; font-size: 11px; }
  .note { margin-top: 16px; color: #6b7280; font-size: 10.5px; line-height: 1.5; }
  @media print { body { margin: 12mm; } .grid { break-inside: avoid; } tr { break-inside: avoid; } }
</style>
</head>
<body>
  <h1>${esc(shopName)} — Credit &amp; Cashflow Statement</h1>
  <p class="sub">Period: <strong>${esc(dateText(data.from))} to ${esc(dateText(data.to))}</strong> · Generated on ${esc(stampText(now))}</p>

  <div class="grid">
    <div class="box"><span>Opening outstanding (receivables)</span><b>${esc(inr(summary.openingOutstanding))}</b></div>
    <div class="box"><span>Credit given (Udhaar) in period</span><b>${esc(inr(summary.creditGiven))}</b></div>
    <div class="box"><span>Payments received (Jama) in period</span><b>${esc(inr(summary.paymentsReceived))}</b></div>
    <div class="box"><span>Net movement (credit − payments)</span><b>${esc(inr(summary.netMovement))}</b></div>
    <div class="box"><span>Closing outstanding (receivables)</span><b>${esc(inr(summary.closingOutstanding))}</b></div>
    <div class="box"><span>Entries in period</span><b>${esc(summary.entryCount)}</b></div>
  </div>

  <h2>Transaction details (${rows.length})</h2>
  <table>
    <thead><tr><th>Date</th><th>Customer</th><th>Type</th><th>Items / note</th><th class="num">Amount</th></tr></thead>
    <tbody>${rowHtml}</tbody>
  </table>

  <h2>Customer dues as on ${esc(dateText(data.to))}</h2>
  <table>
    <thead><tr><th>Customer</th><th class="num">Outstanding</th></tr></thead>
    <tbody>${duesHtml}</tbody>
  </table>

  <div class="sign"><div>Prepared by</div><div>Received / verified by</div></div>
  <p class="note">Notes: “Credit given (Udhaar)” is goods or money given on credit to customers during the period; “Payments received (Jama)” is money collected from customers during the period. Outstanding receivables are the balances customers still owe as on the closing date. This statement is generated from the shopkeeper’s own ledger records.</p>
</body>
</html>`;
}
