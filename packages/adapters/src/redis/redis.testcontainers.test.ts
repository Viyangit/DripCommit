import { LockHeldError } from "@dripcommit/core";
import Redis from "ioredis";
import { GenericContainer, type StartedTestContainer } from "testcontainers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createIoredisClient } from "./ioredisClient.js";
import { createRedisRepoLock } from "./repoLock.js";
import { createRedisTokenBucket } from "./tokenBucket.js";

async function assertDockerAvailable(): Promise<void> {
  try {
    const { execa } = await import("execa");
    await execa("docker", ["info"], { timeout: 8_000 });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(
      `Docker is required for Redis Testcontainers tests (CI must not skip). ${detail}`,
    );
  }
}

describe("Redis Testcontainers (atomic Lua)", () => {
  let container: StartedTestContainer;
  let redis: Redis;

  beforeAll(async () => {
    await assertDockerAvailable();
    container = await new GenericContainer("redis:7-alpine").withExposedPorts(6379).start();
    redis = new Redis({
      host: container.getHost(),
      port: container.getMappedPort(6379),
      maxRetriesPerRequest: 1,
      lazyConnect: false,
    });
  }, 120_000);

  afterAll(async () => {
    await redis?.quit().catch(() => undefined);
    await container?.stop().catch(() => undefined);
  });

  it("token bucket Lua allows exactly 20 of 50 parallel requests", async () => {
    const client = createIoredisClient(redis);
    await redis.flushdb();
    const bucket = createRedisTokenBucket({
      redis: client,
      burst: 20,
      ratePerMinute: 60,
    });

    const results = await Promise.all(
      Array.from({ length: 50 }, () => bucket.take("burst-user")),
    );
    const allowed = results.filter((r) => r.allowed).length;
    expect(allowed).toBe(20);
    expect(results.filter((r) => !r.allowed).every((r) => r.retryAfterMs > 0)).toBe(true);
  });

  it("safe release Lua is atomic and rejects wrong token", async () => {
    const client = createIoredisClient(redis);
    await redis.flushdb();
    const lock = createRedisRepoLock({
      redis: client,
      createToken: () => "owner",
    });
    await lock.acquire("repo-tc", 5_000);
    await expect(lock.release("repo-tc", "intruder")).rejects.toBeTruthy();
    await expect(lock.acquire("repo-tc", 5_000)).rejects.toBeInstanceOf(LockHeldError);
    await lock.release("repo-tc", "owner");
    await expect(lock.acquire("repo-tc", 5_000)).resolves.toBeTruthy();
  });
});
