/**
 * Live run on ONE ZIMRA TEST device (Drum City 39832, Amanat 39568, ...): USD invoice, USD credit note, ZWG invoice, ZWG credit note (with --debit, a debit note before each credit note), each
 * to the Axis Solutions buyer, as A4 invoices, in one fiscal day that is then closed. Saves what the A4 sheets need to
 * results.json (render with scripts/render-zimra-test-pdfs.tsx).
 *
 *   npx tsx scripts/axis-client-live.ts "<certificates folder>" <deviceId> [--yes]
 *
 * Without --yes only the read-only GetConfig/GetStatus run. The day must be FiscalDayClosed. A bad receipt is Red and
 * cannot be undone, so the run stops at the first validation error and leaves the day open for inspection.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { computeTestInvoice, type TestLineInput } from "../../lib/zimraTest/calc.js";
import { FiscalDevice } from "../src/core/device.js";
import { cents } from "../src/core/money.js";
import { MemoryStorage } from "../src/core/storage.js";
import { assertKeyMatchesCertificate, parseDeviceCertificate } from "../src/devices/cert-info.js";
import { KeySigner } from "../src/node/key-signer.js";
import { NodeTransport } from "../src/node/transport.js";

const args = process.argv.slice(2).filter((a) => !a.startsWith("--"));
const yes = process.argv.includes("--yes");
const [root, idArg] = args;
if (!root || !idArg) {
  console.error('Usage: npx tsx scripts/axis-client-live.ts "<certificates folder>" <deviceId> [--yes]');
  process.exit(2);
}

const dir = existsSync(join(root, `certificates_${idArg}`)) ? join(root, `certificates_${idArg}`) : join(root, idArg);
const certificatePem = readFileSync(join(dir, "cert.crt"), "utf-8");
const privateKeyPem = readFileSync(join(dir, "key.key"), "utf-8");
const info = parseDeviceCertificate(certificatePem);
assertKeyMatchesCertificate(certificatePem, privateKeyPem);

const out = join("test-output", `axis-client-${info.deviceId}-${new Date().toISOString().replace(/[:.]/g, "-")}`);
mkdirSync(out, { recursive: true });
const log: unknown[] = [];
const save = (step: string, data: unknown) => {
  log.push({ at: new Date().toISOString(), step, data });
  writeFileSync(join(out, "run.json"), JSON.stringify(log, null, 2));
};

const fd = new FiscalDevice(
  { deviceId: info.deviceId, serialNumber: info.serialNumber, modelName: "Server", modelVersion: "v1" },
  { signer: new KeySigner(privateKeyPem), transport: new NodeTransport({ certificatePem, privateKeyPem }), storage: new MemoryStorage() },
  { environment: "test" },
);

const config = await fd.getConfig();
save("GetConfig", config);
const status = await fd.getStatus();
save("GetStatus", status);
console.log(`Device ${info.deviceId}: ${status.fiscalDayStatus}, last day ${status.lastFiscalDayNo}, last global no ${status.lastReceiptGlobalNo}. Output: ${out}`);
if (status.fiscalDayStatus !== "FiscalDayClosed") {
  console.error(`Refusing to continue: the day is ${status.fiscalDayStatus}.`);
  process.exit(1);
}
if (!yes) {
  console.log("Read-only checks done. Add --yes to send.");
  process.exit(0);
}

const standard = config.applicableTaxes.find((t) => t.taxPercent === 15.5);
const zero = config.applicableTaxes.find((t) => t.taxPercent === 0);
const exempt = config.applicableTaxes.find((t) => t.taxPercent === null || t.taxPercent === undefined);
if (!standard || !zero || !exempt) throw new Error("The device needs a 15.5%, a 0% and an exempt tax");
const taxFor = { standard, zero, exempt } as const;

const HS = "99001000";
const LINES: TestLineInput[] = [
  { description: "TEST VATABLE", hsCode: HS, quantity: 5, unitPrice: 10, category: "standard" },
  { description: "TEST NON VATABLE", hsCode: HS, quantity: 5, unitPrice: 10, category: "zero" },
  { description: "TEST EXEMPT", hsCode: HS, quantity: 5, unitPrice: 10, category: "exempt" },
];
const CREDIT_REASON = "WRONG GOODS";
const DEBIT_REASON = "UNDERCHARGED";
const withDebit = process.argv.includes("--debit");

// Printed on the sheets, as on the NEW sample invoices.
const addr = config.deviceBranchAddress;
const supplier =
  config.taxPayerTIN === "2000024428"
    ? { name: "DRUM CITY PVT LTD", address: "9-69 Steven Drive Msasa Harare", email: "msasa@drumcity.co.zw", phone: "8645305146", tin: config.taxPayerTIN, vatNumber: config.vatNumber ?? "" }
    : // Any other device: the supplier is what ZIMRA holds for it, so the sheet matches the portal.
      { legalName: config.taxPayerName.trim().toLowerCase() === config.deviceBranchName.trim().toLowerCase() ? "" : config.taxPayerName, name: config.deviceBranchName, address: [addr?.houseNo, addr?.street, addr?.city].filter(Boolean).join(" "), email: config.deviceBranchContacts?.email ?? "", phone: config.deviceBranchContacts?.phoneNo ?? "", tin: config.taxPayerTIN, vatNumber: config.vatNumber ?? "" };
const buyer = { name: "AXIS SOLUTIONS", tradeName: "AXIS SOLUTIONS", tin: "2000121345", vatNumber: "220112113", address: "14 Arundel Road Harare", email: "sales@axissol.com", phone: "0771234233" };
const buyerData = {
  buyerRegisterName: buyer.name,
  buyerTradeName: buyer.tradeName,
  vatNumber: buyer.vatNumber,
  buyerTIN: buyer.tin,
  buyerContacts: { phoneNo: buyer.phone, email: buyer.email },
  buyerAddress: { street: buyer.address, city: "Harare" },
};

/** The sample's customer reference: local time as yyyymmddHHMMSS, unique per receipt. */
let lastRef = "";
async function customerRef(): Promise<string> {
  for (;;) {
    const d = new Date();
    const p = (n: number) => String(n).padStart(2, "0");
    const ref = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
    if (ref !== lastRef) return (lastRef = ref);
    await new Promise((r) => setTimeout(r, 300));
  }
}

const day = await fd.openDay();
save("OpenDay", day);
console.log(`Opened fiscal day ${day.fiscalDayNo}`);
await new Promise((r) => setTimeout(r, 4000)); // ZIMRA stamps the open time itself; a receipt dated before it is Yellow

type Sent = { globalNo: number; ref: string; date: string };
const results: unknown[] = [];

type Kind = "invoice" | "credit" | "debit";

async function send(key: string, currency: "USD" | "ZWG", kind: Kind, original?: Sent): Promise<Sent> {
  const totals = computeTestInvoice(LINES, 15.5);
  const sign = kind === "credit" ? -1 : 1;
  const reason = kind === "credit" ? CREDIT_REASON : kind === "debit" ? DEBIT_REASON : undefined;
  const ref = await customerRef();
  const r = await fd.submitReceipt({
    receiptType: kind === "credit" ? "CreditNote" : kind === "debit" ? "DebitNote" : "FiscalInvoice",
    currency,
    invoiceNo: ref,
    linesTaxInclusive: false,
    receiptPrintForm: "InvoiceA4",
    ...(reason ? { notes: reason, creditDebitNote: { deviceID: info.deviceId, receiptGlobalNo: original!.globalNo, fiscalDayNo: day.fiscalDayNo } } : {}),
    lines: totals.lines.map((l) => ({
      name: l.description,
      price: cents((sign * l.unitPrice).toFixed(2)),
      quantity: l.quantity,
      taxId: taxFor[l.category].taxID,
      taxPercent: l.taxPercent,
      hsCode: HS,
    })),
    payments: [{ moneyType: "Cash", amount: cents((sign * totals.total).toFixed(2)) }],
    buyer: buyerData,
  });
  const errs = r.response.validationErrors ?? [];
  save(key, { receipt: r.receipt, receiptID: r.response.receiptID, validationErrors: errs, qrData: r.qrData });
  console.log(`${key}: global no ${r.receipt.receiptGlobalNo}, ref ${ref}, validation errors ${errs.length ? JSON.stringify(errs) : "none"}`);
  if (errs.length) throw new Error(`${key} came back with validation errors; stopping before anything else is sent.`);
  const sent: Sent = { globalNo: r.receipt.receiptGlobalNo, ref, date: r.receipt.receiptDate.slice(0, 10) };
  results.push({
    key,
    kind,
    customerRef: ref,
    currency,
    standardRate: 15.5,
    supplier,
    buyer,
    lines: totals.lines,
    subtotal: totals.subtotal,
    totalVat: totals.totalVat,
    total: totals.total,
    status: "fiscalised",
    ...(reason ? { reason, original: { invoiceNo: original!.globalNo, customerRef: original!.ref, deviceSerial: info.serialNumber, date: original!.date } } : {}),
    result: {
      qrData: r.qrData,
      verificationCode: (r.qrData ?? "").slice(-16),
      fiscalDayNo: day.fiscalDayNo,
      receiptGlobalNo: r.receipt.receiptGlobalNo,
      receiptCounter: r.receipt.receiptCounter,
      deviceId: info.deviceId,
      deviceSerialNumber: info.serialNumber,
      receiptDate: r.receipt.receiptDate,
      receiptID: r.response.receiptID,
    },
  });
  writeFileSync(join(out, "results.json"), JSON.stringify(results, null, 2));
  return sent;
}

try {
  for (const currency of ["USD", "ZWG"] as const) {
    const inv = await send(`${currency} INV`, currency, "invoice");
    if (withDebit) await send(`${currency} DN`, currency, "debit", inv);
    await send(`${currency} CN`, currency, "credit", inv);
  }
} catch (e) {
  save("error", String(e));
  console.error(String(e));
  console.error("The day is left OPEN so it can be inspected; do not close it blindly.");
  process.exit(1);
}

console.log("Closing the day with signed counters…");
const closed = await fd.closeDay();
save("CloseDay", closed);
let final = await fd.getStatus();
for (let i = 0; i < 15 && final.fiscalDayStatus === "FiscalDayCloseInitiated"; i++) {
  await new Promise((r) => setTimeout(r, 3000));
  final = await fd.getStatus();
}
save("final-status", final);
console.log(`Final status: ${final.fiscalDayStatus}${final.fiscalDayClosingErrorCode ? ` (${final.fiscalDayClosingErrorCode})` : ""}`);
console.log(`RESULTS: ${join(out, "results.json")}`);
if (final.fiscalDayStatus !== "FiscalDayClosed") process.exit(1);
console.log("LIVE RUN PASSED");
