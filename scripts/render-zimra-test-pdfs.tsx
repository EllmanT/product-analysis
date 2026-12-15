// Turns a results.json from fiscal-service/scripts/exempt-live.ts into A4 PDFs (one per case) with a working QR.
//   npx tsx scripts/render-zimra-test-pdfs.tsx <results.json> <output folder>
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import QRCode from "qrcode";
import { chromium } from "playwright-core";

import TestInvoiceSheet, { type SheetInvoice } from "../components/zimra-test/TestInvoiceSheet";

const [resultsPath, outDir] = process.argv.slice(2);
if (!resultsPath || !outDir) {
  console.error("Usage: npx tsx scripts/render-zimra-test-pdfs.tsx <results.json> <output folder>");
  process.exit(2);
}
mkdirSync(outDir, { recursive: true });

const results = JSON.parse(readFileSync(resultsPath, "utf8")) as (SheetInvoice & { key: string; title: string })[];
async function main() {
  const browser = await chromium.launch();
  try {
    for (const r of results) {
      const qr = await QRCode.toDataURL(r.result!.qrData!, { errorCorrectionLevel: "M", width: 400, margin: 0 });
      const body = renderToStaticMarkup(createElement(TestInvoiceSheet, { inv: r, qrDataUrl: qr }));
      const html = `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;background:#fff}</style></head><body>${body}</body></html>`;
      const page = await browser.newPage();
      await page.setContent(html);
      const file = join(outDir, `${r.key}.pdf`);
      await page.pdf({ path: file, format: "A4", printBackground: true, margin: { top: "0", right: "0", bottom: "0", left: "0" } });
      await page.close();
      writeFileSync(join(outDir, `${r.key}.qr.txt`), `${r.result!.qrData}\n`);
      console.log(`${file}  <- ${r.title ?? r.key}`);
    }
  } finally {
    await browser.close();
  }
}
main().catch((e) => { console.error(e); process.exit(1); });
