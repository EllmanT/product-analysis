/**
 * Checks on one printed till slip (80 mm PDF). Test tooling only.
 *
 * Given the sale as stored, the branch profile it must show, and every OTHER branch's profile (which must NOT appear),
 * it renders the slip, reads the PDF back and verifies: one page, the right branch details and no other branch's,
 * the buyer, every line and total, the invoice number, and for a fiscal slip the verification code, device, QR and
 * (optionally) ZIMRA's own verification page.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import { money, qty, type SlipBranch, type SlipSale } from "../../lib/pos/slip";
import { EvidenceRenderer, lookupZimra, parseQrUrl, pdfPageCount, pdfText, qrCodesInPdf, sameVerificationCode, type Check } from "./receipt-evidence";

/** Compare without spacing: the PDF text layer may split or join words differently from the HTML. */
const squash = (s: string) => s.replace(/\s+/g, "").toLowerCase();

export interface SlipCheckInput {
  file: string;
  sale: SlipSale;
  /** What the slip MUST show (from the scenario). */
  branch: SlipBranch;
  /** What the app has stored for the sale's branch, i.e. what really gets printed. Defaults to `branch`. */
  printedBranch?: SlipBranch;
  otherBranches: SlipBranch[];
  gatewayQrUrl?: string;
  /** Net unit prices as the cashier entered them and whether the branch is tax-inclusive: for an independent total. */
  expectedTotal?: number;
  lookup?: boolean;
  lookupTries?: number;
  lookupWaitMs?: number;
}

export async function checkSlip(r: EvidenceRenderer, input: SlipCheckInput): Promise<{ checks: Check[]; ok: boolean; lookupState?: string; qr?: string | null }> {
  const { sale, branch } = input;
  const checks: Check[] = [];
  const add = (name: string, ok: boolean, detail?: string, level: "fail" | "warn" = "fail") => checks.push({ name, ok, detail, level });
  const fiscal = sale.status === "FISCALISED" && !!sale.fiscal?.verificationCode;
  const credit = sale.kind === "CREDIT_NOTE";

  const pdf = await r.slipPdf(sale, input.printedBranch ?? branch, { qrUrl: input.gatewayQrUrl });
  mkdirSync(dirname(input.file), { recursive: true });
  writeFileSync(input.file, pdf);
  const pages = await pdfPageCount(pdf);
  add("slip is one page", pages === 1, `${pages} pages`);
  const text = squash(await pdfText(pdf));
  const has = (needle: string | undefined | null) => !needle || text.includes(squash(needle));

  // Branch details: all of this branch's, none of the others'.
  for (const [label, v] of [["company", branch.companyName], ["branch name", branch.branchName], ["address", branch.address], ["phone", branch.phone], ["email", branch.email], ["TIN", branch.tin], ["VAT number", branch.vatNumber]] as const) {
    if (v) add(`slip shows this branch's ${label} (${v})`, has(v));
  }
  for (const f of branch.footerLines ?? []) add(`slip shows the footer line "${f}"`, has(f));
  for (const o of input.otherBranches) {
    for (const [label, v] of [["name", o.branchName], ["address", o.address], ["phone", o.phone], ["email", o.email]] as const) {
      if (v && v !== (branch as Record<string, unknown>)[label === "name" ? "branchName" : label]) add(`slip does not show another branch's ${label} (${v})`, !has(v));
    }
    for (const f of o.footerLines ?? []) if (!(branch.footerLines ?? []).includes(f)) add(`slip does not show another branch's footer "${f}"`, !has(f));
  }

  // Document identity.
  const number = fiscal ? sale.invoiceNumber : sale.provisionalNumber ?? sale.invoiceNumber;
  if (number) add(`slip shows the number ${number}`, has(number));
  add("slip shows the right title", has(credit ? (fiscal ? "FISCAL CREDIT NOTE" : "PROVISIONAL CREDIT NOTE") : fiscal ? "FISCAL TAX INVOICE" : "PROVISIONAL RECEIPT"));
  add("slip shows the currency", has(sale.currency));

  // Buyer.
  const b = sale.buyer ?? {};
  if (b.registerName) {
    add("slip shows the buyer's name", has(b.registerName));
    if (b.tin) add("slip shows the buyer's TIN", has(b.tin));
    if (b.vatNumber) add("slip shows the buyer's VAT number", has(b.vatNumber));
    if (b.address) add("slip shows the buyer's address", has(b.address));
  } else add("slip says CASH SALE when there is no buyer", has("CASH SALE"));

  // Lines and totals.
  for (const l of sale.lines) {
    add(`slip shows line "${l.description.slice(0, 40)}"`, has(l.description));
    add(`slip shows the line figures ${qty(l.quantity)} x ${money(l.unitPrice)}, VAT ${money(l.vatAmount)}, total ${money(l.lineTotalIncl)}`, has(qty(l.quantity)) && has(money(l.unitPrice)) && has(money(l.vatAmount)) && has(money(l.lineTotalIncl)));
  }
  add(`slip shows the total ${money(sale.totalAmount)}`, has(money(sale.totalAmount)));
  const sumIncl = sale.lines.reduce((t, l) => t + l.lineTotalIncl, 0);
  add("total equals the sum of the lines", Math.abs(sumIncl - sale.totalAmount) < 0.015 + 0.001 * sale.lines.length, `${sumIncl.toFixed(2)} vs ${sale.totalAmount}`);
  add("net + VAT equals the total", Math.abs(sale.subtotalExclTax + sale.totalVat - sale.totalAmount) < 0.015, `${sale.subtotalExclTax} + ${sale.totalVat} vs ${sale.totalAmount}`);
  if (input.expectedTotal !== undefined) add("total equals an independent recomputation from the cashier's prices", Math.abs(input.expectedTotal - Math.abs(sale.totalAmount)) < 0.015 + 0.002 * sale.lines.length, `${input.expectedTotal.toFixed(2)} vs ${sale.totalAmount}`);

  let lookupState: string | undefined;
  let decoded: string | null | undefined;
  const qrs = await qrCodesInPdf(pdf);
  if (!fiscal) {
    add("provisional slip carries no QR code", qrs.texts.length === 0);
    add("provisional slip says it is not a fiscal tax invoice", /notafiscal(taxinvoice|creditnote)/.test(text));
  } else {
    const f = sale.fiscal!;
    add("slip shows the verification code", has(f.verificationCode));
    add("slip shows the device id", has(f.deviceId));
    // The Epson layout prints the device serial number on credit notes only.
    if (credit && f.deviceSerialNumber) add("credit note shows the device serial number", has(f.deviceSerialNumber));
    if (f.receiptGlobalNo) add("slip shows the receipt number", has(String(f.receiptGlobalNo)));
    decoded = qrs.texts[0] ?? null;
    add("QR code can be read from the slip", !!decoded);
    add("QR equals the gateway's QR", decoded === input.gatewayQrUrl, `${decoded} vs ${input.gatewayQrUrl}`);
    const parts = parseQrUrl(decoded ?? input.gatewayQrUrl ?? "");
    add("QR has the expected structure", !!parts);
    if (parts) {
      if (f.deviceId) add("QR device id equals the receipt's device", parts.deviceId === Number(f.deviceId), `${parts.deviceId} vs ${f.deviceId}`);
      if (f.receiptGlobalNo) add("QR receipt number equals the receipt's number", parts.globalNo === Number(f.receiptGlobalNo), `${parts.globalNo} vs ${f.receiptGlobalNo}`);
      if (f.receiptDate) add("QR date equals the receipt date", f.receiptDate.slice(0, 10) === parts.receiptDate, `${parts.receiptDate} vs ${f.receiptDate}`);
      add("printed verification code equals the QR's", sameVerificationCode(f.verificationCode, parts.codeHex));
    }
    if (input.lookup !== false && input.gatewayQrUrl) {
      const lk = await lookupZimra(input.gatewayQrUrl, { tries: input.lookupTries, waitMs: input.lookupWaitMs });
      lookupState = lk.state;
      add("ZIMRA's verification page says the invoice is valid", lk.state === "valid", `${lk.state} after ${lk.attempts} attempt(s)${lk.detail ? `: ${lk.detail}` : ""}`, lk.state === "not-found" || lk.state === "not-yet-received" ? "warn" : "fail");
      if (lk.state === "valid") {
        if (lk.total !== undefined) add("ZIMRA's total equals the slip total", Math.abs(Math.abs(lk.total) - Math.abs(sale.totalAmount)) < 0.005, `${lk.total} vs ${sale.totalAmount}`);
        if (lk.currency) add("ZIMRA's currency equals the slip currency", lk.currency.toUpperCase() === sale.currency.toUpperCase(), `${lk.currency} vs ${sale.currency}`);
      }
    }
  }
  return { checks, ok: checks.every((c) => c.ok || c.level === "warn"), lookupState, qr: decoded };
}
