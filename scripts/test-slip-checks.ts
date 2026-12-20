// Proves the slip checker used by central-device-stress.ts passes a correct slip and FAILS a wrong one (no ZIMRA needed).
//   npx tsx scripts/test-slip-checks.ts
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EvidenceRenderer } from "./evidence/receipt-evidence";
import { checkSlip } from "./evidence/slip-checks";
import { slipBodyHtml } from "../lib/pos/slip";

const A = { companyName: "Test Co", branchName: "Alpha Branch", address: "1 Alpha Road", phone: "+263111", email: "a@x.example", tin: "100", vatNumber: "200", footerLines: ["Alpha footer"] };
const B = { companyName: "Test Co", branchName: "Beta Branch", address: "2 Beta Road", phone: "+263222", email: "b@x.example", tin: "100", vatNumber: "200", footerLines: ["Beta footer"] };
const line = (d: string, q: number, p: number) => ({ taxCode: "A", description: d, quantity: q, unitPrice: p, taxPercent: 15.5, vatAmount: +(q * p * 15.5 / 115.5).toFixed(2), lineTotalExcl: +(q * p * 100 / 115.5).toFixed(2), lineTotalIncl: +(q * p).toFixed(2) });
const lines = [line("Café & Crème 'X'", 2, 3.5), line("Bolt 6\" x 1/2\"", 1, 10)];
const sale = { status: "PENDING", currency: "USD", paymentMethod: "CASH", lines, subtotalExclTax: 14.72, totalVat: 2.28, totalAmount: 17, provisionalNumber: "A1X0-P-0001", soldAt: new Date(), buyer: { registerName: "Mrs T. Moyo" } };

let failures = 0;
const expect = (ok: boolean, label: string) => { console.log(`${ok ? "PASS" : "FAIL"}  ${label}`); if (!ok) failures++; };
async function main() {
const dir = mkdtempSync(join(tmpdir(), "slipcheck-"));
const r = new EvidenceRenderer();
const good = await checkSlip(r, { file: join(dir, "good.pdf"), sale: sale as never, branch: A, otherBranches: [B], lookup: false, expectedTotal: 17 });
expect(good.ok, `a correct provisional slip passes (${good.checks.filter((c) => !c.ok).map((c) => c.name).join("; ")})`);
const wrong = await checkSlip(r, { file: join(dir, "wrong.pdf"), sale: sale as never, branch: A, printedBranch: B, otherBranches: [B], lookup: false });
expect(!wrong.ok, "a slip that prints another branch's details is caught");
const mixed = await checkSlip(r, { file: join(dir, "mixed.pdf"), sale: sale as never, branch: A, printedBranch: { ...A, address: "2 Beta Road" }, otherBranches: [B], lookup: false });
expect(!mixed.ok, "a slip that shows another branch's address is caught");
const badTotal = await checkSlip(r, { file: join(dir, "bad.pdf"), sale: { ...sale, totalAmount: 18 } as never, branch: A, otherBranches: [B], lookup: false, expectedTotal: 17 });
expect(!badTotal.ok, "a wrong total is caught");

// Layout of a fiscal slip: the order and labels of the Epson report (EpsonSlipamanat-latest 29-10-26), QR last.
{
  const fiscalSale = { ...sale, status: "FISCALISED", invoiceNumber: "HJS0-0001", fiscal: { verificationCode: "C272-E7BD-4633-F29E", verificationLink: "https://fdms.zimra.co.zw", fiscalDayNo: 21, receiptGlobalNo: "1272", deviceId: "49439", receiptDate: "2026-12-20T09:00:00" } };
  const footer = ["Thank you for your business", "Please Call Again", "Shop online &", "win instant prizes", "www.amanat.biz", "www.amanatelectrical.com"];
  const html = slipBodyHtml(fiscalSale as never, { ...A, footerLines: footer }, { qrDataUrl: "data:image/png;base64,AAAA" });
  const order = ["FISCAL TAX INVOICE", "Alpha Branch", "1 Alpha Road", "a@x.example", "VAT Number:", "TIN Number:", "Customer reference:", "Device ID:", "Invoice No:", "Fiscal Day:", "Customer Name:", "Customer TIN:", "Customer VAT:", "Customer Email:", "Customer Tel:", "Customer Address:", "Date:", "Description", "Total(incl)", "VAT 15.50%:", "Total:", "Currency:", "VAT%", "Net Amt", "Thank you for your business", "www.amanatelectrical.com", "You can verify manually at", "Verification Code", "C272-E7BD-4633-F29E", "<img class=\"qr\""];
  const at = order.map((t) => html.indexOf(t));
  expect(at.every((i) => i >= 0) && at.every((v, i) => i === 0 || v > at[i - 1]), `a fiscal slip lists its parts in the Epson order, QR code last (${order.filter((t, i) => at[i] < 0 || (i > 0 && at[i] < at[i - 1])).join("; ")})`);
  expect(!html.includes("Tel: ") && html.includes("Shop online &amp;") && html.includes("win instant prizes"), "the phone number has no prefix and the footer lines print as configured");
  expect(!html.includes("Payment") && !html.includes("Serial No"), "an invoice slip carries no payment row and no serial number (credit notes carry the serial)");
}
await r.stop();
console.log(failures ? `${failures} FAILED` : "All checks passed");
process.exit(failures ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
