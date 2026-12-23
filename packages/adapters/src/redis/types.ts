/**
 * Minimal Redis surface used by the hosted token bucket and repo lock.
 * Real deployments can wrap ioredis/node-redis; tests use createMemoryRedis.
 */
export interface RedisClient {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  /** SET key value PX ttlMs (overwrite with expiry). */
  setPx(key: string, value: string, ttlMs: number): Promise<void>;
  del(key: string): Promise<number>;
  /** SET key value NX PX ttlMs — returns true if set. */
  setNxPx(key: string, value: string, ttlMs: number): Promise<boolean>;
  /** EVAL script with KEYS and ARGV. */
  eval<T = unknown>(script: string, keys: string[], args: string[]): Promise<T>;
}

export interface Clock {
  now(): number;
}
