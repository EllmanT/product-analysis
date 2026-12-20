/**
 * Retry a step that failed because a connection hiccuped (a TLS alert, a reset or timed-out socket, a database server
 * that could not be selected in time). Only for steps that are safe to repeat: a sale is, because its idempotency key
 * makes a second attempt return the first.
 */
const TRANSIENT = /SSL routines|tlsv1 alert|ECONNRESET|ETIMEDOUT|EPIPE|ENOTFOUND|socket hang up|MongoNetwork|MongoServerSelection|Server selection timed out|connection .* closed|connection pool .* cleared|Client network socket disconnected/i;

export function isTransientNetworkError(e: unknown): boolean {
  if (!(e instanceof Error)) return false;
  if (e.name === "PosError") return false;
  return TRANSIENT.test(`${e.name} ${e.message}`) || /MongoNetwork|MongoServerSelection|MongoPoolCleared/.test(e.constructor?.name ?? "");
}

export async function retryTransient<T>(step: () => Promise<T>, opts: { tries?: number; delaysMs?: number[] } = {}): Promise<T> {
  const tries = opts.tries ?? 3;
  const delays = opts.delaysMs ?? [250, 700];
  for (let attempt = 1; ; attempt++) {
    try {
      return await step();
    } catch (e) {
      if (attempt >= tries || !isTransientNetworkError(e)) throw e;
      await new Promise((r) => setTimeout(r, delays[Math.min(attempt - 1, delays.length - 1)]));
    }
  }
}
