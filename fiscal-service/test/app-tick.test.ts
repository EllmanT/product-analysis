import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, it } from "node:test";

import { APP_JOBS, startAppTick } from "../src/app-tick.js";

describe("app tick: the app's per-minute jobs", () => {
  it("calls every job with the shared token, records the answer, and never overlaps a slow one", async () => {
    const seen: { path: string; auth?: string }[] = [];
    let release!: () => void;
    const slow = new Promise<void>((r) => (release = r));
    const server = createServer(async (req, res) => {
      seen.push({ path: req.url!, auth: req.headers.authorization });
      if (req.url === APP_JOBS[0]) await slow;
      res.writeHead(req.url === APP_JOBS[1] ? 401 : 200);
      res.end("{}");
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const tick = startAppTick({ appUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`, token: "shared-token-123456", firstMs: 60_000, log: () => {} });
    try {
      const first = tick.run();
      while (!tick.status()[APP_JOBS[1]] || !seen.some((s) => s.path === APP_JOBS[0])) await new Promise((r) => setTimeout(r, 10));
      await tick.run(); // the queue job is still running: only the other one is called again
      release();
      await first;
      assert.deepEqual(seen.map((s) => s.path).sort(), [APP_JOBS[1], APP_JOBS[1], APP_JOBS[0]].sort());
      assert.ok(seen.every((s) => s.auth === "Bearer shared-token-123456"));
      assert.equal(tick.status()[APP_JOBS[0]]?.ok, true);
      assert.equal(tick.status()[APP_JOBS[1]]?.status, 401);
    } finally {
      tick.stop();
      await new Promise<void>((r) => server.close(() => r()));
    }
  });

  it("an app that cannot be reached is recorded, not thrown", async () => {
    const tick = startAppTick({ appUrl: "http://127.0.0.1:1", token: "shared-token-123456", firstMs: 60_000, log: () => {} });
    try {
      await tick.run();
      assert.equal(tick.status()[APP_JOBS[0]]?.ok, false);
      assert.equal(tick.status()[APP_JOBS[0]]?.status, null);
    } finally {
      tick.stop();
    }
  });
});
