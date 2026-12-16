/**
 * The app's per-minute jobs (collect and resend waiting sales, open and close the fiscal day), run from here because
 * this process is always on and the app's host only allows one cron run a day. Set APP_URL to turn it on. It uses
 * FISCAL_SERVICE_TOKEN, which both sides already hold. Each call reaches back into this service, which also keeps
 * a free-tier instance from going to sleep.
 */
export const APP_JOBS = ["/api/cron/pos-queue", "/api/cron/fiscal-schedule"] as const;

export interface JobState {
  at: string;
  ok: boolean;
  status: number | null;
  ms: number;
}

export interface AppTick {
  /** Run every job once; a job still running from the last minute is left alone. */
  run(): Promise<void>;
  status(): Record<string, JobState>;
  stop(): void;
}

export function startAppTick(opts: { appUrl: string; token: string; everyMs?: number; firstMs?: number; fetchImpl?: typeof fetch; log?: (m: string) => void }): AppTick {
  const base = opts.appUrl.replace(/\/+$/, "");
  const call = opts.fetchImpl ?? fetch;
  const log = opts.log ?? console.warn;
  const last: Record<string, JobState> = {};
  const running = new Set<string>();

  async function job(path: string): Promise<void> {
    if (running.has(path)) return;
    running.add(path);
    const started = Date.now();
    let status: number | null = null;
    let ok = false;
    try {
      const res = await call(base + path, { headers: { Authorization: `Bearer ${opts.token}` }, signal: AbortSignal.timeout(90_000), redirect: "manual" });
      status = res.status;
      ok = res.ok;
      await res.text();
    } catch (e) {
      log(`app job ${path} failed: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      running.delete(path);
    }
    if (status !== null && !ok && last[path]?.status !== status) log(`app job ${path} answered HTTP ${status}`);
    last[path] = { at: new Date(started).toISOString(), ok, status, ms: Date.now() - started };
  }

  const run = async () => void (await Promise.all(APP_JOBS.map(job)));
  const first = setTimeout(() => void run(), opts.firstMs ?? 10_000);
  const timer = setInterval(() => void run(), opts.everyMs ?? 60_000);
  return {
    run,
    status: () => ({ ...last }),
    stop: () => {
      clearTimeout(first);
      clearInterval(timer);
    },
  };
}
