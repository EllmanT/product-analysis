import { NextResponse } from "next/server";
import { z } from "zod";

import { auth } from "@/auth";
import ZimraTestInvoice from "@/database/zimraTestInvoice.model";
import { requirePermission } from "@/lib/auth/role";
import { engineStatus, listServiceDevices, openDay, submitReceipt, FiscalServiceUnavailable } from "@/lib/fiscal/client";
import dbConnect from "@/lib/mongoose";
import { buildTestServiceRequest, computeTestInvoice } from "@/lib/zimraTest/calc";

/** ZIMRA test-invoice mini app. Admin only (see ADMIN_ONLY_PAGES) and TEST devices only. */
const KEY = "/zimra-test";

const party = z.object({
  name: z.string().trim().default(""),
  tradeName: z.string().trim().optional(),
  tin: z.string().trim().optional(),
  vatNumber: z.string().trim().optional(),
  address: z.string().trim().optional(),
  email: z.string().trim().optional(),
  phone: z.string().trim().optional(),
});

const Body = z.object({
  serviceDeviceId: z.string().min(1),
  currency: z.enum(["USD", "ZWG"]).default("USD"),
  standardRate: z.number().min(0).max(100),
  supplier: party,
  buyer: party,
  lines: z
    .array(
      z.object({
        description: z.string().trim().min(1),
        hsCode: z.string().trim().optional(),
        quantity: z.number().positive(),
        unitPrice: z.number().min(0),
        category: z.enum(["standard", "zero", "exempt"]),
      })
    )
    .min(1)
    .max(40),
});

function stamp(d = new Date()) {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

export async function GET() {
  const session = await auth();
  const denied = requirePermission(session, KEY);
  if (denied) return denied;
  await dbConnect();
  let devices: { id: string; name: string; deviceId: number; serialNumber: string; taxPayerName?: string }[] = [];
  let deviceError: string | undefined;
  try {
    devices = (await listServiceDevices()).filter((d) => d.environment === "test" && d.active);
  } catch (e) {
    deviceError = e instanceof Error ? e.message : String(e);
  }
  const invoices = await ZimraTestInvoice.find().sort({ createdAt: -1 }).limit(50).select("customerRef status total currency createdAt error").lean();
  return NextResponse.json({ success: true, data: { devices, deviceError, invoices } });
}

export async function POST(request: Request) {
  const session = await auth();
  const denied = requirePermission(session, KEY);
  if (denied) return denied;

  const parsed = Body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ success: false, message: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") }, { status: 422 });
  }
  const b = parsed.data;
  const buyerNamed = Object.values(b.buyer).some((v) => typeof v === "string" && v.trim());
  if (buyerNamed && !b.buyer.email?.trim() && !b.buyer.phone?.trim()) {
    return NextResponse.json({ success: false, message: "A buyer on a fiscal invoice needs an email address or a phone number." }, { status: 422 });
  }

  await dbConnect();
  try {
    // Test devices only: never send these sheets to a live device.
    const device = (await listServiceDevices()).find((d) => d.id === b.serviceDeviceId);
    if (!device || device.environment !== "test") {
      return NextResponse.json({ success: false, message: "Choose a ZIMRA TEST device. Live devices are never used here." }, { status: 422 });
    }

    const totals = computeTestInvoice(b.lines, b.standardRate);
    const customerRef = stamp();
    const req = buildTestServiceRequest({ invoiceNo: customerRef, currency: b.currency, lines: totals.lines, total: totals.total, buyer: buyerNamed ? b.buyer : undefined });

    const status = await engineStatus(b.serviceDeviceId);
    if (!status.dayOpen) {
      const opened = await openDay(b.serviceDeviceId);
      if (opened.success === false) {
        return NextResponse.json({ success: false, message: opened.message || "The fiscal day could not be opened on this device." }, { status: 409 });
      }
    }

    const result = await submitReceipt(b.serviceDeviceId, req);
    const doc = await ZimraTestInvoice.create({
      customerRef,
      serviceDeviceId: b.serviceDeviceId,
      currency: b.currency,
      standardRate: b.standardRate,
      supplier: b.supplier,
      buyer: b.buyer,
      lines: totals.lines.map((l) => ({ description: l.description, hsCode: l.hsCode ?? "", quantity: l.quantity, unitPrice: l.unitPrice, category: l.category, taxPercent: l.taxPercent, net: l.net, vat: l.vat })),
      subtotal: totals.subtotal,
      totalVat: totals.totalVat,
      total: totals.total,
      status: result.status,
      result: { ...result, deviceName: device.name, deviceSerial: device.serialNumber },
      error: result.status === "rejected" ? [result.reason, ...(result.problems ?? []).map((p) => `${p.code}: ${p.message}`)].filter(Boolean).join(" | ") : undefined,
      createdBy: session?.user?.email ?? undefined,
    });
    return NextResponse.json({ success: true, data: { id: String(doc._id), status: result.status, error: doc.error } });
  } catch (e) {
    const message = e instanceof FiscalServiceUnavailable ? `The fiscal service could not be reached: ${e.message}` : e instanceof Error ? e.message : String(e);
    return NextResponse.json({ success: false, message }, { status: 502 });
  }
}
