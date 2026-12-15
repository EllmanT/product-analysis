// ZIMRA test-invoice mini app: calculation, request shape and printed text. Run: npm run test:zimra-test
import assert from "node:assert/strict";

import { buildTestServiceRequest, computeTestInvoice, groupVerificationCode, lineVatText } from "../lib/zimraTest/calc";

const lines = [
  { description: "TEST VATABLE", quantity: 5, unitPrice: 10, category: "standard" as const },
  { description: "TEST NON VATABLE", quantity: 5, unitPrice: 10, category: "zero" as const },
  { description: "TEST EXEMPT", quantity: 5, unitPrice: 10, category: "exempt" as const },
];
const t = computeTestInvoice(lines, 15.5);

// Same figures as the sample invoice ZIMRA saw.
assert.equal(t.subtotal, 150);
assert.equal(t.totalVat, 7.75);
assert.equal(t.total, 157.75);
assert.deepEqual(t.lines.map((l) => l.taxPercent), [15.5, 0, null]);
assert.deepEqual(t.lines.map(lineVatText), ["7.750", "0.000", "EX"]);

// Exempt goes to ZIMRA as no percent at all, zero-rated as 0.
const req = buildTestServiceRequest({ invoiceNo: "20261116100000", currency: "USD", lines: t.lines, total: t.total });
assert.deepEqual(req.lines.map((l) => l.taxPercent), [15.5, 0, null]);
assert.equal(req.taxInclusive, false);
assert.equal(req.printForm, "InvoiceA4");
assert.equal(req.payments[0].amount, "157.75");
assert.equal(req.buyer, undefined);

// VAT once per rate, not per line: three 0.10 lines at 15.5% must be 0.05 total, not 3 x round(0.0155).
const many = computeTestInvoice(Array.from({ length: 3 }, () => ({ description: "x", quantity: 1, unitPrice: 0.1, category: "standard" as const })), 15.5);
assert.equal(many.totalVat, 0.05);

// No standard line: no VAT row at all.
assert.equal(computeTestInvoice([lines[2]], 15.5).vatByRate.length, 0);

assert.equal(groupVerificationCode("482BCE076C8F37FB"), "482B-CE07-6C8F-37FB");
console.log("All checks passed");
