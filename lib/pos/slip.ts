/**
 * 80mm till slip. One pure function so the browser print and the emailed copy are identical.
 * Layout follows the desktop app's "EpsonSlip - new-shop-online" report, with the client
 * specific text and the hard-coded 15.50% moved into branch settings / the sale itself.
 */

export interface SlipBranch {
  companyName?: string;
  branchName?: string;
  address?: string;
  phone?: string;
  email?: string;
  tin?: string;
  vatNumber?: string;
  logoUrl?: string;
  footerLines?: string[];
}

export interface SlipLine {
  /** ZIMRA tax code of the line (A, B, ...). */
  taxCode?: string;
  description: string;
  quantity: number;
  unitPrice: number;
  taxPercent: number;
  vatAmount: number;
  lineTotalExcl: number;
  lineTotalIncl: number;
}

export interface SlipSale {
  /** "CREDIT_NOTE" prints as a credit note (negative amounts) that refers to the original invoice. */
  kind?: string;
  originalNumber?: string;
  creditReason?: string;
  status: string;
  currency: string;
  paymentMethod: string;
  lines: SlipLine[];
  subtotalExclTax: number;
  totalVat: number;
  totalAmount: number;
  buyer?: {
    registerName?: string;
    tradeName?: string;
    tin?: string;
    vatNumber?: string;
    address?: string;
    city?: string;
    phone?: string;
    email?: string;
  };
  invoiceNumber?: string;
  provisionalNumber?: string;
  soldAt: string | Date;
  fiscal?: {
    verificationCode?: string;
    verificationLink?: string;
    qrCodeUrl?: string;
    fiscalDayNo?: number | null;
    receiptGlobalNo?: string;
    /** Receipt number within the fiscal day. */
    receiptCounter?: number | null;
    deviceId?: string;
    deviceSerialNumber?: string;
    receiptDate?: string;
  };
}

const TZ = "Africa/Harare";

export const esc = (s: unknown) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export const money = (n: number) =>
  Number(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export const qty = (n: number) => (Number.isInteger(n) ? String(n) : String(Number(n.toFixed(3))));

export function formatDate(d: string | Date): string {
  const date = typeof d === "string" ? new Date(d) : d;
  if (Number.isNaN(date.getTime())) return String(d);
  const p = new Intl.DateTimeFormat("en-GB", {
    timeZone: TZ,
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).formatToParts(date);
  const g = (t: string) => p.find((x) => x.type === t)?.value ?? "";
  return `${g("day")}-${g("month")}-${g("year")} ${g("hour")}:${g("minute")}:${g("second")}`;
}

/** The device returns a local timestamp without a zone ("2026-10-03T12:57:04"); show it as given. */
export function formatDeviceDate(s: string): string {
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}:\d{2}:\d{2})/);
  return m ? `${m[3]}-${m[2]}-${m[1]} ${m[4]}` : s;
}

export function isFiscalSlip(sale: SlipSale): boolean {
  return sale.status === "FISCALISED" && !!sale.fiscal?.verificationCode;
}

/** One "Label: value" line. The label column is fixed so every value starts at the same place, as on the Epson slip. */
const kv = (k: string, v: string | number | null | undefined) =>
  `<div class="kv"><span>${esc(k)}</span><span class="v">${esc(v ?? "")}</span></div>`;

/** The default footer when a branch has none of its own. */
const DEFAULT_FOOTER = ["Thank you for your business"];

/**
 * The slip content without the surrounding document (used inside the email too).
 * Order, labels and sizes follow "EpsonSlipamanat-latest 29-10-26 - new.rdlc": heading, branch block, VAT and TIN,
 * the document references, the customer, the lines, the totals, the VAT table, then the footer, the verification
 * block and the QR code last.
 */
export function slipBodyHtml(
  sale: SlipSale,
  branch: SlipBranch,
  opts: { qrDataUrl?: string; duplicate?: boolean; test?: boolean } = {}
): string {
  const fiscal = isFiscalSlip(sale);
  const credit = sale.kind === "CREDIT_NOTE";
  const f = sale.fiscal ?? {};
  const b = sale.buyer ?? {};
  const title = credit
    ? fiscal
      ? "FISCAL CREDIT NOTE"
      : "PROVISIONAL CREDIT NOTE"
    : fiscal
      ? "FISCAL TAX INVOICE"
      : "PROVISIONAL RECEIPT";

  const vatGroups = new Map<number, { net: number; vat: number; gross: number }>();
  for (const l of sale.lines) {
    const g = vatGroups.get(l.taxPercent) ?? { net: 0, vat: 0, gross: 0 };
    g.net += l.lineTotalExcl;
    g.vat += l.vatAmount;
    g.gross += l.lineTotalIncl;
    vatGroups.set(l.taxPercent, g);
  }

  const items = sale.lines
    .map(
      (l) => `
      <div class="item">
        <div class="name">${esc(l.description)}</div>
        <div class="cols"><span></span><span>${esc(qty(l.quantity))}</span><span>${esc(money(l.unitPrice))}</span><span>${esc(money(l.vatAmount))}</span><span>${esc(money(l.lineTotalIncl))}</span></div>
      </div>`
    )
    .join("");

  const groups = [...vatGroups.entries()];
  const vatTotals = groups.map(([pct, g]) => kv(`VAT ${pct.toFixed(2)}%:`, money(g.vat))).join("");
  const vatRows = groups
    .map(([pct, g]) => `<div class="vcols"><span>${esc(pct.toFixed(2))}</span><span>${esc(money(g.net))}</span><span>${esc(money(g.vat))}</span><span>${esc(money(g.gross))}</span></div>`)
    .join("");

  const footer = (branch.footerLines?.length ? branch.footerLines : DEFAULT_FOOTER).map((l) => `<div>${esc(l) || "&nbsp;"}</div>`).join("");
  const customerRef = (fiscal ? sale.invoiceNumber : sale.provisionalNumber) ?? "";

  return `
  <div class="slip">
    ${opts.test ? `<div class="warn">*** TEST PRINT: NOT A RECEIPT ***</div>` : ""}
    ${opts.duplicate ? `<div class="dup">DUPLICATE COPY</div>` : ""}
    ${branch.logoUrl ? `<img class="logo" src="${esc(branch.logoUrl)}" alt="" />` : ""}
    <div class="title">${title}</div>
    ${
      fiscal
        ? ""
        : credit
          ? `<div class="warn">NOT A FISCAL CREDIT NOTE<br/>A fiscal credit note will follow</div>`
          : `<div class="warn">NOT A FISCAL TAX INVOICE<br/>A fiscal invoice will follow</div>`
    }
    <div class="co">
      ${branch.companyName ? `<div>${esc(branch.companyName)}</div>` : ""}
      ${branch.branchName ? `<div>${esc(branch.branchName)}</div>` : ""}
      ${branch.address ? `<div>${esc(branch.address)}</div>` : ""}
      ${branch.email ? `<div>${esc(branch.email)}</div>` : ""}
      ${branch.phone ? `<div>${esc(branch.phone)}</div>` : ""}
    </div>
    <div class="block">
      ${kv("VAT Number:", branch.vatNumber)}
      ${kv("TIN Number:", branch.tin)}
    </div>
    <div class="block">
      ${kv("Customer reference:", customerRef)}
      ${fiscal ? kv("Device ID:", f.deviceId) : ""}
      ${fiscal ? kv(credit ? "Credit Note No:" : "Invoice No:", f.receiptGlobalNo) : ""}
      ${fiscal && f.fiscalDayNo != null ? kv("Fiscal Day:", f.fiscalDayNo) : ""}
      ${kv("Customer Name:", b.registerName || "CASH SALE")}
      ${kv("Customer TIN:", b.tin)}
      ${kv("Customer VAT:", b.vatNumber)}
      ${kv("Customer Email:", b.email)}
      ${kv("Customer Tel:", b.phone)}
      ${kv("Customer Address:", [b.address, b.city].filter(Boolean).join(", "))}
      ${kv("Date:", fiscal && f.receiptDate ? formatDeviceDate(f.receiptDate) : formatDate(sale.soldAt))}
    </div>
    <hr/>
    ${
      credit
        ? `<div class="credit">
      <div class="credit-h">Credit note for invoice</div>
      <div>Invoice No: ${esc(sale.originalNumber ?? "")}</div>
      ${sale.creditReason ? `<div>Reason: ${esc(sale.creditReason)}</div>` : ""}
      ${fiscal && f.deviceSerialNumber ? `<div>Serial No: ${esc(f.deviceSerialNumber)}</div>` : ""}
    </div><hr class="solid"/>`
        : ""
    }
    <div class="cols head"><span>Description</span><span>Qty</span><span>Price</span><span>VAT</span><span>Total(incl)</span></div>
    ${items}
    <div class="block">
      ${vatTotals}
      ${kv("Total:", money(sale.totalAmount))}
      ${kv("Currency:", sale.currency)}
    </div>
    <hr/>
    <div class="vcols vhead"><span>VAT%</span><span>Net Amt</span><span>VAT</span><span>Amount</span></div>
    ${vatRows}
    <div class="foot">
      ${footer}
      ${
        fiscal
          ? `<div class="gap"></div>
      <div>You can verify manually at</div>
      <div class="link">${esc(f.verificationLink)}</div>
      <div>Verification Code</div>
      <div class="code">${esc(f.verificationCode)}</div>
      ${opts.qrDataUrl ? `<img class="qr" src="${opts.qrDataUrl}" alt="QR" />` : ""}`
          : ""
      }
    </div>
  </div>`;
}

export const SLIP_CSS = `
  @page { size: 80mm auto; margin: 0; }
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; background: #fff; color: #000; }
  body { font-family: Arial, Helvetica, sans-serif; font-size: 9.9pt; line-height: 1.3; }
  .slip { width: 72mm; margin: 0 auto; padding: 3mm 0 6mm; }
  .logo { display: block; max-width: 40mm; max-height: 18mm; margin: 0 auto 2mm; }
  .title { text-align: center; font-weight: 700; font-size: 12.6pt; margin: 1mm 0 2mm; }
  .warn { text-align: center; font-weight: 700; font-size: 8.1pt; border: 1px solid #000; padding: 1mm; margin: 1mm 0 2mm; }
  .dup { text-align: center; font-weight: 700; font-size: 8.1pt; letter-spacing: .12em; margin-bottom: 1mm; }
  .co { text-align: center; margin-bottom: 2mm; }
  .block { margin: 1mm 0; }
  .kv { display: grid; grid-template-columns: 35mm 1fr; column-gap: 1mm; }
  .kv .v { word-break: break-all; }
  hr { border: 0; border-top: 1px dashed #000; margin: 1.5mm 0; }
  hr.solid { border-top-style: solid; }
  .credit { font-size: 6.3pt; margin: 1mm 0; }
  .credit-h { font-weight: 700; text-align: center; }
  .cols { display: grid; grid-template-columns: 16mm 10mm 15mm 13mm 18mm; }
  .cols.head { font-size: 8.1pt; margin-top: 1mm; }
  .item { margin: 1.5mm 0; }
  .item .name { word-break: break-word; }
  .vcols { display: grid; grid-template-columns: 14mm 20mm 17mm 21mm; }
  .vcols span { text-align: left; }
  .vhead { margin-top: 1mm; }
  .foot { text-align: center; font-size: 6.5pt; line-height: 1.7; margin-top: 3mm; }
  .foot .gap { height: 2mm; }
  .foot .link { word-break: break-all; }
  .foot .code { font-size: 6.5pt; }
  .qr { display: block; width: 30mm; height: 30mm; margin: 0 auto; image-rendering: pixelated; }
`;

/** A full printable document. */
export function slipDocumentHtml(
  sale: SlipSale,
  branch: SlipBranch,
  opts: { qrDataUrl?: string; duplicate?: boolean; test?: boolean } = {}
): string {
  return `<!doctype html><html><head><meta charset="utf-8"/><title>${esc(
    sale.invoiceNumber ?? sale.provisionalNumber ?? "Receipt"
  )}</title><style>${SLIP_CSS}</style></head><body>${slipBodyHtml(sale, branch, opts)}</body></html>`;
}
