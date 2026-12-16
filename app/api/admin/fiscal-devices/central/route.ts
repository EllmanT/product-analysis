import { NextResponse } from "next/server";
import { z } from "zod";

import { auth } from "@/auth";
import { requirePermission } from "@/lib/auth/role";
import { fiscalBackend } from "@/lib/fiscal/client";
import { deviceError } from "@/lib/fiscalDeviceApi";
import { CentralBusyError, setCentralDevice } from "@/lib/services/fiscalServiceDevices.service";

const bodySchema = z.object({
  deviceId: z.string().regex(/^[a-f0-9]{24}$/).nullable(),
  /** The current central device can no longer be used: switch even though it is not clean. */
  force: z.boolean().optional(),
});

/** Admin: choose which device is the central one (shop invoices and branches without their own device). Service back end only. */
export async function POST(request: Request) {
  try {
    const denied = requirePermission(await auth(), "/fiscal-devices");
    if (denied) return denied;
    if (fiscalBackend() !== "service") {
      return NextResponse.json({ success: false, message: "Choosing the central device needs the fiscal service (FISCAL_BACKEND=service)." }, { status: 409 });
    }
    const parsed = bodySchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ success: false, message: "Choose a device" }, { status: 400 });
    const result = await setCentralDevice(parsed.data.deviceId, { force: parsed.data.force });
    return NextResponse.json({ success: true, data: result });
  } catch (error) {
    if (error instanceof CentralBusyError) {
      return NextResponse.json({ success: false, code: "CENTRAL_BUSY", message: error.message }, { status: 409 });
    }
    return deviceError(error, "Could not change the central device");
  }
}
