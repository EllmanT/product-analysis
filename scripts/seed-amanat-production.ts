/**
 * Seeds the Amanat production setup into the app database: the six branches (slip details, invoice prefix, one till
 * each), the company footer, the two administrators and one cashier per branch. Safe to run again: it updates by name
 * or email and never deletes. Writes the first passwords to a file OUTSIDE the project (never printed).
 *
 *   npx tsx scripts/seed-amanat-production.ts --db=test --passwords="C:/Users/<you>/Documents/amanat-passwords.txt" [--apply]
 *
 * Without --apply it only says what it would do.
 */
import * as dotenv from "dotenv";
import { writeFileSync, existsSync, readFileSync } from "node:fs";
import { randomInt } from "node:crypto";
import path from "node:path";

dotenv.config({ path: path.join(process.cwd(), ".env.local"), quiet: true });

const arg = (n: string) => process.argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3);
const APPLY = process.argv.includes("--apply");
const DB = arg("db") ?? "test";
const PASSWORDS = arg("passwords");
const STORE_NAME = "My Store";

/** Printed name = what the till slip shows on its first line. Slip details copied from the client's current slips. */
export const BRANCHES = [
  { name: "AMANAT HARARE W", print: "AMANAT HARARE W", address: "104 Harare Street", email: "sales1@amanat.com", phone: "0242753531/5", prefix: "L", who: "Harare W" },
  { name: "AMANAT HARARE", print: "AMANAT HARARE", address: "104 Harare Street", email: "sales2@amanat.com", phone: "0242753531/5", prefix: "H", who: "Harare" },
  { name: "AMANAT ELECTRICAL MUTARE RD", print: "AMANAT ELECTRICAL", address: "199 Mutare Rd", email: "sales99@amanat.com", phone: "0242752079", prefix: "M", who: "Mutare Rd" },
  { name: "AMANAT LIGHTING NUFFIELD", print: "Amanat Lighting", address: "Nuffield Road", email: "sales09@amanat.com", phone: "0242750278/9/9", prefix: "N", who: "Nuffield" },
  { name: "AMANAT LIGHTING SOUTH AVE", print: "Amanat Lighting", address: "8 South Ave", email: "sales08@amanat.com", phone: "0242750278/9", prefix: "S", who: "South Ave" },
  { name: "AMANAT LIGHTING WESTBOROUGH", print: "Amanat Lighting", address: "8 WestBorough Rd", email: "sales88@amanat.com", phone: "0242700008/902", prefix: "T", who: "WestBorough" },
];
export const FOOTER = ["Thank you for your business", "Please Call Again", "Shop online &", "win instant prizes", "www.amanat.biz", "www.amanatelectrical.com"];
export const ADMINS = [
  { email: "tmuranda1@gmail.com", name: "Admin", surname: "tmuranda1" },
  { email: "fertilizerbaxton882@gmail.com", name: "Fertilizer", surname: "Baxton" },
];

async function main() {
  const { MongoClient, ObjectId } = await import("mongodb");
  const bcrypt = (await import("bcryptjs")).default;
  if (!process.env.MONGODB_URI) throw new Error("MONGODB_URI is not set");
  const c = new MongoClient(process.env.MONGODB_URI);
  await c.connect();
  const db = c.db(DB);
  const log = (s: string) => console.log(`${APPLY ? "" : "[dry run] "}${s}`);
  const now = new Date();

  const store = await db.collection("stores").findOne({ name: STORE_NAME });
  if (!store) throw new Error(`Store "${STORE_NAME}" not found in database "${DB}": wrong database?`);
  const written: string[] = [];
  const hashFor = async (plain: string) => bcrypt.hash(plain, 12);

  // Company footer (company-wide). TIN, VAT and head office details are already there.
  log(`company footer -> ${FOOTER.length} lines`);
  if (APPLY) await db.collection("companyprofiles").updateOne({}, { $set: { footerLines: FOOTER, updatedAt: now } });

  const branchIds = new Map<string, InstanceType<typeof ObjectId>>();
  for (const b of BRANCHES) {
    const existing = await db.collection("branches").findOne({ name: b.name });
    const pos = {
      enabled: true,
      invoicePrefix: existing?.pos?.invoicePrefix ?? b.prefix,
      taxPercent: 15.5,
      taxCode: "A",
      taxInclusive: true,
      defaultCurrency: "USD",
      offlineLimitHours: 5,
      fiscalDeviceId: null,
      receipt: { branchName: b.print, address: b.address, phone: b.phone, email: b.email, footerLines: [] },
    };
    log(`branch ${b.name} (prefix ${pos.invoicePrefix}) ${existing ? "update" : "create"}`);
    let id = existing?._id as InstanceType<typeof ObjectId> | undefined;
    if (APPLY) {
      if (existing) await db.collection("branches").updateOne({ _id: existing._id }, { $set: { storeId: store._id, location: "Harare", pos, updatedAt: now } });
      else id = (await db.collection("branches").insertOne({ name: b.name, storeId: store._id, location: "Harare", pos, createdAt: now, updatedAt: now, __v: 0 })).insertedId;
    }
    branchIds.set(b.name, id ?? new ObjectId());
    if (APPLY && id && !(await db.collection("tills").findOne({ branchId: id, code: "T1" }))) {
      await db.collection("tills").insertOne({ branchId: id, code: "T1", name: "Till 1", enabled: true, createdAt: now, updatedAt: now, __v: 0 });
    }
  }

  const ensureUser = async (u: { email: string; name: string; surname: string; role: "admin" | "cashier"; branchId?: InstanceType<typeof ObjectId>; password: string }) => {
    const email = u.email.toLowerCase();
    const existing = await db.collection("users").findOne({ email });
    log(`user ${email} (${u.role}) ${existing ? "update" : "create"}`);
    if (!APPLY) return;
    let userId = existing?._id;
    const set = { role: u.role, storeId: store._id, ...(u.branchId ? { branchId: u.branchId } : {}), updatedAt: now };
    if (existing) await db.collection("users").updateOne({ _id: existing._id }, { $set: set });
    else userId = (await db.collection("users").insertOne({ name: u.name, surname: u.surname, email, ...set, createdAt: now, __v: 0 })).insertedId;
    const account = await db.collection("accounts").findOne({ userId, provider: "credentials" });
    if (!account) {
      await db.collection("accounts").insertOne({ userId, provider: "credentials", providerAccountId: email, name: `${u.name} ${u.surname}`, password: await hashFor(u.password), createdAt: now, updatedAt: now, __v: 0 });
      written.push(`${email}\t${u.role}\t${u.password}`);
    }
  };

  for (const a of ADMINS) await ensureUser({ ...a, role: "admin", password: `Amanat@${a.name}${randomInt(1000, 9999)}` });
  for (const b of BRANCHES) await ensureUser({ email: b.email, name: b.who, surname: "Cashier", role: "cashier", branchId: branchIds.get(b.name), password: `Amanat@${b.who.replace(/\W/g, "")}${randomInt(1000, 9999)}` });

  if (APPLY && written.length) {
    if (!PASSWORDS) throw new Error("--passwords=<file outside the project> is required when accounts are created");
    if (path.resolve(PASSWORDS).toLowerCase().startsWith(process.cwd().toLowerCase())) throw new Error("Put the passwords file outside the project folder");
    const prev = existsSync(PASSWORDS) ? readFileSync(PASSWORDS, "utf-8") : "email\trole\tfirst password (change after the first sign-in)\n";
    writeFileSync(PASSWORDS, prev + written.join("\n") + "\n");
    console.log(`first passwords for ${written.length} new account(s) written to the passwords file`);
  }
  await c.close();
}
main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
