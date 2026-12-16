import { NextResponse } from "next/server";

import { refuseUnlessScheduler } from "@/lib/auth/scheduler";
import { runFiscalScheduleTick } from "@/lib/services/fiscalSchedule.service";

/** A fiscal receipt can queue behind other branches at the device; allow time for that. */
export const maxDuration = 60;

/**
 * Call every minute; the fiscal service does (see lib/auth/scheduler.ts).
 */
export async function GET(request: Request) {
  const refused = refuseUnlessScheduler(request);
  if (refused) return refused;

  try {
    const result = await runFiscalScheduleTick();
    return NextResponse.json({ success: true, ...result });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Cron failed";
    return NextResponse.json({ success: false, message }, { status: 500 });
  }
}
