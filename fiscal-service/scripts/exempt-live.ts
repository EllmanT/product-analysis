/**
 * Live run on ONE ZIMRA TEST device: sends the exempt / zero-rated / standard invoice cases so the QR codes can be
 * scanned on the FDMS test portal, then closes the day. Saves everything the A4 sheets need to results.json.
 *
 *   npx tsx scripts/exempt-live.ts "<certificates folder>" <deviceId> [--yes]
 *
 * Without --yes only the read-only GetConfig/GetStatus run. The day must be FiscalDayClosed. A bad receipt is Red and
 * cannot be undone, so the run stops at the first validation error and leaves the day open for inspection.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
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
  console.error('Usage: npx tsx scripts/exempt-live.ts "<certificates folder>" <deviceId> [--yes]');
  process.exit(2);
}

const dir = join(root, `certificates_${idArg}`);
const certificatePem = readFileSync(join(dir, "cert.crt"), "utf-8");
const privateKeyPem = readFileSync(join(dir, "key.key"), "utf-8");
const info = parseDeviceCertificate(certificatePem);
assertKeyMatchesCertificate(certificatePem, privateKeyPem);

const runId = new Date().toISOString().replace(/[:.]/g, "-");
const out = join("test-output", `exempt-${info.deviceId}-${runId}`);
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
console.log(`Device ${info.deviceId}: ${status.fiscalDayStatus}, last day ${status.lastFiscalDayNo}. Output: ${out}`);
console.log("Taxes on the device:", JSON.stringify(config.applicableTaxes.map((t) => [t.taxID, t.taxName, t.taxPercent ?? null])));
if (status.fiscalDayStatus !== "FiscalDayClosed") {
  console.error(`Refusing to continue: the day is ${status.fiscalDayStatus}.`);
  process.exit(1);
}
if (!yes) {
  console.log("Read-only checks done. Add --yes to send the cases.");
  process.exit(0);
}

const standard = config.applicableTaxes.find((t) => t.taxPercent === 15.5);
const zero = config.applicableTaxes.find((t) => t.taxPercent === 0);
const exempt = config.applicableTaxes.find((t) => t.taxPercent === null || t.taxPercent === undefined);
if (!standard || !zero || !exempt) throw new Error("The device needs a 15.5%, a 0% and an exempt tax");
const taxFor = { standard, zero, exempt } as const;

const HS = "99001000";
const L = (description: string, category: TestLineInput["category"], quantity = 5, unitPrice = 10): TestLineInput => ({ description, hsCode: HS, quantity, unitPrice, category });

const CASES: { key: string; title: string; currency: "USD" | "ZWG"; lines: TestLineInput[] }[] = [
  { key: "01-sample-three-lines", title: "The sample: standard + zero-rated + exempt", currency: "USD", lines: [L("TEST VATABLE", "standard"), L("TEST NON VATABLE", "zero"), L("TEST EXEMPT", "exempt")] },
  { key: "02-exempt-only", title: "Exempt only", currency: "USD", lines: [L("TEST EXEMPT", "exempt")] },
  { key: "03-zero-rated-only", title: "Zero-rated only", currency: "USD", lines: [L("TEST NON VATABLE", "zero")] },
  { key: "04-standard-only", title: "Standard only (control)", currency: "USD", lines: [L("TEST VATABLE", "standard")] },
  { key: "05-mixed-order", title: "Exempt and standard interleaved, two of each", currency: "USD", lines: [L("EXEMPT A", "exempt", 2, 12.5), L("VATABLE A", "standard", 3, 4.2), L("EXEMPT B", "exempt", 1, 99.99), L("VATABLE B", "standard", 7, 0.35)] },
  { key: "06-zwg-three-lines", title: "ZWG: standard + zero-rated + exempt", currency: "ZWG", lines: [L("TEST VATABLE", "standard", 5, 100), L("TEST NON VATABLE", "zero", 5, 100), L("TEST EXEMPT", "exempt", 5, 100)] },
];

const supplier = {
  name: config.taxPayerName,
  address: [config.deviceBranchAddress?.houseNo, config.deviceBranchAddress?.street, config.deviceBranchAddress?.city].filter(Boolean).join(" "),
  email: config.deviceBranchContacts?.email ?? "",
  phone: config.deviceBranchContacts?.phoneNo ?? "",
  tin: config.taxPayerTIN,
  vatNumber: config.vatNumber ?? "",
};
const buyer = { name: "AXIS SOLUTIONS", tradeName: "AXIS SOLUTIONS", tin: "2000121345", vatNumber: "220112113", address: "14 Arundel Road Harare", email: "sales@axissol.com", phone: "" };

const day = await fd.openDay();
save("OpenDay", day);
console.log(`Opened fiscal day ${day.fiscalDayNo}`);
await new Promise((r) => setTimeout(r, 4000)); // ZIMRA stamps the open time itself; a receipt dated before it is Yellow

const tag = Date.now().toString(36).toUpperCase();
const results: unknown[] = [];
try {
  for (const c of CASES) {
    const totals = computeTestInvoice(c.lines, 15.5);
    const invoiceNo = `EX-${tag}-${c.key.slice(0, 2)}`;
    const r = await fd.submitReceipt({
      currency: c.currency,
      invoiceNo,
      linesTaxInclusive: false,
      receiptPrintForm: "InvoiceA4",
      lines: totals.lines.map((l) => ({
        name: l.description,
        price: cents(l.unitPrice.toFixed(2)),
        quantity: l.quantity,
        taxId: taxFor[l.category].taxID,
        taxPercent: l.taxPercent,
        hsCode: HS,
      })),
      payments: [{ moneyType: "Cash", amount: cents(totals.total.toFixed(2)) }],
      buyer: {
        buyerRegisterName: buyer.name,
        buyerTradeName: buyer.tradeName,
        vatNumber: buyer.vatNumber,
        buyerTIN: buyer.tin,
        buyerContacts: { email: buyer.email },
        buyerAddress: { street: buyer.address, city: "Harare" },
      },
    });
    const errs = r.response.validationErrors ?? [];
    save(c.key, { receipt: r.receipt, receiptID: r.response.receiptID, validationErrors: errs, qrData: r.qrData });
    console.log(`${c.key}: global no ${r.receipt.receiptGlobalNo}, validation errors ${errs.length ? JSON.stringify(errs) : "none"}`);
    if (errs.length) throw new Error(`${c.key} came back with validation errors; stopping before anything else is sent.`);
    results.push({
      key: c.key,
      title: c.title,
      customerRef: invoiceNo,
      currency: c.currency,
      standardRate: 15.5,
      supplier,
      buyer,
      lines: totals.lines,
      subtotal: totals.subtotal,
      totalVat: totals.totalVat,
      total: totals.total,
      status: "fiscalised",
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
console.log("EXEMPT LIVE RUN PASSED");
