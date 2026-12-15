"use client";

/**
 * A4 fiscal tax invoice laid out like the sample sent to ZIMRA (ZIMRA test-invoice mini app only).
 * Printed with the browser's Print dialog; everything outside #zt-sheet is hidden on paper.
 */
import { useEffect, useState } from "react";
import QRCode from "qrcode";

import { groupVerificationCode, lineVatText, money, type TestLine } from "@/lib/zimraTest/calc";

export interface SheetInvoice {
  customerRef: string;
  currency: string;
  standardRate: number;
  supplier: Record<string, string>;
  buyer: Record<string, string>;
  lines: { description: string; hsCode: string; quantity: number; unitPrice: number; category: string; taxPercent: number | null; net: number; vat: number }[];
  subtotal: number;
  totalVat: number;
  total: number;
  status: string;
  /** Default: a fiscal tax invoice. A credit or debit note prints the referred-invoice block and its reason. */
  kind?: "invoice" | "credit" | "debit";
  original?: { invoiceNo: string | number; customerRef: string; deviceSerial: string; date: string };
  reason?: string;
  result?: {
    qrData?: string;
    verificationCode?: string;
    fiscalDayNo?: number;
    receiptGlobalNo?: number;
    deviceId?: number;
    deviceSerialNumber?: string;
    deviceSerial?: string;
    receiptDate?: string;
  };
}

const HR = { borderTop: "2px solid #000", margin: 0 } as const;
const cell = { border: "1px solid #d4d4d4", padding: "5px 6px", textAlign: "center" as const };

export default function TestInvoiceSheet({ inv, qrDataUrl }: { inv: SheetInvoice; qrDataUrl?: string }) {
  const r = inv.result ?? {};
  const fiscalised = inv.status === "fiscalised" && !!r.qrData;
  const [qrState, setQr] = useState("");
  const qr = qrDataUrl ?? qrState;
  useEffect(() => {
    if (!r.qrData || qrDataUrl) return;
    QRCode.toDataURL(r.qrData, { errorCorrectionLevel: "M", width: 220, margin: 0 }).then(setQr).catch(() => setQr(""));
  }, [r.qrData, qrDataUrl]);

  const s = inv.supplier;
  const b = inv.buyer;
  const date = (r.receiptDate ?? "").slice(0, 10);
  const lines = inv.lines as unknown as TestLine[];
  const credit = inv.kind === "credit";
  const debit = inv.kind === "debit";
  const note = credit || debit;

  return (
    <>
      <style>{`
        @media print {
          body * { visibility: hidden !important; }
          #zt-sheet, #zt-sheet * { visibility: visible !important; }
          #zt-sheet { position: absolute; left: 0; top: 0; width: 210mm; box-shadow: none !important; margin: 0 !important; }
          @page { size: A4; margin: 0; }
        }
      `}</style>
      <div
        id="zt-sheet"
        className="mx-auto bg-white text-black shadow-md"
        style={{ width: "210mm", minHeight: "297mm", padding: "12mm 11mm", fontFamily: "Arial, Helvetica, sans-serif", fontSize: 12, position: "relative", boxSizing: "border-box" }}
      >
        {/* Header: logo, verification block, QR, supplier */}
        <div style={{ display: "flex", alignItems: "flex-start", gap: 12 }}>
          <div style={{ width: 80, height: 125, background: "#eee", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", fontSize: 10, fontWeight: 700, textAlign: "center" }}>
            <div style={{ width: 26, height: 26, borderRadius: "50%", background: "#000", marginBottom: 4 }} />
            COMPANY<br />LOGO
          </div>
          <div style={{ flex: 1, textAlign: "right", lineHeight: 1.45, paddingTop: 6 }}>
            {fiscalised ? (
              <>
                <div>Verification Code</div>
                <div>{groupVerificationCode(r.verificationCode ?? "")}</div>
                <div>You can verify manually at</div>
                <div>https://fdmstest.zimra.co.zw</div>
              </>
            ) : (
              <div style={{ color: "#b91c1c", fontWeight: 700 }}>NOT FISCALISED ({inv.status})</div>
            )}
          </div>
          <div style={{ width: 118, height: 118, marginTop: 6 }}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            {qr ? <img src={qr} alt="ZIMRA QR" width={118} height={118} /> : null}
          </div>
          <div style={{ width: 200, lineHeight: 1.45 }}>
            <div style={{ fontWeight: 700 }}>Supplier Details</div>
            {s.legalName ? <div>{s.legalName} t/a</div> : null}
            <div>{s.name}</div>
            <div>{s.address}</div>
            <div>{s.email}</div>
            <div>{s.phone}</div>
            <div style={{ display: "flex", gap: 24 }}><span>TIN:</span><span>{s.tin}</span></div>
            <div style={{ display: "flex", gap: 18 }}><span>VAT :</span><span>{s.vatNumber}</span></div>
          </div>
        </div>

        <div style={{ textAlign: "center", fontWeight: 700, fontSize: 18, margin: "6px 0 0 -40px" }}>{credit ? "CREDIT NOTE" : debit ? "DEBIT NOTE" : "FISCAL TAX INVOICE"}</div>

        {/* Buyer */}
        <div style={{ marginTop: 6, lineHeight: 1.45 }}>
          <div style={{ fontWeight: 700 }}>Buyer Details</div>
          <div>{b.name}</div>
          <div>{b.tradeName || b.name}</div>
          <div>{b.address}</div>
          <div style={{ display: "flex", gap: 28 }}>
            <span>TIN: {b.tin}</span>
            <span>VAT: {b.vatNumber}</span>
            <span>{b.email}</span>
            {b.phone ? <span>{b.phone}</span> : null}
          </div>
        </div>

        {/* Invoice meta */}
        <hr style={{ ...HR, marginTop: 4 }} />
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", rowGap: 6, padding: "8px 0", lineHeight: 1.4 }}>
          <div>Invoice No: {r.receiptGlobalNo ?? ""}</div>
          <div>Fiscal day No: {r.fiscalDayNo ?? ""}</div>
          <div>Customer reference No: &nbsp; {inv.customerRef}</div>
          <div>Date: <span style={{ marginLeft: 30 }}>{date}</span></div>
          <div>Device serial No: &nbsp; {r.deviceSerialNumber ?? r.deviceSerial ?? ""}</div>
          <div>Fiscal device ID: &nbsp; {r.deviceId ?? ""}</div>
        </div>
        <hr style={HR} />

        {note && inv.original && (
          <div style={{ padding: "4px 0 8px" }}>
            <div style={{ textAlign: "center", fontWeight: 700 }}>{debit ? "DEBITED INVOICE" : "CREDITED INVOICE"}</div>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", rowGap: 6, paddingTop: 8, lineHeight: 1.4 }}>
              <div>Invoice No: {inv.original.invoiceNo}</div>
              <div>Date: &nbsp;{inv.original.date}</div>
              <div>Customer reference No: &nbsp; {inv.original.customerRef}</div>
              <div />
              <div>Device serial No: &nbsp; {inv.original.deviceSerial}</div>
            </div>
            <hr style={{ ...HR, marginTop: 10 }} />
          </div>
        )}

        {/* Lines */}
        <table style={{ width: "100%", borderCollapse: "collapse", marginTop: 38 }}>
          <thead>
            <tr>
              {["Code", "HSCode", "Description", "Qty", "Price", "VAT", "Total  (excl.)"].map((h) => (
                <th key={h} style={{ ...cell, fontWeight: 400, padding: "7px 6px" }}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {lines.map((l, i) => (
              <tr key={i}>
                <td style={cell}>{note ? "" : "---"}</td>
                <td style={cell}>{l.hsCode}</td>
                <td style={cell}>{l.description}</td>
                <td style={cell}>{l.quantity.toFixed(2)}</td>
                <td style={cell}>{money(l.unitPrice)}</td>
                <td style={cell}>{lineVatText(l)}</td>
                <td style={cell}>{money(l.net)}</td>
              </tr>
            ))}
          </tbody>
        </table>

        {/* Footer: bank details and totals, pinned to the bottom of the page */}
        <div style={{ position: "absolute", left: "11mm", right: "11mm", bottom: "12mm", display: "flex", alignItems: "flex-end", gap: 30 }}>
          <div style={{ width: 230, lineHeight: 1.5 }}>
            <div style={{ textAlign: "center", fontWeight: 700, textDecoration: "underline", marginLeft: 40 }}>Bank Details</div>
            {[0, 1, 2, 3].map((i) => (
              <div key={i} style={{ display: "flex", justifyContent: "space-between", padding: "0 40px 0 0" }}>
                <span>N/A</span>
                <span>N/A</span>
              </div>
            ))}
            {note && inv.reason ? <div>{inv.reason}</div> : null}
          </div>
          <div style={{ flex: 1, borderTop: "2px solid #000", borderBottom: "2px solid #000", padding: "14px 6px 22px", lineHeight: 1.6, fontWeight: 700 }}>
            <Row a={`SubTotal ${inv.currency}`} v={money(inv.subtotal)} />
            {inv.totalVat > 0 && <Row a={`Total ${inv.standardRate}% VAT`} v={money(inv.totalVat)} />}
            <Row a={`Invoice Total, ${inv.currency}`} v={money(inv.total)} />
          </div>
        </div>
      </div>
    </>
  );
}

function Row({ a, v }: { a: string; v: string }) {
  return (
    <div style={{ display: "flex", justifyContent: "space-between" }}>
      <span>{a}</span>
      <span>{v}</span>
    </div>
  );
}
