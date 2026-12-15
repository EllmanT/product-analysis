import { NextResponse } from "next/server";
import { Types } from "mongoose";

import { auth } from "@/auth";
import ZimraTestInvoice from "@/database/zimraTestInvoice.model";
import { requirePermission } from "@/lib/auth/role";
import dbConnect from "@/lib/mongoose";

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const session = await auth();
  const denied = requirePermission(session, "/zimra-test");
  if (denied) return denied;
  const { id } = await ctx.params;
  if (!Types.ObjectId.isValid(id)) return NextResponse.json({ success: false, message: "Not found" }, { status: 404 });
  await dbConnect();
  const doc = await ZimraTestInvoice.findById(id).lean();
  if (!doc) return NextResponse.json({ success: false, message: "Not found" }, { status: 404 });
  return NextResponse.json({ success: true, data: JSON.parse(JSON.stringify(doc)) });
}
