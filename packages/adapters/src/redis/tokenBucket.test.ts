import { describe, expect, it } from "vitest";
import { createMemoryRedis } from "./memoryRedis.js";
import { createRedisTokenBucket } from "./tokenBucket.js";

describe("Redis token bucket", () => {
  it("enforces burst 20", async () => {
    let now = 1_000_000;
    const redis = createMemoryRedis({ now: () => now });
    const bucket = createRedisTokenBucket({
      redis,
      ratePerMinute: 60,
      burst: 20,
      clock: { now: () => now },
    });

    for (let i = 0; i < 20; i++) {
      const result = await bucket.take("user-1");
      expect(result.allowed).toBe(true);
    }
    const denied = await bucket.take("user-1");
    expect(denied.allowed).toBe(false);
    expect(denied.retryAfterMs).toBeGreaterThan(0);
  });

  it("refills after time advances", async () => {
    let now = 0;
    const redis = createMemoryRedis({ now: () => now });
    const bucket = createRedisTokenBucket({
      redis,
      ratePerMinute: 60,
      burst: 20,
      clock: { now: () => now },
    });

    for (let i = 0; i < 20; i++) {
      await bucket.take("user-2");
    }
    expect((await bucket.take("user-2")).allowed).toBe(false);

    now += 2_000;
    const after = await bucket.take("user-2");
    expect(after.allowed).toBe(true);
  });

  it("isolates buckets per user", async () => {
    const redis = createMemoryRedis();
    const bucket = createRedisTokenBucket({ redis, burst: 2, ratePerMinute: 60 });
    expect((await bucket.take("alice")).allowed).toBe(true);
    expect((await bucket.take("alice")).allowed).toBe(true);
    expect((await bucket.take("alice")).allowed).toBe(false);
    expect((await bucket.take("bob")).allowed).toBe(true);
  });

  it("sets a TTL on bucket keys", async () => {
    let now = 0;
    const redis = createMemoryRedis({ now: () => now });
    const bucket = createRedisTokenBucket({
      redis,
      burst: 2,
      ratePerMinute: 60,
      clock: { now: () => now },
    });
    await bucket.take("ttl-user");
    const raw = await redis.get("drip:rl:ttl-user");
    expect(raw).toBeTruthy();
    // Advance past bucket key TTL (min 120s in script).
    now = 130_000;
    expect(await redis.get("drip:rl:ttl-user")).toBeNull();
  });

  it("includes retry-after in the denial result", async () => {
    let now = 0;
    const redis = createMemoryRedis({ now: () => now });
    const bucket = createRedisTokenBucket({
      redis,
      burst: 1,
      ratePerMinute: 60,
      clock: { now: () => now },
    });
    await bucket.take("u");
    const denied = await bucket.take("u");
    expect(denied.allowed).toBe(false);
    expect(denied.retryAfterMs).toBeGreaterThanOrEqual(1000);
  });
});
