// A one-off connection error is retried, a real error is not, and giving up passes the error on. No database needed.
//   npx tsx scripts/test-retry-transient.ts
import { isTransientNetworkError, retryTransient } from "../lib/retryTransient";
let failures = 0;
const check = (ok: boolean, label: string) => { console.log(`${ok ? "PASS" : "FAIL"}  ${label}`); if (!ok) failures++; };
async function main() {
  check(isTransientNetworkError(new Error("804D6602277F0000:error:0A000438:SSL routines:ssl3_read_bytes:tlsv1 alert internal error")), "a TLS alert is transient");
  check(isTransientNetworkError(new Error("read ECONNRESET")) && isTransientNetworkError(new Error("Server selection timed out after 30000 ms")), "a reset and a server-selection timeout are transient");
  const pos = Object.assign(new Error("Idempotency key already used"), { name: "PosError" });
  check(!isTransientNetworkError(pos) && !isTransientNetworkError(new Error("Sale is too old to sync")), "a refusal of the sale is not retried");
  let n = 0;
  check((await retryTransient(async () => { if (++n < 3) throw new Error("read ECONNRESET"); return "ok"; }, { delaysMs: [1, 1] })) === "ok" && n === 3, "two hiccups then success returns the result");
  let m = 0;
  let thrown: unknown;
  try { await retryTransient(async () => { m++; throw new Error("read ECONNRESET"); }, { delaysMs: [1, 1] }); } catch (e) { thrown = e; }
  check(m === 3 && thrown instanceof Error, "it gives up after three tries and passes the error on");
  let k = 0;
  try { await retryTransient(async () => { k++; throw pos; }); } catch { /* expected */ }
  check(k === 1, "a refusal is tried once only");
  console.log(failures ? `${failures} FAILED` : "All checks passed");
  process.exit(failures ? 1 : 0);
}
main();
