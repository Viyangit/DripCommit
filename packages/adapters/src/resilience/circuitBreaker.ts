import { CircuitOpenError, isCircuitFailure, RetriesExhaustedError } from "./errors.js";

function failureToCount(
  error: unknown,
  shouldCount: (error: unknown) => boolean,
): boolean {
  if (shouldCount(error)) {
    return true;
  }
  if (error instanceof RetriesExhaustedError) {
    return shouldCount(error.causeError);
  }
  return false;
}

export type CircuitState = "closed" | "open" | "half_open";

export interface CircuitBreakerOptions {
  failureThreshold?: number;
  cooldownMs?: number;
  /** Injected clock for tests. */
  now?: () => number;
  /** Which errors count toward opening the circuit. Default: 429/5xx/timeouts. */
  shouldCountFailure?: (error: unknown) => boolean;
}

export interface CircuitBreaker {
  readonly state: CircuitState;
  readonly consecutiveFailures: number;
  execute<T>(fn: () => Promise<T>): Promise<T>;
  reset(): void;
}

export function createCircuitBreaker(options: CircuitBreakerOptions = {}): CircuitBreaker {
  const failureThreshold = options.failureThreshold ?? 5;
  const cooldownMs = options.cooldownMs ?? 30_000;
  const now = options.now ?? (() => Date.now());
  const shouldCount = options.shouldCountFailure ?? isCircuitFailure;

  let state: CircuitState = "closed";
  let consecutiveFailures = 0;
  let openedAt = 0;

  function maybeTransitionFromOpen(): void {
    if (state === "open" && now() - openedAt >= cooldownMs) {
      state = "half_open";
    }
  }

  return {
    get state() {
      maybeTransitionFromOpen();
      return state;
    },
    get consecutiveFailures() {
      return consecutiveFailures;
    },
    reset() {
      state = "closed";
      consecutiveFailures = 0;
      openedAt = 0;
    },
    async execute<T>(fn: () => Promise<T>): Promise<T> {
      maybeTransitionFromOpen();
      if (state === "open") {
        throw new CircuitOpenError();
      }
      try {
        const result = await fn();
        consecutiveFailures = 0;
        state = "closed";
        return result;
      } catch (error) {
        if (failureToCount(error, shouldCount)) {
          consecutiveFailures += 1;
          if (state === "half_open" || consecutiveFailures >= failureThreshold) {
            state = "open";
            openedAt = now();
          }
        }
        throw error;
      }
    },
  };
}
