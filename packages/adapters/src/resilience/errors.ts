export class CircuitOpenError extends Error {
  override readonly name = "CircuitOpenError";
  constructor(message = "circuit breaker is open") {
    super(message);
  }
}

export class RetriesExhaustedError extends Error {
  override readonly name = "RetriesExhaustedError";
  readonly causeError: unknown;
  constructor(message: string, causeError: unknown) {
    super(message, { cause: causeError });
    this.causeError = causeError;
  }
}

export class RetryAfterTooLargeError extends Error {
  override readonly name = "RetryAfterTooLargeError";
  readonly retryAfterMs: number;
  readonly maxTotalWaitMs: number;
  constructor(retryAfterMs: number, maxTotalWaitMs: number) {
    super(
      `Retry-After of ${retryAfterMs}ms exceeds max total wait ${maxTotalWaitMs}ms`,
    );
    this.retryAfterMs = retryAfterMs;
    this.maxTotalWaitMs = maxTotalWaitMs;
  }
}

export interface RetryAfterError {
  retryAfterMs?: number;
  retryable?: boolean;
  status?: number;
}

export function getHttpStatus(error: unknown): number | undefined {
  if (error && typeof error === "object" && "status" in error) {
    const status = (error as { status?: unknown }).status;
    return typeof status === "number" ? status : undefined;
  }
  return undefined;
}

export function getRetryAfterMs(error: unknown): number | undefined {
  if (error && typeof error === "object" && "retryAfterMs" in error) {
    const value = (error as RetryAfterError).retryAfterMs;
    return typeof value === "number" && value >= 0 ? value : undefined;
  }
  return undefined;
}

/** True when a 403 looks like a GitHub secondary/primary rate limit signal. */
export function isRateLimitForbidden(error: unknown): boolean {
  const status = getHttpStatus(error);
  if (status !== 403) {
    return false;
  }
  if (getRetryAfterMs(error) !== undefined) {
    return true;
  }
  const message =
    error instanceof Error
      ? error.message
      : error && typeof error === "object" && "message" in error
        ? String((error as { message?: unknown }).message ?? "")
        : "";
  return /rate.?limit|secondary rate|abuse.?detect|retry later/i.test(message);
}

/**
 * 401 / permission 403 / 404 fail immediately and must not count toward the circuit.
 * Rate-limit 403s (Retry-After or rate-limit message) are NOT included here.
 */
export function isClientAuthOrNotFound(error: unknown): boolean {
  const status = getHttpStatus(error);
  if (status === 401 || status === 404) {
    return true;
  }
  if (status === 403) {
    return !isRateLimitForbidden(error);
  }
  return false;
}

/** Only 429, 5xx, and timeouts count as circuit failures / retryable transport errors. */
export function isCircuitFailure(error: unknown): boolean {
  if (isClientAuthOrNotFound(error)) {
    return false;
  }
  const status = getHttpStatus(error);
  if (status === 429 || isRateLimitForbidden(error) || (status !== undefined && status >= 500)) {
    return true;
  }
  if (error instanceof Error) {
    const name = error.name;
    return (
      name === "LlmTimeoutError" ||
      name === "TimeoutError" ||
      name === "AbortError" ||
      /timeout|ECONNRESET|ETIMEDOUT|EAI_AGAIN/i.test(error.message)
    );
  }
  return false;
}

export function isRetryableError(error: unknown): boolean {
  if (isClientAuthOrNotFound(error)) {
    return false;
  }
  if (error && typeof error === "object" && "retryable" in error) {
    return Boolean((error as RetryAfterError).retryable);
  }
  return isCircuitFailure(error);
}
