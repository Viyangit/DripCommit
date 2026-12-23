import { describe, expect, it } from "vitest";
import type { LockPort, LockToken } from "../ports/lockPort.js";
import { startLockHeartbeat } from "./lockHeartbeat.js";

describe("startLockHeartbeat", () => {
  it("marks lost when renew returns false", async () => {
    let renews = 0;
    const lock: LockPort = {
      async acquire() {
        return "t";
      },
      async release() {
        return;
      },
      async renew() {
        renews += 1;
        return renews < 2;
      },
    };
    const hb = startLockHeartbeat({
      lock,
      repoId: "r",
      token: "t" as LockToken,
      ttlMs: 300,
      sleep: async () => {
        await Promise.resolve();
      },
    });
    for (let i = 0; i < 10; i++) {
      await Promise.resolve();
      if (hb.hasLost()) {
        break;
      }
    }
    expect(hb.hasLost()).toBe(true);
    await hb.stop();
  });
});
