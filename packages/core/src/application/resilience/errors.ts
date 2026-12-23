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
    super(`Retry-After of ${retryAfterMs}ms exceeds max total wait ${maxTotalWaitMs}ms`);
    this.retryAfterMs = retryAfterMs;
    this.maxTotalWaitMs = maxTotalWaitMs;
  }
}

export interface RetryAfterError {
  retryAfterMs?: number;
  retryable?: boolean;
  status?: number;
}

export function getRetryAfterMs(error: unknown): number | undefined {
  if (error && typeof error === "object" && "retryAfterMs" in error) {
    const value = (error as RetryAfterError).retryAfterMs;
    return typeof value === "number" && value >= 0 ? value : undefined;
  }
  return undefined;
}

export function isRetryableError(error: unknown): boolean {
  if (error && typeof error === "object" && "retryable" in error) {
    return Boolean((error as RetryAfterError).retryable);
  }
  if (error instanceof Error) {
    return /timeout|ECONNRESET|ETIMEDOUT|EAI_AGAIN|429|rate.?limit/i.test(error.message);
  }
  return false;
}
