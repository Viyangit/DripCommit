import {
  getRetryAfterMs,
  isRetryableError,
  RetriesExhaustedError,
  RetryAfterTooLargeError,
} from "./errors.js";

export interface BackoffOptions {
  maxAttempts?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  /** Cap on cumulative sleep across retries. Default 60_000. */
  maxTotalWaitMs?: number;
  /** Deterministic RNG in [0, 1). Defaults to Math.random. */
  random?: () => number;
  sleep?: (ms: number) => Promise<void>;
  isRetryable?: (error: unknown) => boolean;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

export function computeBackoffDelayMs(
  attempt: number,
  options: {
    baseDelayMs: number;
    maxDelayMs: number;
    random: () => number;
    retryAfterMs?: number;
  },
): number {
  if (options.retryAfterMs !== undefined) {
    return Math.min(options.retryAfterMs, options.maxDelayMs);
  }
  const exp = options.baseDelayMs * 2 ** attempt;
  const jitter = options.random() * options.baseDelayMs;
  return Math.min(exp + jitter, options.maxDelayMs);
}

/**
 * Run `fn` with exponential backoff + jitter. Honours `retryAfterMs` on errors.
 * Fails with RetryAfterTooLargeError if a single Retry-After exceeds maxTotalWaitMs.
 */
export async function withExponentialBackoff<T>(
  fn: (attempt: number) => Promise<T>,
  options: BackoffOptions = {},
): Promise<T> {
  const maxAttempts = options.maxAttempts ?? 3;
  const baseDelayMs = options.baseDelayMs ?? 100;
  const maxDelayMs = options.maxDelayMs ?? 10_000;
  const maxTotalWaitMs = options.maxTotalWaitMs ?? 60_000;
  const random = options.random ?? Math.random;
  const sleep = options.sleep ?? defaultSleep;
  const retryable = options.isRetryable ?? isRetryableError;

  let lastError: unknown;
  let waitedMs = 0;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      return await fn(attempt);
    } catch (error) {
      lastError = error;
      if (!retryable(error)) {
        throw error;
      }
      const isLast = attempt >= maxAttempts - 1;
      if (isLast) {
        break;
      }
      const retryAfterMs = getRetryAfterMs(error);
      if (retryAfterMs !== undefined && retryAfterMs > maxTotalWaitMs) {
        throw new RetryAfterTooLargeError(retryAfterMs, maxTotalWaitMs);
      }
      const delay = computeBackoffDelayMs(attempt, {
        baseDelayMs,
        maxDelayMs,
        random,
        ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
      });
      if (waitedMs + delay > maxTotalWaitMs) {
        throw new RetryAfterTooLargeError(waitedMs + delay, maxTotalWaitMs);
      }
      waitedMs += delay;
      await sleep(delay);
    }
  }
  throw new RetriesExhaustedError(
    `retries exhausted after ${maxAttempts} attempt(s)`,
    lastError,
  );
}
