import { NextResponse } from "next/server";

import { refuseUnlessScheduler } from "@/lib/auth/scheduler";
import { pullServiceAlerts } from "@/lib/fiscal/serviceAlerts.service";
import { runFiscalQueues } from "@/lib/fiscal/issue";

/** A fiscal receipt can queue behind other branches at the device; allow time for that. */
export const maxDuration = 60;

/**
 * Retries unfiscalised POS sales and shop invoices that are waiting for ZIMRA (whatever day they were sold),
 * and reconciles sales whose outcome is unknown. Call every minute; the fiscal service does (see lib/auth/scheduler.ts).
 */
export async function GET(request: Request) {
  const refused = refuseUnlessScheduler(request);
  if (refused) return refused;

  try {
    const { pos, shop } = await runFiscalQueues();
    const alerts = await pullServiceAlerts();
    return NextResponse.json({ success: true, ...pos, shop, alerts });
  } catch (error) {
    const message = error instanceof Error ? error.message : "POS queue failed";
    return NextResponse.json({ success: false, message }, { status: 500 });
  }
}
