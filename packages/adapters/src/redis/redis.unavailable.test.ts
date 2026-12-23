import { LockHeldError, LockUnavailableError } from "@dripcommit/core";
import { describe, expect, it } from "vitest";
import { createMemoryRedis } from "./memoryRedis.js";
import { createRedisRepoLock } from "./repoLock.js";
import { createRedisTokenBucket, RateLimitUnavailableError } from "./tokenBucket.js";

describe("Redis unavailable fails closed", () => {
  it("lock acquire fails closed with LockUnavailableError when Redis is down", async () => {
    const redis = createMemoryRedis();
    redis.failNext(1);
    const lock = createRedisRepoLock({ redis });
    const err = await lock.acquire("repo", 1000).then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(LockUnavailableError);
    expect(err).not.toBeInstanceOf(LockHeldError);
  });

  it("lock contention still throws LockHeldError", async () => {
    const redis = createMemoryRedis();
    const lock = createRedisRepoLock({ redis, createToken: () => "a" });
    await lock.acquire("repo", 5_000);
    await expect(lock.acquire("repo", 5_000)).rejects.toBeInstanceOf(LockHeldError);
  });

  it("token bucket fails closed when Redis is down", async () => {
    const redis = createMemoryRedis();
    const bucket = createRedisTokenBucket({ redis });
    redis.failNext(1);
    await expect(bucket.take("user-a")).rejects.toBeInstanceOf(RateLimitUnavailableError);
  });
});
