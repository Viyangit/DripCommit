import { describe, expect, it, vi } from "vitest";
import { computeBackoffDelayMs, withExponentialBackoff } from "./backoff.js";
import { createCircuitBreaker } from "./circuitBreaker.js";
import {
  CircuitOpenError,
  RetriesExhaustedError,
  RetryAfterTooLargeError,
} from "./errors.js";

describe("computeBackoffDelayMs", () => {
  it("honours retryAfterMs when present", () => {
    expect(
      computeBackoffDelayMs(0, {
        baseDelayMs: 100,
        maxDelayMs: 10_000,
        random: () => 0,
        retryAfterMs: 1500,
      }),
    ).toBe(1500);
  });

  it("applies exponential growth with jitter", () => {
    const delay = computeBackoffDelayMs(2, {
      baseDelayMs: 100,
      maxDelayMs: 10_000,
      random: () => 0.5,
    });
    expect(delay).toBe(100 * 4 + 50);
  });
});

describe("withExponentialBackoff", () => {
  it("retries retryable errors then succeeds", async () => {
    const sleep = vi.fn(async () => undefined);
    let n = 0;
    const result = await withExponentialBackoff(
      async () => {
        n += 1;
        if (n < 3) {
          const err = Object.assign(new Error("429"), {
            retryable: true,
            retryAfterMs: 10,
            status: 429,
          });
          throw err;
        }
        return "ok";
      },
      { maxAttempts: 3, sleep, random: () => 0, baseDelayMs: 1, maxTotalWaitMs: 1000 },
    );
    expect(result).toBe("ok");
    expect(sleep).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledWith(10);
  });

  it("throws RetriesExhaustedError after max attempts", async () => {
    await expect(
      withExponentialBackoff(
        async () => {
          throw Object.assign(new Error("fail"), { retryable: true, status: 503 });
        },
        { maxAttempts: 2, sleep: async () => undefined, random: () => 0, baseDelayMs: 1 },
      ),
    ).rejects.toBeInstanceOf(RetriesExhaustedError);
  });

  it("huge Retry-After fails with RetryAfterTooLargeError", async () => {
    await expect(
      withExponentialBackoff(
        async () => {
          throw Object.assign(new Error("slow down"), {
            retryable: true,
            status: 429,
            retryAfterMs: 3_600_000,
          });
        },
        {
          maxAttempts: 3,
          maxTotalWaitMs: 5_000,
          sleep: async () => undefined,
          random: () => 0,
        },
      ),
    ).rejects.toBeInstanceOf(RetryAfterTooLargeError);
  });

  it("does not retry 401/403/404", async () => {
    let calls = 0;
    await expect(
      withExponentialBackoff(
        async () => {
          calls += 1;
          throw Object.assign(new Error("nope"), { status: 404, retryable: false });
        },
        { maxAttempts: 5, sleep: async () => undefined },
      ),
    ).rejects.toThrow("nope");
    expect(calls).toBe(1);
  });
});

describe("createCircuitBreaker", () => {
  it("opens after failureThreshold and recovers in half-open", async () => {
    let t = 0;
    const breaker = createCircuitBreaker({
      failureThreshold: 2,
      cooldownMs: 1000,
      now: () => t,
    });

    await expect(
      breaker.execute(async () => {
        throw Object.assign(new Error("boom"), { status: 500 });
      }),
    ).rejects.toThrow("boom");
    await expect(
      breaker.execute(async () => {
        throw Object.assign(new Error("boom"), { status: 500 });
      }),
    ).rejects.toThrow("boom");
    expect(breaker.state).toBe("open");

    await expect(breaker.execute(async () => "x")).rejects.toBeInstanceOf(CircuitOpenError);

    t = 1000;
    expect(breaker.state).toBe("half_open");
    await expect(breaker.execute(async () => "recovered")).resolves.toBe("recovered");
    expect(breaker.state).toBe("closed");
  });

  it("401 permission-403 and 404 never count toward the circuit breaker", async () => {
    const breaker = createCircuitBreaker({ failureThreshold: 2, cooldownMs: 1000 });
    for (const status of [401, 403, 404]) {
      await expect(
        breaker.execute(async () => {
          throw Object.assign(new Error(`http ${status} permission`), { status });
        }),
      ).rejects.toThrow(`http ${status}`);
    }
    expect(breaker.state).toBe("closed");
    expect(breaker.consecutiveFailures).toBe(0);
  });

  it("403 rate-limit signals count toward the circuit", async () => {
    const breaker = createCircuitBreaker({ failureThreshold: 2, cooldownMs: 1000 });
    await expect(
      breaker.execute(async () => {
        throw Object.assign(new Error("secondary rate limit exceeded"), {
          status: 403,
          retryAfterMs: 1000,
        });
      }),
    ).rejects.toThrow();
    await expect(
      breaker.execute(async () => {
        throw Object.assign(new Error("You have exceeded a secondary rate limit"), {
          status: 403,
          retryAfterMs: 1000,
        });
      }),
    ).rejects.toThrow();
    expect(breaker.state).toBe("open");
  });

  it("only 429 5xx and timeouts count toward the circuit", async () => {
    const breaker = createCircuitBreaker({ failureThreshold: 2, cooldownMs: 1000 });
    await expect(
      breaker.execute(async () => {
        throw Object.assign(new Error("rl"), { status: 429 });
      }),
    ).rejects.toThrow();
    await expect(
      breaker.execute(async () => {
        throw Object.assign(new Error("down"), { status: 503 });
      }),
    ).rejects.toThrow();
    expect(breaker.state).toBe("open");
  });
});
