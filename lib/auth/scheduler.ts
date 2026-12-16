import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";

/**
 * Who may run the per-minute jobs: an external scheduler holding CRON_SECRET, or the fiscal service, which already
 * shares FISCAL_SERVICE_TOKEN with this app and calls the jobs itself (fiscal-service/src/app-tick.ts).
 */
export function refuseUnlessScheduler(request: Request): NextResponse | null {
  const secrets = [process.env.CRON_SECRET, process.env.FISCAL_SERVICE_TOKEN]
    .map((s) => s?.trim())
    .filter((s): s is string => !!s);
  if (!secrets.length) {
    return NextResponse.json({ success: false, message: "CRON_SECRET is not configured" }, { status: 503 });
  }
  const given = Buffer.from(request.headers.get("authorization") ?? "");
  const ok = secrets.some((s) => {
    const want = Buffer.from(`Bearer ${s}`);
    return want.length === given.length && timingSafeEqual(want, given);
  });
  return ok ? null : NextResponse.json({ success: false, message: "Unauthorized" }, { status: 401 });
}
