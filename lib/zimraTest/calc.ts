/**
 * ZIMRA test-invoice mini app (self-contained; nothing in the core till/shop uses this).
 *
 * Pure calculation, request building and the text printed on the sheet. The layout copies the sample invoice
 * ZIMRA was sent for the exempt-item tests (tax-exclusive prices, one VAT figure per line, one VAT total per rate).
 */

export type TaxCategory = "standard" | "zero" | "exempt";

export interface TestLineInput {
  description: string;
  hsCode?: string;
  quantity: number;
  unitPrice: number;
  category: TaxCategory;
}

export interface TestLine extends TestLineInput {
  /** Tax percent sent to ZIMRA: the standard rate, 0 for zero-rated, null for exempt. */
  taxPercent: number | null;
  net: number;
  vat: number;
}

export interface TestTotals {
  lines: TestLine[];
  subtotal: number;
  /** VAT per rate, e.g. [{ percent: 15.5, vat: 7.75 }]. Exempt and zero-rated carry no VAT and are not listed. */
  vatByRate: { percent: number; vat: number }[];
  totalVat: number;
  total: number;
}

/** What an exempt line shows in the VAT column. the sample showed 0.000, which looked the same as zero-rated, so it reads EX (change here only). */
export const EXEMPT_VAT_TEXT = "EX";

export const DEFAULT_HS_CODE = "99001000";

const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const r3 = (n: number) => Math.round((n + Number.EPSILON) * 1000) / 1000;

export function computeTestInvoice(inputs: TestLineInput[], standardRate: number): TestTotals {
  const lines: TestLine[] = inputs.map((l) => {
    const taxPercent = l.category === "standard" ? standardRate : l.category === "zero" ? 0 : null;
    const net = r2(l.quantity * l.unitPrice);
    return { ...l, taxPercent, net, vat: l.category === "standard" ? r3((net * standardRate) / 100) : 0 };
  });
  const subtotal = r2(lines.reduce((s, l) => s + l.net, 0));
  // VAT once per rate, from the summed net, not per line (ZIMRA RCPT026/027).
  const vatByRate: { percent: number; vat: number }[] = [];
  const standardNet = r2(lines.filter((l) => l.category === "standard").reduce((s, l) => s + l.net, 0));
  if (standardNet > 0) vatByRate.push({ percent: standardRate, vat: r2((standardNet * standardRate) / 100) });
  const totalVat = r2(vatByRate.reduce((s, v) => s + v.vat, 0));
  return { lines, subtotal, vatByRate, totalVat, total: r2(subtotal + totalVat) };
}

/** The text in a line's VAT column. */
export function lineVatText(l: TestLine): string {
  return l.category === "exempt" ? EXEMPT_VAT_TEXT : l.vat.toFixed(3);
}

export interface TestParty {
  name: string;
  tradeName?: string;
  tin?: string;
  vatNumber?: string;
  address?: string;
  email?: string;
  phone?: string;
}

/** The request for the fiscal service. Prices are tax exclusive, as on the sample. */
/** The shape the fiscal service takes (same fields as ServiceReceiptRequest in lib/fiscal/client.ts; kept local so this file has no imports). */
export interface TestServiceRequest {
  invoiceNo: string;
  receiptType: "FiscalInvoice";
  currency: string;
  taxInclusive: boolean;
  printForm: "Receipt48" | "InvoiceA4";
  lines: { name: string; unitPrice: string; quantity: number; taxPercent: number | null; hsCode: string }[];
  payments: { moneyType: string; amount: string }[];
  buyer?: Record<string, unknown>;
  meta: Record<string, string>;
}

export function buildTestServiceRequest(args: {
  invoiceNo: string;
  currency: string;
  lines: TestLine[];
  total: number;
  buyer?: TestParty;
}): TestServiceRequest {
  const b = args.buyer;
  const named = !!b && Object.values(b).some((v) => typeof v === "string" && v.trim());
  return {
    invoiceNo: args.invoiceNo,
    receiptType: "FiscalInvoice",
    currency: args.currency,
    taxInclusive: false,
    // This mini app prints A4 invoices, so say so to ZIMRA instead of the default till-slip form.
    printForm: "InvoiceA4",
    lines: args.lines.map((l) => ({
      name: l.description,
      unitPrice: l.unitPrice.toFixed(2),
      quantity: l.quantity,
      taxPercent: l.taxPercent,
      hsCode: l.hsCode?.trim() || DEFAULT_HS_CODE,
    })),
    payments: [{ moneyType: "Cash", amount: args.total.toFixed(2) }],
    ...(named
      ? {
          buyer: {
            buyerRegisterName: b!.name,
            buyerTradeName: b!.tradeName || b!.name,
            vatNumber: b!.vatNumber,
            buyerTIN: b!.tin,
            buyerContacts: { phoneNo: b!.phone, email: b!.email },
            buyerAddress: { street: b!.address },
          },
        }
      : {}),
    meta: {},
  };
}

/** "482BCE076C8F37FB" -> "482B-CE07-6C8F-37FB" */
export function groupVerificationCode(code: string): string {
  const c = (code ?? "").replace(/-/g, "").toUpperCase();
  return c.length === 16 ? c.match(/.{4}/g)!.join("-") : (code ?? "");
}

export const money = (n: number) => n.toFixed(2);
