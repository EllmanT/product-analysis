/**
 * The central-device stress test against a DEPLOYED app, over its own HTTP API (nothing is imported from the app).
 *
 *   npx tsx scripts/central-device-stress-prod.ts --url=<app> --login=<json {email,password}> --certs=<folder> --device=<zimraId> [--scale=smoke|full] [--yes]
 *
 * It CREATES branches, tills and sales in that deployment's database, so only run it where that data can be deleted
 * and the central device is a ZIMRA TEST device. It refuses to run if the central device is not the one named, or is
 * not on the ZIMRA test system. ZIMRA outages and lost replies cannot be staged on a deployment: the local
 * central-device-stress.ts covers those. Output: test-evidence/prod-<time>/ (summary.md, index.csv, slips/<Branch>/).
 */
import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import type { SlipBranch } from "../lib/pos/slip";

const argv = process.argv.slice(2);
const flag = (n: string) => argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3);
const BASE = flag("url")?.replace(/\/$/, "");
const loginFile = flag("login");
const certs = flag("certs");
const zimraId = Number(flag("device"));
const scale = flag("scale") ?? "smoke";
const go = argv.includes("--yes");
if (!BASE || !loginFile || !certs || !zimraId) {
  console.error("Usage: central-device-stress-prod.ts --url= --login= --certs= --device= [--scale=smoke|full] [--yes]");
  process.exit(2);
}
const PLAN =
  scale === "full"
    ? { branches: 5, sequential: 20, bursts: 3, burstSize: 15, trickle: 12, offline: 24, online: 14, credits: 8, final: 30 }
    : { branches: 3, sequential: 9, bursts: 1, burstSize: 6, trickle: 3, offline: 4, online: 4, credits: 2, final: 3 };

const BRANCHES = [
  { name: "Harare CBD", tills: 4, address: "12 Jason Moyo Avenue, Harare", phone: "+263242700100", email: "harare@client.example" },
  { name: "Bulawayo Main", tills: 3, address: "45 Fife Street, Bulawayo", phone: "+263292800200", email: "bulawayo@client.example" },
  { name: "Gweru Depot", tills: 3, address: "7 Main Street, Gweru", phone: "+263254300300", email: "gweru@client.example" },
  { name: "Mutare Branch", tills: 2, address: "9 Herbert Chitepo Street, Mutare", phone: "+263202400400", email: "mutare@client.example" },
  { name: "Masvingo Shop", tills: 2, address: "3 Hughes Street, Masvingo", phone: "+263392500500", email: "masvingo@client.example" },
].slice(0, PLAN.branches);

// ---- HTTP with a session cookie ----------------------------------------------------------------------------------
const jar = new Map<string, string>();
async function http(path: string, opts: { method?: string; body?: unknown; form?: Record<string, string>; headers?: Record<string, string> } = {}) {
  const res = await fetch(BASE + path, {
    method: opts.method ?? "GET",
    redirect: "manual",
    signal: AbortSignal.timeout(120_000),
    headers: {
      cookie: [...jar].map(([k, v]) => `${k}=${v}`).join("; "),
      ...(opts.body !== undefined ? { "content-type": "application/json" } : {}),
      ...(opts.form ? { "content-type": "application/x-www-form-urlencoded" } : {}),
      ...opts.headers,
    },
    body: opts.form ? new URLSearchParams(opts.form).toString() : opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  for (const c of res.headers.getSetCookie()) {
    const kv = c.split(";")[0]!;
    jar.set(kv.slice(0, kv.indexOf("=")), kv.slice(kv.indexOf("=") + 1));
  }
  const text = await res.text();
  let json: any;
  try {
    json = JSON.parse(text);
  } catch {
    /* not JSON */
  }
  return { status: res.status, json, text };
}
async function api<T = any>(path: string, opts: Parameters<typeof http>[1] = {}): Promise<T> {
  const r = await http(path, opts);
  if (r.status >= 300 || r.json?.success === false) throw new Error(`${opts.method ?? "GET"} ${path} -> ${r.status} ${r.json?.message ?? r.text.slice(0, 200)}`);
  return r.json as T;
}

let seed = 2026;
const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
const pick = <T>(xs: readonly T[]) => xs[Math.floor(rand() * xs.length)]!;
const between = (a: number, b: number) => a + Math.floor(rand() * (b - a + 1));
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const round2 = (n: number) => Math.round(n * 100) / 100;

const results: { step: string; ok: boolean; label: string; detail?: string }[] = [];
const events: string[] = [];
let currentStep = "setup";
const check = (ok: boolean, label: string, detail?: string) => {
  results.push({ step: currentStep, ok, label, detail });
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${label}${!ok && detail ? `  -> ${detail.slice(0, 300)}` : ""}`);
};
const ev = (m: string) => {
  events.push(`${new Date().toISOString()} ${m}`);
  console.log(`  ..  ${m}`);
};
const step = (name: string, title: string) => {
  currentStep = name;
  console.log(`\n${name}  ${title}`);
  events.push(`${new Date().toISOString()} === ${name} ${title}`);
};

const CATALOG: readonly (readonly [string, number])[] = [["Bread", 1.5], ["Milk 1L", 2.2], ["Sugar 2kg", 3.4], ["Rice 5kg", 6.8], ["Cooking oil 2L", 4.75], ["Soap", 0.9], ["Maize meal 10kg", 9.99], ["Eggs tray of 30", 5.1], ["Tea bags 100s", 3.25], ["Salt 1kg", 0.65]];
const AWKWARD: readonly (readonly [string, number])[] = [
  ["Café crème & sugar sachets 'Premium' 500g", 12.35],
  ['Bolt 6" x 1/2" (galvanised) - box of 100', 18.2],
  ["Extra long description for a very ordinary item that the shop keeps typing out in full on the invoice line so it wraps", 4.4],
  ["Item with a #hash, a / slash, 50% off tag and a semi-colon;", 2.05],
  ["Penny item", 0.01],
  ["Generator 5kVA (diesel) - installed", 2450],
];
const SHAPE_TOUR = ["tiny", "small", "medium", "large", "huge", "awkward", "bulk"] as const;
type Shape = (typeof SHAPE_TOUR)[number];
const BUYERS = [
  undefined,
  undefined,
  undefined,
  { registerName: "Example Traders (Pvt) Ltd", tin: "2000999888", email: "accounts@example.com", address: "5 Industrial Way", city: "Harare" },
  { registerName: "Mrs T. Moyo", tin: "2002345678", phone: "+263771000111", address: "12 Samora Machel Ave", city: "Bulawayo" },
  { registerName: "Sibanda & Sons Hardware", tin: "2001234567", vatNumber: "100123456", email: "orders@sibanda.example", address: "Plot 4, Lobengula Rd", city: "Gweru" },
];

async function main() {
  const { FdmsClient } = await import("../fiscal-service/src/core/transport.js");
  const { NodeTransport } = await import("../fiscal-service/src/node/transport.js");
  const { EvidenceRenderer } = await import("./evidence/receipt-evidence");
  const { checkSlip } = await import("./evidence/slip-checks");

  // ---- sign in and prove we are pointed at the right, test, device -----------------------------------------------
  const creds = JSON.parse(readFileSync(loginFile!, "utf-8")) as { email: string; password: string };
  const csrf = (await http("/api/auth/csrf")).json.csrfToken;
  await http("/api/auth/callback/credentials", { method: "POST", form: { csrfToken: csrf, email: creds.email, password: creds.password, callbackUrl: BASE! }, headers: { "x-auth-return-redirect": "1" } });
  const user = (await http("/api/auth/session")).json?.user;
  if (!user) throw new Error("Sign-in failed");
  console.log(`Signed in to ${BASE} as ${user.email} (${user.role})`);

  const devices = (await api("/api/admin/fiscal-devices")).data as any[];
  const dev = devices.find((d) => d.deviceId === String(zimraId));
  if (!dev) throw new Error(`Device ${zimraId} is not registered in this app`);
  if (dev.zimraUseProductionUrl || !/fdmsapitest/.test(dev.effectiveZimraUrl ?? "")) throw new Error(`Device ${zimraId} is not on the ZIMRA test system: refusing to run`);
  const day0 = await api("/api/admin/fiscal-day/status");

  const certificatePem = readFileSync(join(certs!, `certificates_${zimraId}`, "cert.crt"), "utf-8");
  const privateKeyPem = readFileSync(join(certs!, `certificates_${zimraId}`, "key.key"), "utf-8");
  const serial = String(dev.deviceSerialNumber);
  const zimra = new FdmsClient({ deviceId: zimraId, serialNumber: serial, modelName: "Server", modelVersion: "v1" }, new NodeTransport({ certificatePem, privateKeyPem }), { environment: "test" });
  const zimraStatus = () => zimra.request<Record<string, any>>("GET", `/Device/v1/${zimraId}/GetStatus`);
  const st0 = await zimraStatus();
  console.log(`Device ${zimraId}: ${st0["fiscalDayStatus"]}, last day ${st0["lastFiscalDayNo"]}, last receipt ${st0["lastReceiptGlobalNo"]}; app says ${day0.status}`);
  if (st0["fiscalDayStatus"] !== "FiscalDayClosed") throw new Error("The device's fiscal day is not closed");
  if (!go) {
    console.log("\nReady. Run again with --yes to start.");
    return;
  }
  const startNo = Number(st0["lastReceiptGlobalNo"] ?? 0);

  const stamp = new Date().toISOString().replace("T", "_").replace(/[:.]/g, "-").slice(0, 19);
  const out = resolve("test-evidence", `prod-${scale}-${stamp}`);
  mkdirSync(join(out, "slips"), { recursive: true });
  console.log(`\nEvidence folder: ${out}`);
  const renderer = new EvidenceRenderer();
  await renderer.start();

  // ---- branches and tills, made the way an administrator makes them ----------------------------------------------
  step("SETUP", `${BRANCHES.length} branches on the central device`);
  const runTag = Math.floor(Date.now() / 1000).toString(36).slice(-2).toUpperCase();
  interface Till { branch: string; branchId: string; tillId: string; offline: boolean }
  const tills: Till[] = [];
  const profiles = new Map<string, SlipBranch>();
  const prefixes = new Map<string, string>();
  const branchIds = new Map<string, string>();
  for (const [i, b] of BRANCHES.entries()) {
    const name = `${b.name} ${runTag}`;
    const created = (await api("/api/branches", { method: "POST", body: { name, location: b.name.split(" ")[0] } })).data;
    const id = String(created._id);
    const prefix = `${b.name[0]}${runTag}${i}`;
    await api(`/api/pos/branches/${id}`, { method: "PATCH", body: { enabled: true, invoicePrefix: prefix, taxPercent: 15.5, taxCode: "A", defaultCurrency: "USD", fiscalDeviceId: null, receipt: { branchName: name, address: b.address, phone: b.phone, email: b.email } } });
    const made = (await api(`/api/pos/branches/${id}/tills`, { method: "PUT", body: { count: b.tills } })).data as any[];
    for (const t of made.filter((t) => t.enabled !== false)) tills.push({ branch: name, branchId: id, tillId: String(t.id), offline: false });
    prefixes.set(name, prefix);
    branchIds.set(name, id);
  }
  tills.forEach((t, i) => (t.offline = i % 3 === 2));
  const posBranches = (await api("/api/pos/branches")).data as any[];
  for (const [name, id] of branchIds) {
    const got = posBranches.find((x) => x.id === id);
    const spec = BRANCHES.find((b) => name.startsWith(b.name))!;
    const r = got.pos.receipt ?? {};
    // What the slip must show: the branch's own details as typed, the company's as the deployment holds them.
    profiles.set(name, { companyName: r.companyName, tin: r.tin, vatNumber: r.vatNumber, footerLines: r.footerLines ?? [], branchName: name, address: spec.address, phone: spec.phone, email: spec.email });
    check(r.branchName === name && r.address === spec.address && r.phone === spec.phone && r.email === spec.email, `${name}: the app saved the branch's own details`, JSON.stringify(r));
    check(!!r.companyName && !!r.tin && !!r.vatNumber, `${name}: company name, TIN and VAT number are filled in`, JSON.stringify(r));
  }
  ev(`${tills.length} tills (${tills.filter((t) => t.offline).length} offline-type)`);

  await api("/api/admin/fiscal-day/open", { method: "POST", body: {} });
  const opened = await zimraStatus();
  check(opened["fiscalDayStatus"] === "FiscalDayOpened", `fiscal day ${opened["lastFiscalDayNo"]} opened from the app`, String(opened["fiscalDayStatus"]));
  await sleep(5_000);

  // ---- selling ---------------------------------------------------------------------------------------------------
  const sales = new Map<string, any>();
  const metas = new Map<string, { shape: Shape | ""; lines: { quantity: number; unitPrice: number }[]; phase: string; branch: string; ms: number }>();
  const failures: string[] = [];
  let counter = 0;
  function build(t: Till, shape: Shape = pick(["tiny", "tiny", "small", "small", "small", "medium", "medium", "large", "awkward", "bulk"] as const), currency: "USD" | "ZWG" = rand() < 0.4 ? "ZWG" : "USD") {
    const fx = currency === "ZWG" ? 26 : 1;
    const lines: { description: string; quantity: number; unitPrice: number }[] = [];
    const add = (cat: readonly (readonly [string, number])[], q?: number) => {
      const [description, price] = pick(cat);
      lines.push({ description, quantity: q ?? between(1, 4), unitPrice: round2(price * fx) });
    };
    if (shape === "tiny") add(CATALOG, 1);
    else if (shape === "small") for (let i = between(2, 4); i > 0; i--) add(CATALOG);
    else if (shape === "medium") for (let i = between(6, 12); i > 0; i--) add(CATALOG);
    else if (shape === "large") for (let i = between(20, 30); i > 0; i--) add(CATALOG);
    else if (shape === "huge") for (let i = 50; i > 0; i--) add(rand() < 0.2 ? AWKWARD : CATALOG);
    else if (shape === "awkward") for (let i = between(2, 5); i > 0; i--) add(AWKWARD, between(1, 3));
    else {
      add(CATALOG, between(100, 500));
      lines.push({ description: "Fractional weight item (kg)", quantity: pick([0.5, 1.25, 2.375]), unitPrice: round2(3.3 * fx) });
    }
    return { shape, body: { branchId: t.branchId, tillId: t.tillId, idempotencyKey: `prod-${runTag}-${++counter}-${randomBytes(6).toString("hex")}`, currency, paymentMethod: pick(["CASH", "CARD"] as const), buyer: pick(BUYERS), lines } };
  }
  async function sell(t: Till, phase: string, opts: { shape?: Shape; currency?: "USD" | "ZWG"; offlineNumber?: string; soldAt?: string; twice?: boolean } = {}) {
    const b = build(t, opts.shape, opts.currency);
    const body = { ...b.body, ...(opts.offlineNumber ? { offline: true, provisionalNumber: opts.offlineNumber, soldAt: opts.soldAt } : {}) };
    const send = () => api("/api/pos/sales", { method: "POST", body });
    const t0 = Date.now();
    try {
      const [a, dup] = opts.twice ? await Promise.all([send(), send()]) : [await send(), undefined];
      if (dup && dup.data._id !== a.data._id) failures.push(`duplicate: ${body.idempotencyKey}`);
      sales.set(a.data._id, a.data);
      metas.set(a.data._id, { shape: b.shape, lines: body.lines, phase, branch: t.branch, ms: Date.now() - t0 });
    } catch (e) {
      failures.push(`${phase} ${t.branch}: ${e instanceof Error ? e.message : e}`);
    }
  }
  const online = () => tills.filter((t) => !t.offline);
  const offline = () => tills.filter((t) => t.offline);
  const burst = (n: number, phase: string, twiceRate = 0) => Promise.all(Array.from({ length: n }, () => sell(pick(online()), phase, { twice: rand() < twiceRate })));
  const refresh = async () => {
    for (const [id, s] of sales) if (s.status !== "FISCALISED") sales.set(id, (await api(`/api/pos/sales/${id}`)).data);
    return [...sales.values()].filter((s) => s.status !== "FISCALISED");
  };
  let needsPush = 0;
  /** Wait for the deployment to clear its own queue; only if it does not, push each waiting sale the way staff would. */
  const settle = async (label: string) => {
    let waiting = await refresh();
    if (!waiting.length) return;
    ev(`${label}: ${waiting.length} sale(s) waiting; giving the deployment 90 s to send them by itself`);
    for (let i = 0; i < 9 && waiting.length; i++) {
      await sleep(10_000);
      waiting = await refresh();
    }
    if (waiting.length) {
      needsPush += waiting.length;
      ev(`${label}: ${waiting.length} still waiting, sending them with "Fiscalise" (${[...new Set(waiting.map((s) => s.lastError))].slice(0, 2).join("; ")})`);
      for (const s of waiting) await api(`/api/pos/sales/${s._id}/fiscalise`, { method: "POST", body: {} }).catch((e) => ev(String(e.message)));
      waiting = await refresh();
    }
    check(waiting.length === 0, `${label}: nothing left waiting`, waiting.map((s) => `${s.provisionalNumber}:${s.status}:${s.lastError}`).slice(0, 3).join("; "));
  };
  let expected = 0;
  const allStored = async (label: string) => {
    await settle(label);
    check(failures.length === 0, `${label}: the app accepted every sale, none refused or doubled`, failures.slice(0, 3).join(" | "));
    check(sales.size === expected, `${label}: exactly one record per sale (${expected})`, `${sales.size}`);
  };

  step("P1", `sequential: ${PLAN.sequential} invoices, every shape`);
  for (let i = 0; i < PLAN.sequential; i++) await sell(online()[i % online().length]!, "sequential", { shape: SHAPE_TOUR[i] });
  expected += PLAN.sequential;
  await allStored("P1");
  for (const bad of [{ registerName: "Name Only", phone: "+263771000111" }, { registerName: "Short TIN", tin: "12345", phone: "+263771000111" }, { registerName: "Bad VAT", tin: "2000999888", vatNumber: "1234", phone: "+263771000111" }]) {
    const r = await http("/api/pos/sales", { method: "POST", body: { ...build(online()[0]!, "tiny").body, buyer: bad } });
    check(r.status === 422, `the till refuses "${bad.registerName}" before the customer leaves`, `${r.status} ${r.json?.message ?? ""}`);
    if (r.status === 201) {
      sales.set(r.json.data._id, r.json.data);
      expected++;
    }
  }

  step("P2", `simultaneous: ${PLAN.bursts} burst(s) of ${PLAN.burstSize} from every branch, some sent twice`);
  for (let w = 0; w < PLAN.bursts; w++) {
    await burst(PLAN.burstSize, "burst", 0.15);
    expected += PLAN.burstSize;
    await allStored(`P2 wave ${w + 1}`);
  }

  step("P3", `trickle: ${PLAN.trickle} at irregular gaps`);
  const pending: Promise<void>[] = [];
  for (let i = 0; i < PLAN.trickle; i++) {
    pending.push(sell(pick(online()), "trickle"));
    await sleep(rand() < 0.3 ? 0 : between(300, 2500));
  }
  await Promise.all(pending);
  expected += PLAN.trickle;
  await allStored("P3");

  step("P4", `offline tills reconnect while online tills sell: ${PLAN.offline} offline, ${PLAN.online} online`);
  const held: { t: Till; number: string; currency: "USD" | "ZWG"; at: string }[] = [];
  for (let i = 0; i < PLAN.offline; i++) {
    const t = pick(offline());
    const currency = rand() < 0.4 ? "ZWG" : "USD";
    const numbers = (await api("/api/pos/numbers/lease", { method: "POST", body: { branchId: t.branchId, tillId: t.tillId, currency, count: 1 } })).data.numbers as string[];
    held.push({ t, number: numbers[0]!, currency, at: new Date(Date.now() - between(1, 600) * 1000).toISOString() });
  }
  check(new Set(held.map((h) => h.number)).size === held.length, `${held.length} leased offline numbers are all different`);
  await Promise.all([...[...held].sort(() => rand() - 0.5).map((h) => sell(h.t, "offline-till", { offlineNumber: h.number, currency: h.currency, soldAt: h.at, twice: rand() < 0.25 })), burst(PLAN.online, "mixed-online")]);
  expected += PLAN.offline + PLAN.online;
  await allStored("P4");
  const kept = new Set([...sales.values()].map((s) => s.provisionalNumber));
  check(held.every((h) => kept.has(h.number)), "every offline sale kept the number printed on its slip", held.filter((h) => !kept.has(h.number)).map((h) => h.number).join(","));

  step("P5", `credit notes: ${PLAN.credits}`);
  const originals = [...sales.values()].filter((s) => s.status === "FISCALISED").slice(-PLAN.credits);
  const notes = await Promise.all(originals.map((o) => api(`/api/pos/sales/${o._id}/credit-note`, { method: "POST", body: { reason: "Customer return" } }).then((r) => r.data).catch((e) => (ev(String(e.message)), undefined))));
  for (const n of notes) if (n) sales.set(n._id, n);
  expected += PLAN.credits;
  await allStored("P5");

  step("P6", `final burst of ${PLAN.final}`);
  await burst(PLAN.final, "final", 0.1);
  expected += PLAN.final;
  await allStored("P6");

  step("P7", "numbering, then the day close");
  const all = [...sales.values()].sort((a, b) => Number(a.fiscal?.receiptGlobalNo) - Number(b.fiscal?.receiptGlobalNo));
  check(all.every((s) => s.status === "FISCALISED"), "every sale and credit note is FISCALISED");
  const nos = all.map((s) => Number(s.fiscal?.receiptGlobalNo));
  check(nos.every((n, i) => n === startNo + 1 + i), `receipt numbers run ${startNo + 1}..${startNo + all.length} with no gap or repeat`, nos.join(",").slice(0, 200));
  check(new Set(all.map((s) => s.invoiceNumber)).size === all.length, "no invoice number is used twice");
  check(all.every((s) => String(s.fiscal?.deviceId) === String(zimraId)), "every receipt carries the central device's id");
  for (const [name, prefix] of prefixes) {
    const mine = all.filter((s) => String(s.branchId) === branchIds.get(name));
    check(mine.length > 0 && mine.every((s) => String(s.invoiceNumber).startsWith(prefix)), `${name}: ${mine.length} documents, all with prefix ${prefix}`);
  }
  check(Number((await zimraStatus())["lastReceiptGlobalNo"]) === Math.max(...nos), "ZIMRA's last receipt number equals the app's");
  const times = [...metas.values()].map((m) => m.ms).sort((a, b) => a - b);
  ev(`time to answer a sale: median ${times[Math.floor(times.length / 2)]} ms, slowest ${times[times.length - 1]} ms`);
  try {
    const z = (await api("/api/admin/fiscal-day/close", { method: "POST", body: {} })).report;
    check(true, "the fiscal day closed from the app");
    for (const [cur, got] of [["USD", z.totalSalesUsd], ["ZWG", z.totalSalesZwg]] as const) {
      const want = all.filter((s) => s.kind !== "CREDIT_NOTE" && s.currency === cur).reduce((t, s) => t + s.totalAmount, 0);
      check(Math.abs((got ?? 0) - want) < 0.01 + 0.001 * all.length, `Z-report ${cur} sales equal the sales`, `${got} vs ${want.toFixed(2)}`);
    }
  } catch (e) {
    check(false, "the fiscal day closed from the app", e instanceof Error ? e.message : String(e));
  }
  let closed = "";
  for (let i = 0; i < 12 && closed !== "FiscalDayClosed"; i++) {
    closed = String((await zimraStatus())["fiscalDayStatus"]);
    if (closed !== "FiscalDayClosed") await sleep(5_000);
  }
  check(closed === "FiscalDayClosed", "ZIMRA reports the day closed", closed);

  step("P8", "every slip as a PDF, read back, checked, and looked up at ZIMRA");
  const csv = ["n,branch,invoiceNo,provisional,kind,currency,total,lines,shape,phase,globalNo,zimra,result,problems"];
  let bad = 0;
  let unconfirmed = 0;
  let k = 0;
  const jobs = all.map((s) => async () => {
    const n = ++k;
    const meta = metas.get(s._id);
    const name = [...branchIds].find(([, id]) => id === String(s.branchId))![0];
    const stored = posBranches.find((x) => x.id === String(s.branchId)).pos.receipt as SlipBranch;
    const r = await checkSlip(renderer, {
      file: join(out, "slips", name, `${String(n).padStart(3, "0")}_${s.invoiceNumber}.pdf`),
      sale: s,
      branch: profiles.get(name)!,
      printedBranch: stored,
      otherBranches: [...profiles].filter(([x]) => x !== name).map(([, v]) => v),
      gatewayQrUrl: s.fiscal?.qrCodeUrl,
      expectedTotal: meta && s.kind !== "CREDIT_NOTE" ? round2(meta.lines.reduce((t, l) => t + l.quantity * l.unitPrice, 0)) : undefined,
      lookupTries: 10,
      lookupWaitMs: 5_000,
    });
    const failed = r.checks.filter((c) => !c.ok && c.level !== "warn");
    const warned = r.checks.filter((c) => !c.ok && c.level === "warn");
    if (failed.length) bad++;
    else if (warned.length) unconfirmed++;
    csv.push([n, name, s.invoiceNumber, s.provisionalNumber ?? "", s.kind ?? "SALE", s.currency, s.totalAmount.toFixed(2), s.lines.length, meta?.shape ?? "credit", meta?.phase ?? "credit", s.fiscal?.receiptGlobalNo, r.lookupState ?? "skipped", failed.length ? "FAIL" : warned.length ? "UNCONFIRMED" : "PASS", failed.map((c) => `${c.name} [${c.detail ?? ""}]`.replace(/[,\r\n]+/g, ";")).join("|")].join(","));
    process.stdout.write(`\r  ${n}/${all.length}`);
  });
  for (let i = 0; i < jobs.length; i += 4) await Promise.all(jobs.slice(i, i + 4).map((f) => f()));
  console.log("");
  await renderer.stop();
  check(bad === 0, `all ${all.length} slips: branch details, buyer, lines, totals, QR, ZIMRA says valid`, `${bad} failed, see index.csv`);
  check(unconfirmed === 0, "no slip is still unconfirmed at ZIMRA", `${unconfirmed} unconfirmed`);

  const failedChecks = results.filter((r) => !r.ok);
  writeFileSync(join(out, "index.csv"), csv.join("\n"));
  writeFileSync(join(out, "events.log"), events.join("\n"));
  writeFileSync(
    join(out, "summary.md"),
    [
      `# Central-device run against ${BASE} (${scale})`,
      ``,
      `${new Date().toISOString()}. ZIMRA TEST device ${zimraId} as the central device, ${BRANCHES.length} branches, ${tills.length} tills, ${all.length} documents. Sales that needed a manual "Fiscalise" push: ${needsPush}.`,
      ``,
      failedChecks.length ? `## RESULT: ${failedChecks.length} CHECK(S) FAILED\n${failedChecks.map((f) => `- [${f.step}] ${f.label}: ${(f.detail ?? "").slice(0, 200)}`).join("\n")}` : `## RESULT: ALL ${results.length} CHECKS PASSED`,
      ``,
      ...[...new Set(results.map((r) => r.step))].map((s) => `### ${s}\n${results.filter((r) => r.step === s).map((r) => `- ${r.ok ? "PASS" : "FAIL"} ${r.label}`).join("\n")}\n`),
      ...events.filter((e) => /waiting|median/.test(e)).map((e) => `- ${e}`),
    ].join("\n")
  );
  console.log(`\n${failedChecks.length ? `${failedChecks.length} CHECK(S) FAILED` : "ALL CHECKS PASSED"}\nSummary: ${join(out, "summary.md")}`);
  if (failedChecks.length) process.exitCode = 1;
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
