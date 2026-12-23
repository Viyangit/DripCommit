import { Octokit } from "@octokit/core";
import { retry } from "@octokit/plugin-retry";
import { throttling } from "@octokit/plugin-throttling";
import {
  createCircuitBreaker,
  type CircuitBreaker,
  withExponentialBackoff,
  type BackoffOptions,
  CircuitOpenError,
  isClientAuthOrNotFound,
  isRetryableError,
  RetryAfterTooLargeError,
} from "../resilience/index.js";
import { redactErrorMessage, redactSecrets } from "../security/redact.js";

const DripOctokit = Octokit.plugin(throttling, retry);

export interface GitHubClientOptions {
  auth?: string;
  baseUrl?: string;
  /** Custom fetch passed to Octokit request options (tests). */
  fetch?: typeof fetch;
  breaker?: CircuitBreaker;
  backoff?: BackoffOptions;
  /** Max retries inside Octokit throttling callbacks. */
  maxThrottleRetries?: number;
  /** Disable @octokit/plugin-retry (useful for circuit tests). Default true. */
  enableRetryPlugin?: boolean;
}

export interface GitHubClient {
  request: Octokit["request"];
  getRepository(owner: string, repo: string): Promise<unknown>;
  readonly breaker: CircuitBreaker;
}

function routeMethod(route: unknown): string {
  if (typeof route === "string") {
    return route.split(/\s+/)[0]?.toUpperCase() ?? "GET";
  }
  return "GET";
}

function isIdempotentMethod(method: string): boolean {
  return method === "GET" || method === "HEAD" || method === "OPTIONS";
}

/**
 * Octokit client with throttling, plugin-retry for idempotent routes,
 * circuit breaker (429/5xx/timeouts only), and secret redaction.
 */
export function createGitHubClient(options: GitHubClientOptions = {}): GitHubClient {
  const maxThrottleRetries = options.maxThrottleRetries ?? 3;
  const breaker =
    options.breaker ??
    createCircuitBreaker({ failureThreshold: 5, cooldownMs: 30_000 });
  const backoff: BackoffOptions = {
    maxAttempts: 3,
    baseDelayMs: 50,
    maxTotalWaitMs: 60_000,
    ...options.backoff,
  };

  const octokit = new DripOctokit({
    ...(options.auth !== undefined ? { auth: options.auth } : {}),
    ...(options.baseUrl !== undefined ? { baseUrl: options.baseUrl } : {}),
    ...(options.fetch
      ? {
          request: {
            fetch: options.fetch,
          },
        }
      : {}),
    retry: {
      enabled: options.enableRetryPlugin !== false,
      doNotRetry: [401, 403, 404, 422],
    },
    throttle: {
      onRateLimit: (_retryAfter, _opts, _octokit, retryCount) => retryCount < maxThrottleRetries,
      onSecondaryRateLimit: (_retryAfter, _opts, _octokit, retryCount) =>
        retryCount < maxThrottleRetries,
      enabled: true,
    },
  });

  async function guardedRequest(
    ...args: Parameters<Octokit["request"]>
  ): ReturnType<Octokit["request"]> {
    const method = routeMethod(args[0]);
    const allowRetry = isIdempotentMethod(method);

    return breaker.execute(() =>
      withExponentialBackoff(
        async () => {
          try {
            return await octokit.request(...args);
          } catch (error) {
            const err = error as {
              status?: number;
              response?: { headers?: Record<string, string> };
              message?: string;
            };
            const status = err.status;
            const safeMessage = redactSecrets(err.message ?? `GitHub HTTP ${status ?? "?"}`);

            if (status === 401 || status === 404) {
              throw Object.assign(new Error(safeMessage), {
                status,
                retryable: false,
              });
            }
            const retryAfterHeader =
              err.response?.headers?.["retry-after"] ??
              err.response?.headers?.["Retry-After"];
            const seconds = retryAfterHeader
              ? Number.parseInt(String(retryAfterHeader), 10)
              : Number.NaN;
            const retryAfterMs = Number.isFinite(seconds) ? seconds * 1000 : undefined;
            const rateLimited403 =
              status === 403 &&
              (retryAfterMs !== undefined ||
                /rate.?limit|secondary rate|abuse.?detect|retry later/i.test(safeMessage));
            if (status === 403 && !rateLimited403) {
              throw Object.assign(new Error(safeMessage), {
                status,
                retryable: false,
              });
            }
            if (status === 429 || rateLimited403) {
              throw Object.assign(new Error(safeMessage), {
                status: status ?? 429,
                retryable: allowRetry,
                ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
              });
            }
            if (status !== undefined && status >= 500) {
              throw Object.assign(new Error(safeMessage), {
                status,
                retryable: allowRetry,
              });
            }
            throw Object.assign(new Error(redactErrorMessage(error)), {
              ...(status !== undefined ? { status } : {}),
              retryable: false,
            });
          }
        },
        {
          ...backoff,
          isRetryable: (e) => allowRetry && isRetryableError(e) && !isClientAuthOrNotFound(e),
        },
      ),
    );
  }

  return {
    breaker,
    request: guardedRequest as Octokit["request"],
    async getRepository(owner, repo) {
      const result = await guardedRequest("GET /repos/{owner}/{repo}", { owner, repo });
      return result.data;
    },
  };
}

export { CircuitOpenError, RetryAfterTooLargeError };
