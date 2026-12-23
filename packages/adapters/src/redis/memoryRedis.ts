import type { Clock, RedisClient } from "./types.js";

interface Entry {
  value: string;
  expiresAt?: number;
}

/**
 * In-process Redis stand-in for unit tests (TTL + SET NX PX + limited EVAL).
 */
export function createMemoryRedis(clock: Clock = { now: () => Date.now() }): RedisClient & {
  /** Force next command to throw (simulate Redis down). */
  failNext(count?: number): void;
} {
  const store = new Map<string, Entry>();
  let failRemaining = 0;

  function maybeFail(): void {
    if (failRemaining > 0) {
      failRemaining -= 1;
      throw new Error("redis unavailable");
    }
  }

  function alive(key: string): Entry | undefined {
    const entry = store.get(key);
    if (!entry) {
      return undefined;
    }
    if (entry.expiresAt !== undefined && entry.expiresAt <= clock.now()) {
      store.delete(key);
      return undefined;
    }
    return entry;
  }

  return {
    failNext(count = 1) {
      failRemaining = count;
    },
    async get(key) {
      maybeFail();
      return alive(key)?.value ?? null;
    },
    async set(key, value) {
      maybeFail();
      store.set(key, { value });
    },
    async setPx(key, value, ttlMs) {
      maybeFail();
      store.set(key, { value, expiresAt: clock.now() + ttlMs });
    },
    async del(key) {
      maybeFail();
      return store.delete(key) ? 1 : 0;
    },
    async setNxPx(key, value, ttlMs) {
      maybeFail();
      if (alive(key)) {
        return false;
      }
      store.set(key, { value, expiresAt: clock.now() + ttlMs });
      return true;
    },
    async eval<T>(script: string, keys: string[], args: string[]): Promise<T> {
      maybeFail();
      const key = keys[0]!;
      const normalized = script.toLowerCase();

      // Token bucket atomic script
      if (normalized.includes("rateperms") || normalized.includes("burst")) {
        const now = Number(args[0]);
        const ratePerMs = Number(args[1]);
        const burst = Number(args[2]);
        const cost = Number(args[3]);
        const raw = alive(key)?.value;
        let tokens = burst;
        let updatedAt = now;
        if (raw) {
          const sep = raw.indexOf(":");
          tokens = Number(raw.slice(0, sep));
          updatedAt = Number(raw.slice(sep + 1));
        }
        const elapsed = Math.max(0, now - updatedAt);
        tokens = Math.min(burst, tokens + elapsed * ratePerMs);
        let allowed = 0;
        let retryAfterMs = 0;
        if (tokens >= cost) {
          tokens -= cost;
          allowed = 1;
        } else {
          retryAfterMs = Math.ceil((cost - tokens) / ratePerMs);
        }
        const ttlMs = Math.max(120_000, Math.ceil((burst / ratePerMs) * 2));
        store.set(key, { value: `${tokens}:${now}`, expiresAt: now + ttlMs });
        return [allowed, tokens, retryAfterMs] as T;
      }

      // Renew: get + pexpire
      if (normalized.includes("pexpire")) {
        const token = args[0]!;
        const ttlMs = Number(args[1]);
        const current = alive(key);
        if (!current || current.value !== token) {
          return 0 as T;
        }
        current.expiresAt = clock.now() + ttlMs;
        store.set(key, current);
        return 1 as T;
      }

      // Safe release: get + del
      if (normalized.includes("del")) {
        const token = args[0]!;
        const current = alive(key);
        if (!current || current.value !== token) {
          return 0 as T;
        }
        store.delete(key);
        return 1 as T;
      }

      throw new Error(`unsupported eval script in memory redis: ${script.slice(0, 60)}`);
    },
  };
}
