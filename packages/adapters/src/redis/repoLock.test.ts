import { LockHeldError, LockReleaseError } from "@dripcommit/core";
import { describe, expect, it } from "vitest";
import { createMemoryRedis } from "./memoryRedis.js";
import { createRedisRepoLock } from "./repoLock.js";

describe("Redis repo lock", () => {
  it("rejects contended acquire", async () => {
    const redis = createMemoryRedis();
    let n = 0;
    const lock = createRedisRepoLock({
      redis,
      createToken: () => `t${++n}`,
    });

    const token = await lock.acquire("repo-a", 5_000);
    expect(token).toBe("t1");
    await expect(lock.acquire("repo-a", 5_000)).rejects.toBeInstanceOf(LockHeldError);
  });

  it("allows acquire after lock expires", async () => {
    let now = 0;
    const redis = createMemoryRedis({ now: () => now });
    let n = 0;
    const lock = createRedisRepoLock({
      redis,
      createToken: () => `t${++n}`,
    });

    await lock.acquire("repo-b", 100);
    now = 150;
    const token = await lock.acquire("repo-b", 100);
    expect(token).toBe("t2");
  });

  it("safe release rejects wrong token", async () => {
    const redis = createMemoryRedis();
    const lock = createRedisRepoLock({
      redis,
      createToken: () => "owner-token",
    });

    await lock.acquire("repo-c", 5_000);
    await expect(lock.release("repo-c", "other-token")).rejects.toBeInstanceOf(LockReleaseError);

    await expect(lock.acquire("repo-c", 5_000)).rejects.toBeInstanceOf(LockHeldError);

    await lock.release("repo-c", "owner-token");
    await expect(lock.acquire("repo-c", 5_000)).resolves.toBe("owner-token");
  });

  it("renew extends TTL while held and fails after expiry", async () => {
    let now = 0;
    const redis = createMemoryRedis({ now: () => now });
    const lock = createRedisRepoLock({
      redis,
      createToken: () => "tok",
    });
    await lock.acquire("repo-d", 100);
    now = 50;
    expect(await lock.renew("repo-d", "tok", 100)).toBe(true);
    now = 140;
    expect(await lock.renew("repo-d", "tok", 100)).toBe(true);
    now = 300;
    expect(await lock.renew("repo-d", "tok", 100)).toBe(false);
  });
});
