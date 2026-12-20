/**
 * FISCAL_BACKEND=service: keeping the app's device records in step with the fiscal service, and choosing which
 * device is the central one. The service holds the certificate and key it signs with; the app keeps the device's
 * name, its branches and the service's id for it.
 */
import { Types } from "mongoose";

import FiscalDevice from "@/database/fiscalDevice.model";
import PosSale from "@/database/posSale.model";
import {
  FiscalServiceRefused,
  engineStatus,
  fiscalBackend,
  getReceipt,
  getServiceDevice,
  listServiceDevices,
  registerServiceDevice,
  replaceServiceCertificate,
  serviceDeviceStatus,
  setServiceSchedule,
  type ServiceDevice,
  type ServiceSchedule,
} from "@/lib/fiscal/client";
import dbConnect from "@/lib/mongoose";
import { DeviceConfigError, getCentralDeviceId, getFiscalDeviceSafe, resolveServiceDeviceId, saveDeviceIdentity, setCentralDeviceId } from "@/lib/services/fiscalDevice.service";

async function load(id: string) {
  await dbConnect();
  const doc = Types.ObjectId.isValid(id) ? await FiscalDevice.findById(id) : null;
  if (!doc) throw new DeviceConfigError("Fiscal device not found");
  return doc;
}

async function remember(id: string, svc: ServiceDevice): Promise<void> {
  await saveDeviceIdentity(id, String(svc.deviceId), svc.serialNumber);
  await FiscalDevice.updateOne({ _id: id }, { $set: { serviceDeviceId: svc.id } });
}

/**
 * Give the service this device's certificate and key. The service checks them with ZIMRA before it stores
 * anything, so a certificate ZIMRA refuses is refused here with ZIMRA's reason and nothing is saved.
 * Safe to repeat: a device the service already holds is updated, never added twice.
 */
export async function pushCertificateToService(id: string, certificatePem: string, privateKeyPem: string): Promise<ServiceDevice> {
  const doc = await load(id);
  let svc: ServiceDevice;
  const known = doc.serviceDeviceId?.trim();
  if (known && (await getServiceDevice(known))) {
    svc = await replaceServiceCertificate(known, certificatePem, privateKeyPem);
  } else {
    try {
      svc = await registerServiceDevice({ name: doc.name, certificatePem, privateKeyPem, environment: doc.zimraUseProductionUrl ? "production" : "test" });
    } catch (e) {
      // "Device N is already registered": a retry after a half-finished earlier attempt, or the same device on another record.
      const n = e instanceof FiscalServiceRefused && e.status === 409 ? /Device (\d+) is already registered/.exec(e.message)?.[1] : undefined;
      const existing = n ? (await listServiceDevices()).find((d) => String(d.deviceId) === n) : undefined;
      if (!existing) throw e;
      const owner = await FiscalDevice.findOne({ serviceDeviceId: existing.id, _id: { $ne: doc._id } }).select("name");
      if (owner) throw new DeviceConfigError(`Device ${n} is already added as "${owner.name}".`);
      svc = await replaceServiceCertificate(existing.id, certificatePem, privateKeyPem);
    }
  }
  await remember(id, svc);
  await syncSchedulesToService().catch(() => undefined); // a device new to this service has no schedule yet
  return svc;
}

/** The "check the connection" step for a service device: ZIMRA must answer GetStatus for it, using its certificate. */
export async function verifyDeviceViaService(id: string) {
  const doc = await load(id);
  const sid = doc.serviceDeviceId?.trim();
  if (!sid) throw new DeviceConfigError("This device has no certificate yet. Add its certificate first.");
  const svc = await getServiceDevice(sid);
  if (!svc) throw new DeviceConfigError("The fiscal service does not know this device. Add its certificate again.");
  const status = await serviceDeviceStatus(sid);
  await remember(id, svc);
  return { config: status, device: (await getFiscalDeviceSafe(id))! };
}

/** The switch is blocked by the current central device, and the administrator may choose to switch anyway. */
export class CentralBusyError extends DeviceConfigError {}

export interface CentralSwitchResult {
  /** Waiting sales that will now be sent through the new device. */
  moved: number;
  /** Documents only the old device could have sent: set aside for review, never sent automatically. */
  parked: string[];
  warnings: string[];
}

const WAITING = ["PENDING", "SUBMITTING", "UNFISCALISED", "UNKNOWN"];
/** Matches posSale.service: a SUBMITTING claim older than this belongs to a request that died. */
const IN_FLIGHT_MS = 90_000;

const waitingOnCentral = () => ({
  $or: [{ fiscalDeviceKey: "central" }, { fiscalDeviceKey: { $exists: false } }, { fiscalDeviceKey: null }],
  isTest: { $ne: true },
  status: { $in: WAITING },
});

/**
 * Sort the sales waiting on the old central device into those that can safely go to another device (the old one never
 * gave their number a receipt) and those that cannot (it did, or they are credit notes, which must go to the device
 * that signed the original). Throws when the old device cannot be asked: guessing could fiscalise a sale twice.
 */
async function sortWaiting(oldServiceDeviceId: string) {
  const sales = await PosSale.find(waitingOnCentral()).select("invoiceNumber provisionalNumber kind status submittingAt").lean<
    { _id: Types.ObjectId; invoiceNumber?: string; provisionalNumber?: string; kind?: string; status: string; submittingAt?: Date }[]
  >();
  if (sales.some((s) => s.status === "SUBMITTING" && s.submittingAt && Date.now() - s.submittingAt.getTime() < IN_FLIGHT_MS)) {
    throw new DeviceConfigError("A sale is being sent to the current device right now. Try again in two minutes.");
  }
  const movable: Types.ObjectId[] = [];
  const stuck: { id: Types.ObjectId; ref: string; why: string }[] = [];
  for (const s of sales) {
    const ref = s.invoiceNumber ?? s.provisionalNumber ?? String(s._id);
    if (s.kind === "CREDIT_NOTE") {
      stuck.push({ id: s._id, ref, why: "A credit note can only be sent by the device that signed the original invoice." });
      continue;
    }
    const held = s.invoiceNumber ? await getReceipt(oldServiceDeviceId, s.invoiceNumber) : null;
    if (held && held.status !== "rejected") stuck.push({ id: s._id, ref, why: "The previous central device already numbered this receipt. Check it on ZIMRA before issuing it again." });
    else movable.push(s._id);
  }
  return { movable, stuck };
}

/**
 * Make a device the central one. Normally refused unless the current central device is clean: its fiscal day closed,
 * nothing unsent and no sale waiting. `force` is for a current device that can no longer be used (certificate revoked
 * or expired): see sortWaiting for what moves to the new device.
 */
export async function setCentralDevice(id: string | null, opts: { force?: boolean } = {}): Promise<CentralSwitchResult> {
  await dbConnect();
  const result: CentralSwitchResult = { moved: 0, parked: [], warnings: [] };
  const currentId = await getCentralDeviceId();
  if (id && id === currentId) return result;

  if (id) {
    const next = await load(id);
    if (!next.active) throw new DeviceConfigError("That device is switched off");
    if (!next.serviceDeviceId?.trim()) throw new DeviceConfigError("Add this device's certificate before making it central");
  }

  // Anything to protect only exists when a central device is already working.
  let current: string | null = null;
  try {
    current = await resolveServiceDeviceId("central");
  } catch {
    current = null;
  }
  if (current && !(opts.force && id)) {
    const waiting = await PosSale.countDocuments(waitingOnCentral());
    if (waiting > 0) throw new CentralBusyError(`${waiting} sale(s) are still waiting for a fiscal receipt on the current central device. Let them go through first.`);
    const e = await engineStatus(current);
    if (e.dayOpen) throw new CentralBusyError("The current central device still has a fiscal day open. Close it first (Fiscal day), then switch.");
    if (e.unsent > 0) throw new CentralBusyError(`The current central device still has ${e.unsent} receipt(s) to send to ZIMRA.`);
  }

  if (current && opts.force && id) {
    const e = await engineStatus(current);
    if (e.dayOpen) result.warnings.push("The old device still has a fiscal day open. Close it on the ZIMRA portal.");
    if (e.unsent > 0) result.warnings.push(`The old device still holds ${e.unsent} receipt(s) not yet sent to ZIMRA.`);
    const { movable, stuck } = await sortWaiting(current);
    for (const s of stuck) {
      await PosSale.updateOne({ _id: s.id }, { $set: { status: "FAILED", needsReview: true, reviewNote: s.why, lastError: s.why }, $unset: { submittingAt: "" } });
      result.parked.push(s.ref);
    }
    await PosSale.updateMany(
      { _id: { $in: movable }, status: { $in: WAITING } },
      { $set: { status: "UNFISCALISED", lastError: "The central device was changed; waiting to be sent through the new one." }, $unset: { submittingAt: "" } }
    );
    result.moved = movable.length;
  }

  await setCentralDeviceId(id);
  return result;
}

// ---------------------------------------------------------------------------
// The fiscal day schedule. With FISCAL_BACKEND=service the fiscal service opens and closes the days, so it must hold
// the schedule the admin set here. A day left open is the one failure that needs ZIMRA's own staff to undo, so this
// is pushed on every change and checked again every minute (a restored or replaced service database loses it).
// ---------------------------------------------------------------------------

type ScheduleFields = {
  autoScheduleEnabled?: boolean;
  autoOpenEnabled?: boolean;
  autoCloseEnabled?: boolean;
  openTime?: string;
  closeTime?: string;
  timezone?: string;
  openWeekdays?: number[];
  closeWeekdays?: number[];
};

const everyDay = (d?: number[]) => (d && d.length < 7 ? [...d].sort((a, b) => a - b) : []);

/** The service's schedule for a device, from the settings of the device (or of the central device). */
export function serviceScheduleFrom(src: ScheduleFields, deviceActive: boolean): ServiceSchedule {
  const autoOpen = src.autoOpenEnabled === true;
  const autoClose = src.autoCloseEnabled === true;
  return {
    enabled: deviceActive && src.autoScheduleEnabled === true && (autoOpen || autoClose),
    autoOpen,
    autoClose,
    openTime: src.openTime?.trim() || "00:05",
    closeTime: src.closeTime?.trim() || "00:00",
    timezone: src.timezone?.trim() || "Africa/Harare",
    weekdays: everyDay(src.openWeekdays),
    closeWeekdays: everyDay(src.closeWeekdays),
  };
}

const sameSchedule = (a: ServiceSchedule | undefined, b: ServiceSchedule) =>
  !!a &&
  a.enabled === b.enabled &&
  (a.autoOpen !== false) === b.autoOpen &&
  (a.autoClose !== false) === b.autoClose &&
  a.openTime === b.openTime &&
  a.closeTime === b.closeTime &&
  a.timezone === b.timezone &&
  JSON.stringify(everyDay(a.weekdays)) === JSON.stringify(b.weekdays) &&
  JSON.stringify(everyDay(a.closeWeekdays ?? a.weekdays)) === JSON.stringify(b.closeWeekdays);

/**
 * Make the service's schedule for every device match the settings on its device record here (the central device too:
 * with the service its schedule lives on the device an admin made central). Only differences are sent. Never throws.
 */
export async function syncSchedulesToService(): Promise<{ pushed: string[]; errors: string[] }> {
  const out = { pushed: [] as string[], errors: [] as string[] };
  await dbConnect();
  const devices = await FiscalDevice.find({ serviceDeviceId: { $exists: true, $nin: [null, ""] } });
  let known: ServiceDevice[];
  try {
    known = await listServiceDevices();
  } catch (e) {
    out.errors.push(`The fiscal service could not be asked: ${e instanceof Error ? e.message : String(e)}`);
    return out;
  }
  for (const d of devices) {
    const sid = String(d.serviceDeviceId);
    const svc = known.find((k) => k.id === sid);
    if (!svc) continue; // not in this service (a device that was never moved here): nothing to schedule
    const want = serviceScheduleFrom(d as unknown as ScheduleFields, d.active !== false);
    if (sameSchedule(svc.schedule, want)) continue;
    try {
      await setServiceSchedule(sid, want);
      out.pushed.push(d.name);
    } catch (e) {
      out.errors.push(`${d.name}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return out;
}

/** The same, for the places that change a device: only when the fiscal service is in use, and never a failure for the caller. */
export async function syncSchedulesIfService(): Promise<void> {
  if (fiscalBackend() !== "service") return;
  await syncSchedulesToService().catch(() => undefined);
}
