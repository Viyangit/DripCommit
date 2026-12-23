import type { Clock, RedisClient } from "./types.js";

export interface TokenBucketOptions {
  redis: RedisClient;
  /** Steady refill rate: requests per minute. Default 60. */
  ratePerMinute?: number;
  /** Max burst capacity. Default 20. */
  burst?: number;
  keyPrefix?: string;
  clock?: Clock;
}

export interface TakeResult {
  allowed: boolean;
  remaining: number;
  retryAfterMs: number;
}

/** Single atomic Lua for take + refill. */
export const TOKEN_BUCKET_LUA = `
local key = KEYS[1]
local now = tonumber(ARGV[1])
local ratePerMs = tonumber(ARGV[2])
local burst = tonumber(ARGV[3])
local cost = tonumber(ARGV[4])
local raw = redis.call("GET", key)
local tokens = burst
local updatedAt = now
if raw then
  local sep = string.find(raw, ":")
  tokens = tonumber(string.sub(raw, 1, sep - 1))
  updatedAt = tonumber(string.sub(raw, sep + 1))
end
local elapsed = math.max(0, now - updatedAt)
tokens = math.min(burst, tokens + elapsed * ratePerMs)
local allowed = 0
local retryAfterMs = 0
if tokens >= cost then
  tokens = tokens - cost
  allowed = 1
else
  retryAfterMs = math.ceil((cost - tokens) / ratePerMs)
end
-- TTL: keep key at least 2 minutes so idle users eventually expire
local ttlMs = math.max(120000, math.ceil((burst / ratePerMs) * 2))
redis.call("SET", key, string.format("%.10f:%d", tokens, now), "PX", ttlMs)
return {allowed, tokens, retryAfterMs}
`;

export class RateLimitUnavailableError extends Error {
  override readonly name = "RateLimitUnavailableError";
  constructor(message = "rate limiter unavailable (redis down)") {
    super(message);
  }
}

/**
 * Redis-backed token bucket: 60 req/min per user, burst 20 (defaults).
 * Always uses a single atomic Lua script — fails closed if Redis is down.
 */
export function createRedisTokenBucket(options: TokenBucketOptions) {
  const ratePerMinute = options.ratePerMinute ?? 60;
  const burst = options.burst ?? 20;
  const keyPrefix = options.keyPrefix ?? "drip:rl:";
  const clock = options.clock ?? { now: () => Date.now() };
  const ratePerMs = ratePerMinute / 60_000;

  return {
    async take(userId: string, cost = 1): Promise<TakeResult> {
      const key = `${keyPrefix}${userId}`;
      let result: [number, number, number];
      try {
        result = (await options.redis.eval(TOKEN_BUCKET_LUA, [key], [
          String(clock.now()),
          String(ratePerMs),
          String(burst),
          String(cost),
        ])) as [number, number, number];
      } catch (error) {
        throw new RateLimitUnavailableError(
          error instanceof Error ? error.message : String(error),
        );
      }
      return {
        allowed: Number(result[0]) === 1,
        remaining: Math.floor(Number(result[1])),
        retryAfterMs: Number(result[2]),
      };
    },
  };
}

export type RedisTokenBucket = ReturnType<typeof createRedisTokenBucket>;
