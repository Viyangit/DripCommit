import {
  LockHeldError,
  LockReleaseError,
  LockUnavailableError,
  type LockPort,
  type LockToken,
} from "@dripcommit/core";
import type { RedisClient } from "./types.js";

const SAFE_RELEASE_LUA = `
if redis.call("get", KEYS[1]) == ARGV[1] then
  return redis.call("del", KEYS[1])
else
  return 0
end
`;

const RENEW_LUA = `
if redis.call("get", KEYS[1]) == ARGV[1] then
  return redis.call("pexpire", KEYS[1], ARGV[2])
else
  return 0
end
`;

export interface RedisRepoLockOptions {
  redis: RedisClient;
  keyPrefix?: string;
  /** Token factory for tests. */
  createToken?: () => string;
}

/**
 * Per-repo distributed lock: SET NX PX acquire, PEXPIRE renew, compare-and-del release.
 * Redis errors fail closed (propagate) — callers must not proceed without a lock.
 */
export function createRedisRepoLock(options: RedisRepoLockOptions): LockPort {
  const keyPrefix = options.keyPrefix ?? "drip:lock:";
  const createToken =
    options.createToken ??
    (() => `tok_${Date.now().toString(16)}_${Math.random().toString(16).slice(2)}`);

  function keyFor(repoId: string): string {
    return `${keyPrefix}${repoId}`;
  }

  return {
    async acquire(repoId: string, ttlMs: number): Promise<LockToken> {
      const token = createToken();
      let ok: boolean;
      try {
        ok = await options.redis.setNxPx(keyFor(repoId), token, ttlMs);
      } catch (error) {
        throw new LockUnavailableError(
          `redis unavailable during lock acquire: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      if (!ok) {
        throw new LockHeldError(`lock held for repo ${repoId}`);
      }
      return token;
    },

    async renew(repoId: string, token: LockToken, ttlMs: number): Promise<boolean> {
      try {
        const result = await options.redis.eval<number>(RENEW_LUA, [keyFor(repoId)], [
          token,
          String(ttlMs),
        ]);
        return result === 1;
      } catch {
        return false;
      }
    },

    async release(repoId: string, token: LockToken): Promise<void> {
      let result: number;
      try {
        result = await options.redis.eval<number>(SAFE_RELEASE_LUA, [keyFor(repoId)], [token]);
      } catch (error) {
        throw new LockReleaseError(
          `redis unavailable during lock release: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      if (result !== 1) {
        throw new LockReleaseError(`stale or unknown lock token for repo ${repoId}`);
      }
    },
  };
}

export { SAFE_RELEASE_LUA, RENEW_LUA };
