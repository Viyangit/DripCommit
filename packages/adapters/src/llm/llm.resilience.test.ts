import { LlmRateLimitError, LlmTimeoutError } from "@dripcommit/core";
import { describe, expect, it, vi } from "vitest";
import {
  createCircuitBreaker,
  CircuitOpenError,
  RetriesExhaustedError,
} from "../resilience/index.js";
import { createHttpLlm } from "./httpLlm.js";
import { createGitHubClient } from "../github/client.js";

describe("HTTP LLM resilience", () => {
  it("honours 429 Retry-After", async () => {
    let calls = 0;
    const sleep = vi.fn(async () => undefined);
    const fetchMock = vi.fn(async () => {
      calls += 1;
      if (calls === 1) {
        return new Response("rate limited", {
          status: 429,
          headers: { "retry-after": "2" },
        });
      }
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: '{"ok":true}' } }],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });

    const llm = createHttpLlm({
      baseUrl: "https://llm.test/v1",
      fetch: fetchMock as unknown as typeof fetch,
      breaker: createCircuitBreaker({ failureThreshold: 10 }),
      backoff: { maxAttempts: 3, baseDelayMs: 1, sleep, random: () => 0, maxTotalWaitMs: 10_000 },
    });

    const result = await llm.complete({
      prompt: "hi",
      timeoutMs: 5_000,
      maxTokens: 100,
      temperature: 0,
    });
    expect(result.text).toContain("ok");
    expect(sleep).toHaveBeenCalledWith(2000);
  });

  it("does not blindly retry timed-out writes; timeouts open the circuit", async () => {
    let t = 0;
    const breaker = createCircuitBreaker({
      failureThreshold: 2,
      cooldownMs: 5_000,
      now: () => t,
    });
    const fetchMock = vi.fn(async () => {
      const err = new Error("The operation was aborted");
      err.name = "AbortError";
      throw err;
    });

    const llm = createHttpLlm({
      baseUrl: "https://llm.test/v1",
      fetch: fetchMock as unknown as typeof fetch,
      breaker,
      backoff: {
        maxAttempts: 3,
        baseDelayMs: 1,
        sleep: async () => undefined,
        random: () => 0,
      },
    });

    await expect(
      llm.complete({ prompt: "x", timeoutMs: 10, maxTokens: 10, temperature: 0 }),
    ).rejects.toBeInstanceOf(LlmTimeoutError);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await expect(
      llm.complete({ prompt: "x", timeoutMs: 10, maxTokens: 10, temperature: 0 }),
    ).rejects.toBeInstanceOf(LlmTimeoutError);

    expect(breaker.state).toBe("open");
    await expect(
      llm.complete({ prompt: "x", timeoutMs: 10, maxTokens: 10, temperature: 0 }),
    ).rejects.toBeInstanceOf(CircuitOpenError);
  });

  it("surfaces LlmRateLimitError when retries exhausted on persistent 429", async () => {
    const fetchMock = vi.fn(
      async () => new Response("nope", { status: 429, headers: { "retry-after": "1" } }),
    );
    const llm = createHttpLlm({
      baseUrl: "https://llm.test/v1",
      fetch: fetchMock as unknown as typeof fetch,
      breaker: createCircuitBreaker({ failureThreshold: 10 }),
      backoff: {
        maxAttempts: 2,
        sleep: async () => undefined,
        random: () => 0,
        baseDelayMs: 1,
        maxTotalWaitMs: 10_000,
      },
    });

    try {
      await llm.complete({ prompt: "x", timeoutMs: 1000, maxTokens: 10, temperature: 0 });
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(RetriesExhaustedError);
      expect((error as RetriesExhaustedError).causeError).toBeInstanceOf(LlmRateLimitError);
    }
  });

  it("GitHub and LLM breakers are independent", async () => {
    const ghBreaker = createCircuitBreaker({ failureThreshold: 1, cooldownMs: 60_000 });
    const llmBreaker = createCircuitBreaker({ failureThreshold: 5, cooldownMs: 60_000 });

    const gh = createGitHubClient({
      auth: "token",
      baseUrl: "https://api.github.test",
      fetch: (async () =>
        new Response("{}", { status: 500, headers: { "content-type": "application/json" } })) as unknown as typeof fetch,
      breaker: ghBreaker,
      enableRetryPlugin: false,
      maxThrottleRetries: 0,
      backoff: { maxAttempts: 1, sleep: async () => undefined },
    });
    await expect(gh.getRepository("a", "b")).rejects.toBeTruthy();
    expect(ghBreaker.state).toBe("open");
    expect(llmBreaker.state).toBe("closed");

    const llm = createHttpLlm({
      baseUrl: "https://llm.test/v1",
      fetch: (async () =>
        new Response(JSON.stringify({ choices: [{ message: { content: "ok" } }] }), {
          status: 200,
        })) as unknown as typeof fetch,
      breaker: llmBreaker,
      backoff: { maxAttempts: 1 },
    });
    await expect(
      llm.complete({ prompt: "x", timeoutMs: 1000, maxTokens: 10, temperature: 0 }),
    ).resolves.toMatchObject({ text: "ok" });
    expect(llmBreaker.state).toBe("closed");
    expect(ghBreaker.state).toBe("open");
  });
});
