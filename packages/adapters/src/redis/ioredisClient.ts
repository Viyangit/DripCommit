import type { Redis } from "ioredis";
import type { RedisClient } from "./types.js";

/** Adapt ioredis to the minimal RedisClient used by lock + token bucket. */
export function createIoredisClient(redis: Redis): RedisClient {
  return {
    async get(key) {
      return redis.get(key);
    },
    async set(key, value) {
      await redis.set(key, value);
    },
    async setPx(key, value, ttlMs) {
      await redis.set(key, value, "PX", ttlMs);
    },
    async del(key) {
      return redis.del(key);
    },
    async setNxPx(key, value, ttlMs) {
      const result = await redis.set(key, value, "PX", ttlMs, "NX");
      return result === "OK";
    },
    async eval<T>(script: string, keys: string[], args: string[]): Promise<T> {
      return (await redis.eval(script, keys.length, ...keys, ...args)) as T;
    },
  };
}
