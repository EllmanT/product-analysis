/**
 * Central-device stress run: several branches and many tills all fiscalising through ONE ZIMRA TEST device, the way
 * production will start. The REAL app code (createPosSale, fiscalisePosSale, runPosQueue, issueCreditNote,
 * closeFiscalDayWithReport) sells through the REAL fiscal service into a REAL ZIMRA test device. A switchable fault
 * layer sits between the service and ZIMRA so outages and lost replies can be staged on demand.
 *
 *   npx tsx scripts/central-device-stress.ts --certs=<folder with certificates_<id>/> --scenario=<json> [--no-lookup] [--yes]
 *
 * Without --yes it only probes the device (read-only). The device must be FiscalDayClosed and clean: the run opens
 * a day, sells, and closes it. Output: test-evidence/central-<time>/ with summary.md, index.csv, events.log, and
 * slips/<Branch>/NNN_<invoice>.pdf (the 80 mm slip the customer is handed) plus provisional-slips/.
 *
 * Phases (each one is a named step in the summary):
 *   P1 sequential, one till at a time, every invoice shape      P5 credit notes
 *   P2 simultaneous bursts from every branch                    P6 flaky ZIMRA: replies and requests lost
 *   P3 trickle: sales arriving at irregular gaps                P7 ZIMRA down + offline tills + service restart
 *   P4 offline tills and online tills trading together          P8 recovery, then a final burst
 *   P9 day close, Z-report, device left closed                  P10 every slip rendered, read back and checked
 */
import * as dotenv from "dotenv";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import path, { join, resolve } from "node:path";

dotenv.config({ path: path.join(process.cwd(), ".env.local") });

const MONGO = process.env.OFFLINE_MONGODB_URI || "mongodb://localhost:27017/";
process.env.MONGO_DB_NAME = "pos_central_stress_tmp";
process.env.MONGODB_URI = MONGO;
process.env.OFFLINE_MONGODB_URI = MONGO;
(process.env as Record<string, string>).NODE_ENV = "test";
process.env.FISCAL_ENCRYPTION_KEY = randomBytes(32).toString("base64");
delete process.env.ZIMRA_API_URL;
delete process.env.ZIMRA_VD_EMAIL;
delete process.env.ZIMRA_VD_PASSWORD;
process.env.SMTP_HOST = "127.0.0.1"; // never email anyone from a stress run
process.env.SMTP_PORT = "9";
const TOKEN = "central-stress-token-0123456789abcdef";
process.env.FISCAL_BACKEND = "service";
process.env.FISCAL_SERVICE_TOKEN = TOKEN;
process.env.LOG_LEVEL = "error";

interface BranchSpec {
  name: string;
  tills: number;
  taxInclusive?: boolean;
  address: string;
  phone: string;
  email: string;
  footerLines: string[];
}
interface Scenario {
  name: string;
  seed?: number;
  zimraId: number;
  branches: BranchSpec[];
  phases: { sequential: number; bursts: number; burstSize: number; trickle: number; mixedOffline: number; mixedOnline: number; credits: number; flaky: number; outage: number; outageOffline: number; final: number };
  outageSeconds?: number;
}

const argv = process.argv.slice(2);
const flag = (n: string) => argv.find((a) => a.startsWith(`--${n}=`))?.split("=")[1];
const certsDir = flag("certs");
const scenarioFile = flag("scenario");
if (!certsDir || !scenarioFile) {
  console.error("Usage: npx tsx scripts/central-device-stress.ts --certs=<folder> --scenario=<json> [--no-lookup] [--yes]");
  process.exit(2);
}
const sc = JSON.parse(readFileSync(scenarioFile, "utf-8")) as Scenario;
const doLookup = !argv.includes("--no-lookup");
const go = argv.includes("--yes");

function rng(a: number) {
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rand = rng(sc.seed ?? 7);
const pick = <T>(xs: readonly T[]) => xs[Math.floor(rand() * xs.length)]!;
const between = (a: number, b: number) => a + Math.floor(rand() * (b - a + 1));
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const round2 = (n: number) => Math.round(n * 100) / 100;

interface Result { step: string; ok: boolean; label: string; detail?: string }
const results: Result[] = [];
let currentStep = "setup";
const check = (ok: boolean, label: string, detail?: string) => {
  results.push({ step: currentStep, ok, label, detail });
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${label}${!ok && detail ? `  -> ${detail.slice(0, 300)}` : ""}`);
};
const events: string[] = [];
const ev = (m: string) => {
  events.push(`${new Date().toISOString()} ${m}`);
  console.log(`  ..  ${m}`);
};
const step = (name: string, title: string) => {
  currentStep = name;
  console.log(`\n${name}  ${title}`);
  events.push(`${new Date().toISOString()} === ${name} ${title}`);
};

// ---- invoice shapes --------------------------------------------------------------------------------------------
const CATALOG: readonly (readonly [string, number])[] = [
  ["Bread", 1.5], ["Milk 1L", 2.2], ["Sugar 2kg", 3.4], ["Rice 5kg", 6.8], ["Cooking oil 2L", 4.75], ["Soap", 0.9],
  ["Maize meal 10kg", 9.99], ["Eggs tray of 30", 5.1], ["Tea bags 100s", 3.25], ["Salt 1kg", 0.65], ["Candles pack", 1.1], ["Washing powder 2kg", 7.45],
];
const AWKWARD: readonly (readonly [string, number])[] = [
  ["Café crème & sugar sachets 'Premium' 500g", 12.35],
  ['Bolt 6" x 1/2" (galvanised) - box of 100', 18.2],
  ["Extra long description for a very ordinary item that the shop keeps typing out in full on the invoice line so it wraps", 4.4],
  ["Item with a #hash, a / slash, 50% off tag and a semi-colon;", 2.05],
  ["Penny item", 0.01],
  ["Generator 5kVA (diesel) - installed", 2450],
  ["Pallet of bricks", 1899.99],
];
type Shape = "tiny" | "small" | "medium" | "large" | "huge" | "awkward" | "bulk";
const SHAPES: readonly Shape[] = ["tiny", "tiny", "small", "small", "small", "medium", "medium", "large", "awkward", "bulk"];
const BUYERS = [
  undefined,
  undefined,
  undefined,
  { registerName: "Example Traders (Pvt) Ltd", tin: "2000999888", email: "accounts@example.com", address: "5 Industrial Way", city: "Harare" },
  { registerName: "Mrs T. Moyo", tin: "2002345678", phone: "+263771000111", address: "12 Samora Machel Ave", city: "Bulawayo" },
  { registerName: "Sibanda & Sons Hardware", tin: "2001234567", vatNumber: "100123456", email: "orders@sibanda.example", address: "Plot 4, Lobengula Rd", city: "Gweru" },
] as const;

interface SaleMeta { id: string; branch: string; tillCode: string; shape: Shape; inclusive: boolean; lines: { description: string; quantity: number; unitPrice: number }[]; currency: "USD" | "ZWG"; phase: string }

async function main() {
  const { MongoClient } = await import("mongodb");
  const { DeviceRegistry } = await import("../fiscal-service/src/devices/registry.js");
  const { createGatewayVerifier } = await import("../fiscal-service/src/devices/gateway-verifier.js");
  const { EngineManager } = await import("../fiscal-service/src/engine/manager.js");
  const { SecretBox } = await import("../fiscal-service/src/security/secret-box.js");
  const { createApp } = await import("../fiscal-service/src/server.js");
  const { NodeTransport } = await import("../fiscal-service/src/node/transport.js");
  const { FdmsClient } = await import("../fiscal-service/src/core/transport.js");
  const { ChaoticTransport } = await import("../fiscal-service/src/testing/chaotic-transport.js");
  const { parseDeviceCertificate } = await import("../fiscal-service/src/devices/cert-info.js");
  const { EvidenceRenderer } = await import("./evidence/receipt-evidence");
  const { checkSlip } = await import("./evidence/slip-checks");

  // ---- the one central device ------------------------------------------------------------------------------------
  const dir = join(certsDir!, `certificates_${sc.zimraId}`);
  if (!existsSync(join(dir, "cert.crt"))) {
    console.error(`Missing certificate folder ${dir}`);
    process.exit(2);
  }
  const certificatePem = readFileSync(join(dir, "cert.crt"), "utf-8");
  const privateKeyPem = readFileSync(join(dir, "key.key"), "utf-8");
  const info = parseDeviceCertificate(certificatePem);
  const chaos = new ChaoticTransport(new NodeTransport({ certificatePem, privateKeyPem }), rand);
  const http = new FdmsClient({ deviceId: info.deviceId, serialNumber: info.serialNumber, modelName: "Server", modelVersion: "v1" }, new NodeTransport({ certificatePem, privateKeyPem }), { environment: "test" });
  const zimraStatus = async (): Promise<Record<string, any>> => {
    let last: unknown;
    for (let i = 0; i < 6; i++) {
      try {
        return await http.request<Record<string, any>>("GET", `/Device/v1/${info.deviceId}/GetStatus`);
      } catch (e) {
        last = e;
        await sleep(3_000 * (i + 1));
      }
    }
    throw last;
  };
  const st0 = await zimraStatus();
  const taxPayer = await http.request<Record<string, any>>("GET", `/Device/v1/${info.deviceId}/GetConfig`);
  const clean = st0["fiscalDayStatus"] === "FiscalDayClosed";
  console.log(`Device ${info.deviceId}: ${st0["fiscalDayStatus"]}, last day ${st0["lastFiscalDayNo"]}, last receipt ${st0["lastReceiptGlobalNo"]} -> ${clean ? "usable" : "NOT usable"}`);
  if (!clean) {
    console.error("\nThe device is not closed and clean. Close its day on the ZIMRA portal or use another device.");
    process.exit(1);
  }
  if (!go) {
    console.log("\nThe device is usable. Run again with --yes to start the stress run.");
    process.exit(0);
  }
  const startReceiptNo = Number(st0["lastReceiptGlobalNo"] ?? 0);

  const stamp = new Date().toISOString().replace("T", "_").replace(/[:.]/g, "-").slice(0, 19);
  const out = resolve("test-evidence", `central-${stamp}`);
  mkdirSync(join(out, "slips"), { recursive: true });
  mkdirSync(join(out, "provisional-slips"), { recursive: true });
  console.log(`\nEvidence folder: ${out}`);

  // ---- fiscal service (own database, real gateway, fault layer) ----------------------------------------------------
  const client = await new MongoClient(MONGO, { serverSelectionTimeoutMS: 3000 }).connect();
  const svcDb = client.db(`fiscal_central_${randomBytes(4).toString("hex")}`);
  const registry = new DeviceRegistry(svcDb, new SecretBox({ FISCAL_ENCRYPTION_KEY: randomBytes(32).toString("base64") }), createGatewayVerifier());
  await registry.init();
  const startService = async () => {
    const manager = new EngineManager({
      db: svcDb,
      registry,
      transportFor: () => chaos,
      options: { waitMs: 3_000, retryBaseMs: 500, retryMaxMs: 4_000, openGapMs: 4_000, onRed: "pause", drainTimeoutMs: 240_000, busyWaitMs: 90_000 },
      backgroundMs: 500,
      alert: (a) => ev(`ALERT ${a.kind} ${a.deviceKey}: ${a.message}`),
    });
    const server = createApp({ registry, manager, token: TOKEN });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    process.env.FISCAL_SERVICE_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    return { manager, server };
  };
  let svc = await startService();

  // ---- the app ---------------------------------------------------------------------------------------------------
  const { default: dbConnect } = await import("@/lib/mongoose");
  const { default: Branch } = await import("@/database/branch.model");
  const { default: PosSale } = await import("@/database/posSale.model");
  const { default: ExchangeRate } = await import("@/database/exchangeRate.model");
  const { default: FiscalSettings } = await import("@/database/fiscalSettings.model");
  const { default: FiscalDevice } = await import("@/database/fiscalDevice.model");
  const pos = await import("@/lib/services/posSale.service");
  const tillSvc = await import("@/lib/services/posTill.service");
  const ops = await import("@/lib/services/fiscalDayOps.service");
  const nums = await import("@/lib/services/posNumbering.service");

  const m = await dbConnect();
  await m.connection.dropDatabase();
  await FiscalSettings.create({ zimraApiUrl: "http://127.0.0.1:1", deviceId: "0", deviceSerialNumber: "NONE" });
  await ExchangeRate.create({ currency: "ZWG", rate: 26.5, effectiveDate: new Date(Date.now() - 86_400_000) });

  const sd = await registry.add({ tenantId: "company-1", name: "CENTRAL", certificatePem, privateKeyPem, environment: "test" });
  const serviceId = String((sd as { id?: string }).id);
  const appDev = await FiscalDevice.create({ name: "CENTRAL", active: true, serviceDeviceId: serviceId, deviceId: String(info.deviceId) });
  const appKey = String(appDev._id);
  const opened = await (await svc.manager.get(serviceId)).openDay();
  ev(`device ${info.deviceId}: day opened ${JSON.stringify(opened)}`);
  await sleep(5_000); // ZIMRA stamps the day-open time itself; wait before the first receipt

  // ---- branches and tills ----------------------------------------------------------------------------------------
  interface Till { branch: string; branchId: string; tillId: string; code: string; offline: boolean }
  const tills: Till[] = [];
  const profiles = new Map<string, import("../lib/pos/slip").SlipBranch>();
  const prefixes = new Map<string, string>();
  const storeId = new m.Types.ObjectId();
  // A device keeps every invoice number it was ever given and refuses a repeat as RCPT013 (a Red receipt that stops the
  // day closing). Counters start at 0001 in this throw-away database, so every run needs prefixes no earlier run used.
  const runTag = Math.floor(Date.now() / 1000).toString(36).slice(-2).toUpperCase();
  for (const [bi, b] of sc.branches.entries()) {
    const profile = { companyName: taxPayer["taxPayerName"], branchName: b.name, address: b.address, phone: b.phone, email: b.email, tin: taxPayer["taxPayerTIN"], vatNumber: taxPayer["vatNumber"], footerLines: b.footerLines };
    const prefix = `${b.name.slice(0, 1).toUpperCase()}${runTag}${bi % 10}`;
    const doc = await Branch.create({ name: b.name, storeId, location: b.name, pos: { enabled: true, invoicePrefix: prefix, taxPercent: 15.5, taxCode: "A", taxInclusive: b.taxInclusive !== false, defaultCurrency: "USD", fiscalDeviceId: appKey, receipt: profile } });
    profiles.set(b.name, profile);
    prefixes.set(b.name, prefix);
    for (const t of await tillSvc.setTillCount(String(doc._id), b.tills)) tills.push({ branch: b.name, branchId: String(doc._id), tillId: t.id, code: t.code, offline: false });
  }
  // Roughly a third of the tills are the offline kind (no link to the app while they sell).
  tills.forEach((t, i) => (t.offline = i % 3 === 2));
  const onlineTills = () => tills.filter((t) => !t.offline);
  const offlineTills = () => tills.filter((t) => t.offline);
  const cashier = String(new m.Types.ObjectId());
  const branchInclusive = new Map(sc.branches.map((b) => [b.name, b.taxInclusive !== false]));
  ev(`${sc.branches.length} branches, ${tills.length} tills (${offlineTills().length} offline-type) on device ${info.deviceId}`);

  // ---- invoice factory -------------------------------------------------------------------------------------------
  const metas = new Map<string, SaleMeta>();
  let counter = 0;
  function build(t: Till, forceShape?: Shape, forceCurrency?: "USD" | "ZWG") {
    const shape = forceShape ?? pick(SHAPES);
    const currency: "USD" | "ZWG" = forceCurrency ?? (rand() < 0.4 ? "ZWG" : "USD");
    const fx = currency === "ZWG" ? 26 : 1;
    const lines: { description: string; quantity: number; unitPrice: number }[] = [];
    const addLine = (cat: readonly (readonly [string, number])[], q?: number) => {
      const [description, price] = pick(cat);
      lines.push({ description, quantity: q ?? between(1, 4), unitPrice: round2(price * fx) });
    };
    if (shape === "tiny") addLine(CATALOG, 1);
    else if (shape === "small") for (let i = between(2, 4); i > 0; i--) addLine(CATALOG);
    else if (shape === "medium") for (let i = between(6, 12); i > 0; i--) addLine(CATALOG);
    else if (shape === "large") for (let i = between(20, 30); i > 0; i--) addLine(CATALOG);
    else if (shape === "huge") for (let i = 50; i > 0; i--) addLine(rand() < 0.2 ? AWKWARD : CATALOG);
    else if (shape === "awkward") for (let i = between(2, 5); i > 0; i--) addLine(AWKWARD, between(1, 3));
    else {
      addLine(CATALOG, between(100, 500)); // bulk: big quantities
      if (rand() < 0.5) lines.push({ description: "Fractional weight item (kg)", quantity: pick([0.5, 1.25, 2.375]), unitPrice: round2(3.3 * fx) });
    }
    const inclusive = branchInclusive.get(t.branch) !== false;
    return { shape, currency, lines, inclusive, input: { branchId: t.branchId, cashierId: cashier, tillId: t.tillId, idempotencyKey: `cs-${++counter}-${randomBytes(4).toString("hex")}`, currency, paymentMethod: pick(["CASH", "CARD"] as const), isTest: false, buyer: pick(BUYERS) as never, lines } };
  }
  const provisionalDir = (t: Till) => join(out, "provisional-slips", t.branch);
  const renderer = new EvidenceRenderer();
  await renderer.start();
  const provisionalChecks: { file: string; ok: boolean; failed: string[] }[] = [];
  const keepProvisional = async (t: Till, sale: Record<string, any>) => {
    const number = sale["provisionalNumber"] ?? String(sale["_id"]);
    const stored = (await Branch.findById(String(sale["branchId"])).lean<{ pos: { receipt: never } }>())!.pos.receipt;
    const r = await checkSlip(renderer, { file: join(provisionalDir(t), `${String(provisionalChecks.length + 1).padStart(3, "0")}_${number}.pdf`), sale: sale as never, branch: profiles.get(t.branch)!, printedBranch: stored, otherBranches: [...profiles.entries()].filter(([k]) => k !== t.branch).map(([, v]) => v), lookup: false });
    provisionalChecks.push({ file: number, ok: r.ok, failed: r.checks.filter((c) => !c.ok && c.level !== "warn").map((c) => c.name) });
  };

  const taken: { id: string; ms: number; phase: string; status: string }[] = [];
  /** A sale the way a till makes it: stored, then fiscalised. A slip that is still provisional is kept. */
  async function till_sale(t: Till, phase: string, opts: { shape?: Shape; currency?: "USD" | "ZWG"; offlineNumber?: string; soldAt?: Date; twice?: boolean } = {}) {
    const b = build(t, opts.shape, opts.currency);
    const t0 = Date.now();
    const extra = opts.offlineNumber ? { offline: true, provisionalNumber: opts.offlineNumber, soldAt: opts.soldAt } : {};
    const send = () => pos.createPosSale({ ...b.input, ...extra });
    const [created, dup] = opts.twice ? await Promise.all([send(), send()]) : [await send(), undefined];
    if (dup && String(dup._id) !== String(created._id)) ev(`DUPLICATE SALE ${b.input.idempotencyKey}`);
    metas.set(String(created._id), { id: String(created._id), branch: t.branch, tillCode: t.code, shape: b.shape, inclusive: b.inclusive, lines: b.lines, currency: b.currency, phase });
    const after = await pos.fiscalisePosSale(String(created._id), { reason: "till" });
    taken.push({ id: String(created._id), ms: Date.now() - t0, phase, status: after.status });
    if (after.status !== "FISCALISED") await keepProvisional(t, after.toObject() as never);
    return String(created._id);
  }
  /** Fire n sales at once from random tills (or the given list). */
  const burst = (n: number, phase: string, from: Till[] = onlineTills(), opts: { shape?: Shape; twiceRate?: number } = {}) =>
    Promise.all(Array.from({ length: n }, () => till_sale(pick(from), phase, { shape: opts.shape, twice: rand() < (opts.twiceRate ?? 0) })));

  const OPEN = ["PENDING", "SUBMITTING", "UNFISCALISED", "UNKNOWN"];
  const settle = async (label: string, maxMs = 300_000) => {
    const end = Date.now() + maxMs;
    for (;;) {
      await pos.runPosQueue(50, { deviceKey: appKey });
      const open = await PosSale.countDocuments({ status: { $in: OPEN } });
      if (open === 0) return true;
      if (Date.now() > end) {
        ev(`${label}: ${open} sale(s) still not fiscalised after ${maxMs / 1000}s`);
        return false;
      }
      await sleep(1_000);
    }
  };
  const fiscalisedCount = () => PosSale.countDocuments({ status: "FISCALISED" });
  const redSeen = () => events.some((e) => e.includes("RED_RECEIPT"));
  let expectedSales = 0;

  // ===========================================================================================================
  step("P1", `sequential: ${sc.phases.sequential} invoices, one till at a time, every invoice shape`);
  const shapeTour: Shape[] = ["tiny", "small", "medium", "large", "huge", "awkward", "bulk"];
  for (let i = 0; i < sc.phases.sequential; i++) await till_sale(onlineTills()[i % onlineTills().length]!, "sequential", { shape: i < shapeTour.length ? shapeTour[i] : undefined });
  expectedSales += sc.phases.sequential;
  // The till must refuse a customer the fiscal service would refuse later, before the customer leaves with a slip.
  const badBuyers = [
    { registerName: "Name Only", phone: "+263771000111" },
    { registerName: "Short TIN", tin: "12345", phone: "+263771000111" },
    { registerName: "Bad VAT", tin: "2000999888", vatNumber: "1234", phone: "+263771000111" },
    { registerName: "No Contact", tin: "2000999888" },
  ];
  let refused = 0;
  for (const bb of badBuyers) {
    const b0 = build(pick(onlineTills()), "tiny");
    try { await pos.createPosSale({ ...b0.input, buyer: bb as never }); } catch { refused++; }
  }
  check(refused === badBuyers.length, "the till refuses a customer ZIMRA would refuse (no TIN, short TIN, bad VAT number, no contact)", `${refused}/${badBuyers.length} refused`);
  await settle("P1");
  check(await fiscalisedCount() === expectedSales, `all ${expectedSales} invoices are fiscalised`, `${await fiscalisedCount()}`);
  check(!redSeen(), "no RED receipt");
  check(new Set([...metas.values()].map((x) => x.branch)).size >= Math.min(3, sc.branches.length), "several branches sold through the one device");

  step("P2", `simultaneous: ${sc.phases.bursts} bursts of ${sc.phases.burstSize} invoices at the same instant from every branch (some sent twice)`);
  for (let w = 0; w < sc.phases.bursts && !redSeen(); w++) {
    await burst(sc.phases.burstSize, "burst", onlineTills(), { twiceRate: 0.15 });
    expectedSales += sc.phases.burstSize;
    await settle(`P2 wave ${w + 1}`);
  }
  check(!events.some((e) => e.includes("DUPLICATE SALE")), "a sale sent twice at the same moment is stored once");
  check(await PosSale.countDocuments({}) === expectedSales, `exactly one record per sale (${expectedSales})`, `${await PosSale.countDocuments({})}`);
  check(await fiscalisedCount() === expectedSales, "every invoice from the bursts is fiscalised");

  step("P3", `trickle: ${sc.phases.trickle} invoices at irregular gaps, overlapping and not`);
  const pending: Promise<unknown>[] = [];
  for (let i = 0; i < sc.phases.trickle && !redSeen(); i++) {
    pending.push(till_sale(pick(onlineTills()), "trickle"));
    await sleep(rand() < 0.3 ? 0 : between(300, 2500));
  }
  await Promise.all(pending);
  expectedSales += sc.phases.trickle;
  await settle("P3");
  check(await fiscalisedCount() === expectedSales, "every trickled invoice is fiscalised");

  step("P4", `offline and online tills trading together: ${sc.phases.mixedOffline} offline-till sales, ${sc.phases.mixedOnline} online sales, ZIMRA up`);
  const held: { t: Till; number: string; at: Date; cur: "USD" | "ZWG" }[] = [];
  for (let i = 0; i < sc.phases.mixedOffline; i++) {
    const t = pick(offlineTills().length ? offlineTills() : tills);
    const cur = (rand() < 0.4 ? "ZWG" : "USD") as "USD" | "ZWG";
    const n = await nums.allocateNumber(t.branchId, nums.seriesFor(cur, true));
    held.push({ t, number: nums.formatInvoiceNumber(prefixes.get(t.branch)!, cur, n, true), at: new Date(Date.now() - between(1, 600) * 1000), cur });
  }
  check(new Set(held.map((h) => h.number)).size === held.length, `${held.length} leased provisional numbers are all different`);
  await burst(sc.phases.mixedOnline, "mixed-online");
  expectedSales += sc.phases.mixedOnline;
  // The offline tills reconnect in random order while online tills are still selling.
  const syncing = [...held].sort(() => rand() - 0.5).map((h) => till_sale(h.t, "offline-till", { offlineNumber: h.number, currency: h.cur, soldAt: h.at, twice: rand() < 0.25 }));
  const online2 = burst(Math.ceil(sc.phases.mixedOnline / 2), "mixed-online");
  await Promise.all([...syncing, online2]);
  expectedSales += held.length + Math.ceil(sc.phases.mixedOnline / 2);
  await settle("P4");
  check(await PosSale.countDocuments({}) === expectedSales, `exactly one record per sale (${expectedSales})`, `${await PosSale.countDocuments({})}`);
  const offDocs = await PosSale.find({ provisionalNumber: { $in: held.map((h) => h.number) } }).lean();
  check(offDocs.length === held.length, "every offline sale is stored once and keeps the provisional number printed on its slip", `${offDocs.length} vs ${held.length}`);
  check(await fiscalisedCount() === expectedSales, "every sale is fiscalised");

  step("P5", `credit notes: ${sc.phases.credits}`);
  const toCredit = await PosSale.find({ status: "FISCALISED", kind: { $ne: "CREDIT_NOTE" } }).sort({ createdAt: -1 }).limit(sc.phases.credits).lean();
  await Promise.all(toCredit.map((o) => pos.issueCreditNote(String(o._id), cashier, "Customer return")));
  await settle("P5");
  const cns = await PosSale.find({ kind: "CREDIT_NOTE" }).lean();
  check(cns.length === toCredit.length, `${cns.length} credit notes were issued`);
  check(cns.every((c) => c.status === "FISCALISED"), "every credit note is fiscalised");

  step("P6", `flaky ZIMRA: ${sc.phases.flaky} invoices while replies and requests are being lost`);
  chaos.faults.only = /SubmitReceipt/;
  chaos.faults.dropReplyRate = 0.3;
  chaos.faults.dropRequestRate = 0.1;
  chaos.faults.latencyMs = 200;
  chaos.faults.jitterMs = 800;
  ev("fault layer: 30% of receipt replies lost, 10% of requests lost, 200-1000 ms latency");
  await burst(sc.phases.flaky, "flaky");
  expectedSales += sc.phases.flaky;
  chaos.faults.dropReplyRate = 0;
  chaos.faults.dropRequestRate = 0;
  chaos.faults.latencyMs = 0;
  chaos.faults.jitterMs = 0;
  chaos.faults.only = undefined;
  ev(`fault layer lost ${chaos.counters.repliesDropped} replies and ${chaos.counters.requestsDropped} requests`);
  check(await settle("P6"), "everything is fiscalised once the connection is good again");
  check(!redSeen(), "no RED receipt: a lost reply was never turned into a second receipt");

  step("P7", `ZIMRA down for ${sc.outageSeconds ?? 40}s: tills keep trading, offline tills reconnect, the service restarts`);
  chaos.faults.outage = true;
  ev("ZIMRA unreachable from our service (fault layer)");
  const outStart = Date.now();
  const outSales = await burst(sc.phases.outage, "outage", onlineTills(), { twiceRate: 0.1 });
  expectedSales += sc.phases.outage;
  const outTaken = taken.filter((x) => x.phase === "outage");
  check(outSales.length === sc.phases.outage, "every sale during the outage completed at the till (none refused, none lost)");
  check(outTaken.every((x) => x.ms < 20_000), `no cashier waited more than 20 s (slowest ${Math.max(0, ...outTaken.map((x) => x.ms))} ms)`);
  const outDocs = await PosSale.find({ _id: { $in: outSales } }).lean();
  check(outDocs.filter((s) => s.status !== "FISCALISED").every((s) => !!s.provisionalNumber), "every sale waiting for ZIMRA has a provisional slip number");
  const heldOut: { t: Till; number: string; at: Date; cur: "USD" | "ZWG" }[] = [];
  for (let i = 0; i < sc.phases.outageOffline; i++) {
    const t = pick(offlineTills().length ? offlineTills() : tills);
    const cur = (rand() < 0.4 ? "ZWG" : "USD") as "USD" | "ZWG";
    const n = await nums.allocateNumber(t.branchId, nums.seriesFor(cur, true));
    heldOut.push({ t, number: nums.formatInvoiceNumber(prefixes.get(t.branch)!, cur, n, true), at: new Date(Date.now() - between(1, 300) * 1000), cur });
  }
  const remaining = Math.max(0, (sc.outageSeconds ?? 40) * 1000 - (Date.now() - outStart));
  if (remaining) await sleep(remaining);
  await Promise.all([...heldOut].sort(() => rand() - 0.5).map((h) => till_sale(h.t, "offline-till-outage", { offlineNumber: h.number, currency: h.cur, soldAt: h.at, twice: rand() < 0.3 })));
  expectedSales += heldOut.length;
  check(await PosSale.countDocuments({}) === expectedSales + cns.length, "offline tills reconnected during the outage: each sale stored once", `${await PosSale.countDocuments({})} vs ${expectedSales + cns.length}`);
  const waitingBefore = await PosSale.countDocuments({ status: { $in: OPEN } });
  await svc.manager.shutdown();
  await new Promise<void>((r) => svc.server.close(() => r()));
  ev(`fiscal service stopped with ${waitingBefore} sale(s) waiting`);
  await sleep(2_000);
  svc = await startService();
  const started = await svc.manager.startAll();
  check(started.failed.length === 0, "the device engine came back after the restart", JSON.stringify(started.failed));

  step("P8", "recovery: ZIMRA returns, the queue drains in order, then a final burst");
  chaos.faults.outage = false;
  ev("ZIMRA reachable again");
  check(await settle("P8", 420_000), "every queued sale was fiscalised after ZIMRA returned");
  await burst(sc.phases.final, "final");
  expectedSales += sc.phases.final;
  await settle("P8 final");

  const all = await PosSale.find({}).sort({ createdAt: 1 }).lean();
  const sales = all.filter((s) => s.kind !== "CREDIT_NOTE");
  check(sales.length === expectedSales, `exactly one record per sale made (${expectedSales})`, `${sales.length}`);
  check(all.every((s) => s.status === "FISCALISED"), "every sale and credit note is FISCALISED", all.filter((s) => s.status !== "FISCALISED").map((s) => `${s.invoiceNumber ?? s.provisionalNumber}:${s.status}:${s.lastError}`).slice(0, 3).join("; "));
  check(all.filter((s) => (s as { needsReview?: boolean }).needsReview).length === 0, "nothing is flagged for review");
  const invoiceNos = all.map((s) => s.invoiceNumber);
  check(new Set(invoiceNos).size === invoiceNos.length, "no invoice number is used twice");
  check(!redSeen(), "no RED receipt anywhere in the run");
  const rows = (await svcDb.collection("receipts").find({ deviceKey: serviceId }).toArray()) as unknown as { status: string; colour?: string; invoiceNo?: string }[];
  check(rows.filter((x) => x.status === "ACCEPTED").length === all.length, "ZIMRA holds exactly one accepted receipt per document", `${rows.filter((x) => x.status === "ACCEPTED").length} vs ${all.length}`);
  const flagged = rows.filter((x) => x.colour && x.colour !== "none");
  writeFileSync(join(out, "flagged-receipts.json"), JSON.stringify(flagged, null, 2));
  writeFileSync(join(out, "receipt-dates.csv"), ["globalNo,invoiceNo,receiptDate,zimraServerDate,colour,submittedAt"].concat((rows as unknown as Record<string, any>[]).sort((a, b) => a["receiptGlobalNo"] - b["receiptGlobalNo"]).map((x) => [x["receiptGlobalNo"], x["invoiceNo"], x["prepared"]?.receipt?.receiptDate, x["response"]?.serverDate, x["colour"], x["updatedAt"] ?? x["acceptedAt"] ?? ""].join(","))).join("\n"));
  check(flagged.length === 0, "no Yellow, Gray or Red receipt", flagged.map((x) => `${x.invoiceNo}:${x.colour}`).slice(0, 3).join(","));
  const nos = all.map((s) => Number(s.fiscal?.receiptGlobalNo)).sort((a, b) => a - b);
  check(nos.every((n, i) => i === 0 || n === nos[i - 1]! + 1) && new Set(nos).size === nos.length, "receipt numbers on the device run on with no gap and no repeat", nos.join(",").slice(0, 160));
  check(nos[0] === startReceiptNo + 1, `numbers continue from the device's last (${startReceiptNo})`, `first ${nos[0]}`);
  const counters = all.map((s) => Number(s.fiscal?.receiptCounter)).sort((a, b) => a - b);
  check(counters.every((n, i) => n === i + 1), "receipt counters in the day run 1..n");
  const st1 = await zimraStatus();
  check(Number(st1["lastReceiptGlobalNo"]) === Math.max(...nos), "ZIMRA's last receipt number equals ours", `${st1["lastReceiptGlobalNo"]} vs ${Math.max(...nos)}`);
  check(all.every((s) => String(s.fiscal?.deviceId) === String(info.deviceId) && (s.fiscal?.qrCodeUrl ?? "").includes(String(info.deviceId).padStart(10, "0"))), "every receipt carries the central device's id and QR");
  for (const b of sc.branches) {
    const mine = sales.filter((s) => String(s.branchId) === tills.find((t) => t.branch === b.name)!.branchId);
    const own = mine.map((s) => String(s.invoiceNumber));
    check(own.every((n) => n.startsWith(prefixes.get(b.name)!)), `${b.name}: ${mine.length} invoices, every number carries the branch's own prefix ${prefixes.get(b.name)}`, own.filter((n) => !n.startsWith(prefixes.get(b.name)!)).slice(0, 3).join(","));
    check(new Set(own).size === own.length, `${b.name}: no repeated invoice number`);
  }

  step("P9", "the day closes cleanly and the Z-report equals the sales");
  let close: { ok: boolean; usd?: number | null; zwg?: number | null; message?: string };
  try {
    const z = await ops.closeFiscalDayWithReport("manual", { deviceKey: appKey });
    close = { ok: true, usd: z.totalSalesUsd, zwg: z.totalSalesZwg };
  } catch (e) {
    close = { ok: false, message: e instanceof Error ? e.message : String(e) };
  }
  check(close.ok, "the fiscal day closed from the app", close.message);
  if (close.ok) {
    for (const [cur, got] of [["USD", close.usd], ["ZWG", close.zwg]] as const) {
      const want = sales.filter((s) => s.currency === cur && s.status === "FISCALISED").reduce((t, s) => t + s.totalAmount, 0);
      check(Math.abs((got ?? 0) - want) < 0.01 + 0.001 * sales.length, `Z-report ${cur} sales equal the sales`, `${got} vs ${want.toFixed(2)}`);
    }
  }
  check((await zimraStatus())["fiscalDayStatus"] === "FiscalDayClosed", "ZIMRA reports the day closed (device left clean)");

  // ===========================================================================================================
  step("P10", `every slip as a PDF, read back and checked${doLookup ? ", QR looked up at ZIMRA" : ""}`);
  const csv = ["n,branch,till,invoiceNo,provisional,kind,currency,total,lines,shape,phase,globalNo,qrOk,zimra,result,problems"];
  const ordered = [...all].sort((a, b) => Number(a.fiscal?.receiptGlobalNo) - Number(b.fiscal?.receiptGlobalNo));
  let bad = 0;
  let unconfirmed = 0;
  const branchOfId = (id: string) => tills.find((t) => t.branchId === id)!.branch;
  let n = 0;
  const work = ordered.map((s) => async () => {
    const k = ++n;
    const meta = metas.get(String(s._id));
    const bname = branchOfId(String(s.branchId));
    const expectedTotal = meta && s.kind !== "CREDIT_NOTE" ? round2(meta.lines.reduce((t, l) => t + l.quantity * l.unitPrice, 0) * (meta.inclusive ? 1 : 1.155)) : undefined;
    const stored = (await Branch.findById(String(s.branchId)).lean<{ pos: { receipt: never } }>())!.pos.receipt;
    const r = await checkSlip(renderer, {
      file: join(out, "slips", bname, `${String(k).padStart(3, "0")}_${s.invoiceNumber}.pdf`),
      sale: s as never,
      branch: profiles.get(bname)!,
      printedBranch: stored,
      otherBranches: [...profiles.entries()].filter(([x]) => x !== bname).map(([, v]) => v),
      gatewayQrUrl: s.fiscal?.qrCodeUrl,
      expectedTotal,
      lookup: doLookup,
      lookupTries: 10,
      lookupWaitMs: 5_000,
    });
    const failed = r.checks.filter((c) => !c.ok && c.level !== "warn");
    const warned = r.checks.filter((c) => !c.ok && c.level === "warn");
    if (failed.length) bad++;
    else if (warned.length) unconfirmed++;
    csv.push([k, bname, meta?.tillCode ?? "", s.invoiceNumber, s.provisionalNumber ?? "", s.kind ?? "SALE", s.currency, s.totalAmount.toFixed(2), s.lines.length, meta?.shape ?? (s.kind === "CREDIT_NOTE" ? "credit" : ""), meta?.phase ?? (s.kind === "CREDIT_NOTE" ? "credit" : ""), s.fiscal?.receiptGlobalNo ?? "", r.qr ? "yes" : "NO", r.lookupState ?? "skipped", failed.length ? "FAIL" : warned.length ? "UNCONFIRMED" : "PASS", failed.map((c) => `${c.name}${c.detail ? ` [${c.detail.slice(0, 160)}]` : ""}`.replace(/[,\r\n]+/g, ";")).join("|")].join(","));
    process.stdout.write(`\r  ${k}/${ordered.length} slips rendered and checked`);
  });
  for (let i = 0; i < work.length; i += 4) await Promise.all(work.slice(i, i + 4).map((f) => f()));
  console.log("");
  await renderer.stop();
  check(bad === 0, `all ${ordered.length} slips: right branch details, buyer, lines, totals, QR${doLookup ? ", ZIMRA says valid" : ""}`, `${bad} slip(s) failed, see index.csv`);
  if (doLookup) check(unconfirmed === 0, "no slip is still unconfirmed at ZIMRA", `${unconfirmed} unconfirmed`);
  check(provisionalChecks.every((p) => p.ok), `${provisionalChecks.length} provisional slips handed out are correct and carry no QR`, provisionalChecks.filter((p) => !p.ok).map((p) => `${p.file}: ${p.failed.join("|")}`).slice(0, 3).join("; "));
  const shapesSeen = new Set([...metas.values()].map((x) => x.shape));
  check(["tiny", "small", "medium", "large", "huge", "awkward", "bulk"].every((x) => shapesSeen.has(x as Shape)), "every invoice shape was exercised", [...shapesSeen].join(","));

  writeFileSync(join(out, "index.csv"), csv.join("\n"));
  writeFileSync(join(out, "events.log"), events.join("\n"));
  const failedChecks = results.filter((r) => !r.ok);
  const steps = [...new Set(results.map((r) => r.step))];
  const byBranch = sc.branches.map((b) => `- ${b.name}: ${sales.filter((s) => String(s.branchId) === tills.find((t) => t.branch === b.name)!.branchId).length} invoices, ${b.tills} tills, ${b.taxInclusive === false ? "VAT-exclusive prices" : "VAT-inclusive prices"}`).join("\n");
  const summary = [
    `# Central-device stress run: ${sc.name}`,
    ``,
    `${new Date().toISOString()}. ZIMRA TEST device ${info.deviceId} (the one central device), ${sc.branches.length} branches, ${tills.length} tills, ${all.length} documents (${sales.length} sales, ${all.length - sales.length} credit notes). Receipts ${nos[0]}..${nos[nos.length - 1]}.`,
    ``,
    byBranch,
    ``,
    failedChecks.length ? `## RESULT: ${failedChecks.length} CHECK(S) FAILED\n${failedChecks.map((f) => `- [${f.step}] ${f.label}${f.detail ? ` — ${f.detail.slice(0, 200)}` : ""}`).join("\n")}\n` : `## RESULT: ALL ${results.length} CHECKS PASSED\n`,
    ...steps.map((s) => `### ${s}\n${results.filter((r) => r.step === s).map((r) => `- ${r.ok ? "PASS" : "FAIL"} ${r.label}`).join("\n")}\n`),
    `Slips: \`slips/<Branch>/<n>_<invoice>.pdf\` (80 mm, in receipt order), provisional slips in \`provisional-slips/\`. \`index.csv\` has one row per document.`,
  ].join("\n");
  writeFileSync(join(out, "summary.md"), summary);
  console.log(`\n${failedChecks.length ? `${failedChecks.length} CHECK(S) FAILED` : "ALL CHECKS PASSED"}\nSummary: ${join(out, "summary.md")}`);

  await svc.manager.shutdown();
  await new Promise<void>((r) => svc.server.close(() => r()));
  await svcDb.dropDatabase();
  await client.close();
  await m.connection.dropDatabase();
  await m.connection.close();
  process.exit(failedChecks.length ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
