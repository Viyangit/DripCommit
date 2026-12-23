import {
  LlmProviderError,
  LlmRateLimitError,
  LlmTimeoutError,
  type LlmPort,
  type LlmRequest,
  type LlmResponse,
} from "@dripcommit/core";
import {
  createCircuitBreaker,
  type CircuitBreaker,
  withExponentialBackoff,
  type BackoffOptions,
  isRetryableError,
} from "../resilience/index.js";
import { redactSecrets } from "../security/redact.js";

export interface HttpLlmOptions {
  baseUrl: string;
  apiKey?: string;
  model?: string;
  fetch?: typeof fetch;
  breaker?: CircuitBreaker;
  backoff?: BackoffOptions;
}

class RetryableLlmRateLimitError extends LlmRateLimitError {
  retryable = true;
  status = 429;
  retryAfterMs?: number;
  constructor(message: string, retryAfterMs?: number) {
    super(redactSecrets(message));
    if (retryAfterMs !== undefined) {
      this.retryAfterMs = retryAfterMs;
    }
  }
}

class RetryableLlmTimeoutError extends LlmTimeoutError {
  retryable = true;
}

class NonRetryableLlmHttpError extends LlmProviderError {
  retryable = false;
  status: number;
  constructor(status: number, message: string) {
    super(redactSecrets(message));
    this.status = status;
  }
}

function parseRetryAfterMs(header: string | null): number | undefined {
  if (!header) {
    return undefined;
  }
  const asInt = Number.parseInt(header, 10);
  if (Number.isFinite(asInt)) {
    return asInt * 1000;
  }
  const when = Date.parse(header);
  if (Number.isFinite(when)) {
    return Math.max(0, when - Date.now());
  }
  return undefined;
}

/**
 * OpenAI-compatible chat completions LLM adapter with backoff + circuit breaker.
 * Chat completions are treated as non-idempotent writes: after a timeout we do not
 * blindly retry; only explicit 429 (with Retry-After) is retried.
 */
export function createHttpLlm(options: HttpLlmOptions): LlmPort {
  const fetchFn = options.fetch ?? fetch;
  const model = options.model ?? "gpt-4o-mini";
  const breaker =
    options.breaker ??
    createCircuitBreaker({ failureThreshold: 5, cooldownMs: 30_000 });
  const backoff: BackoffOptions = {
    maxAttempts: 3,
    baseDelayMs: 100,
    maxTotalWaitMs: 60_000,
    ...options.backoff,
  };

  async function once(request: LlmRequest): Promise<LlmResponse> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), request.timeoutMs);
    if (request.signal) {
      request.signal.addEventListener("abort", () => controller.abort(), { once: true });
    }

    try {
      const headers: Record<string, string> = {
        "content-type": "application/json",
      };
      if (options.apiKey) {
        headers.authorization = `Bearer ${options.apiKey}`;
      }

      const response = await fetchFn(`${options.baseUrl.replace(/\/$/, "")}/chat/completions`, {
        method: "POST",
        headers,
        signal: controller.signal,
        body: JSON.stringify({
          model,
          temperature: request.temperature,
          max_tokens: request.maxTokens,
          messages: [{ role: "user", content: request.prompt }],
          ...(request.schema
            ? {
                response_format: {
                  type: "json_schema",
                  json_schema: { name: "drip_plan", schema: request.schema, strict: true },
                },
              }
            : {}),
        }),
      });

      if (response.status === 401 || response.status === 403 || response.status === 404) {
        throw new NonRetryableLlmHttpError(response.status, `LLM HTTP ${response.status}`);
      }
      if (response.status === 429) {
        throw new RetryableLlmRateLimitError(
          "LLM rate limited",
          parseRetryAfterMs(response.headers.get("retry-after")),
        );
      }
      if (!response.ok) {
        const body = redactSecrets(await response.text().catch(() => ""));
        const err = new LlmProviderError(`LLM HTTP ${response.status}: ${body.slice(0, 200)}`);
        Object.assign(err, {
          status: response.status,
          retryable: response.status >= 500,
        });
        throw err;
      }

      const json = (await response.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
        usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
      };
      const text = json.choices?.[0]?.message?.content;
      if (typeof text !== "string") {
        throw new LlmProviderError("LLM response missing content");
      }
      return {
        text,
        ...(json.usage
          ? {
              usage: {
                ...(json.usage.prompt_tokens !== undefined
                  ? { inputTokens: json.usage.prompt_tokens }
                  : {}),
                ...(json.usage.completion_tokens !== undefined
                  ? { outputTokens: json.usage.completion_tokens }
                  : {}),
                ...(json.usage.total_tokens !== undefined
                  ? { totalTokens: json.usage.total_tokens }
                  : {}),
              },
            }
          : {}),
      };
    } catch (error) {
      if (
        error instanceof LlmRateLimitError ||
        error instanceof LlmProviderError ||
        error instanceof LlmTimeoutError
      ) {
        throw error;
      }
      if (
        (error instanceof Error && error.name === "AbortError") ||
        (error instanceof Error && /aborted|timeout/i.test(error.message))
      ) {
        // Timeouts on writes are not blindly retried (idempotency).
        throw new LlmTimeoutError();
      }
      throw new LlmProviderError(redactSecrets(error instanceof Error ? error.message : String(error)), {
        cause: error,
      });
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    async complete(request: LlmRequest): Promise<LlmResponse> {
      return breaker.execute(() =>
        withExponentialBackoff(() => once(request), {
          ...backoff,
          isRetryable: (error) =>
            // Only rate limits are retried for non-idempotent completions.
            error instanceof LlmRateLimitError && isRetryableError(error),
        }),
      );
    },
  };
}
