import { describe, expect, it, vi } from "vitest";
import { createCircuitBreaker, CircuitOpenError } from "../resilience/index.js";
import { createGitHubClient } from "./client.js";

function jsonResponse(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

describe("GitHub adapter throttling", () => {
  it("honours Retry-After on 429", async () => {
    let calls = 0;
    const sleep = vi.fn(async () => undefined);
    const fetchMock = vi.fn(async () => {
      calls += 1;
      if (calls === 1) {
        return jsonResponse(
          429,
          { message: "API rate limit exceeded" },
          {
            "retry-after": "1",
            "x-ratelimit-remaining": "0",
            "x-ratelimit-reset": String(Math.floor(Date.now() / 1000) + 1),
          },
        );
      }
      return jsonResponse(200, { full_name: "acme/app" });
    });

    const client = createGitHubClient({
      auth: "token",
      baseUrl: "https://api.github.test",
      fetch: fetchMock as unknown as typeof fetch,
      breaker: createCircuitBreaker({ failureThreshold: 10 }),
      backoff: { maxAttempts: 3, baseDelayMs: 1, sleep, random: () => 0 },
      maxThrottleRetries: 2,
    });

    const data = await client.getRepository("acme", "app");
    expect(data).toMatchObject({ full_name: "acme/app" });
    expect(calls).toBeGreaterThanOrEqual(2);
  });

  it("retries secondary rate limit", async () => {
    let calls = 0;
    const fetchMock = vi.fn(async () => {
      calls += 1;
      if (calls <= 1) {
        return jsonResponse(
          403,
          { message: "You have exceeded a secondary rate limit" },
          {
            "retry-after": "1",
            "x-ratelimit-remaining": "10",
          },
        );
      }
      return jsonResponse(200, { full_name: "acme/app" });
    });

    const client = createGitHubClient({
      auth: "token",
      baseUrl: "https://api.github.test",
      fetch: fetchMock as unknown as typeof fetch,
      breaker: createCircuitBreaker({ failureThreshold: 10 }),
      backoff: {
        maxAttempts: 2,
        baseDelayMs: 1,
        sleep: async () => undefined,
        random: () => 0,
      },
      maxThrottleRetries: 3,
    });

    const data = await client.getRepository("acme", "app");
    expect(data).toMatchObject({ full_name: "acme/app" });
    expect(calls).toBeGreaterThanOrEqual(2);
  });

  it("401 does not open the circuit", async () => {
    const breaker = createCircuitBreaker({ failureThreshold: 1, cooldownMs: 10_000 });
    const client = createGitHubClient({
      auth: "token",
      baseUrl: "https://api.github.test",
      fetch: (async () =>
        jsonResponse(401, { message: "bad credentials" })) as unknown as typeof fetch,
      breaker,
      enableRetryPlugin: false,
      maxThrottleRetries: 0,
      backoff: { maxAttempts: 1, sleep: async () => undefined },
    });
    await expect(client.getRepository("a", "b")).rejects.toSatisfy(
      (e: unknown) => (e as { status?: number }).status === 401,
    );
    expect(breaker.state).toBe("closed");
  });

  it("opens circuit after consecutive failures", async () => {
    let t = 0;
    const breaker = createCircuitBreaker({
      failureThreshold: 2,
      cooldownMs: 1000,
      now: () => t,
    });
    const fetchMock = vi.fn(async () => jsonResponse(500, { message: "boom" }));

    const client = createGitHubClient({
      auth: "token",
      baseUrl: "https://api.github.test",
      fetch: fetchMock as unknown as typeof fetch,
      breaker,
      enableRetryPlugin: false,
      maxThrottleRetries: 0,
      backoff: {
        maxAttempts: 1,
        baseDelayMs: 1,
        sleep: async () => undefined,
        random: () => 0,
      },
    });

    await expect(client.getRepository("acme", "app")).rejects.toBeTruthy();
    await expect(client.getRepository("acme", "app")).rejects.toBeTruthy();
    expect(breaker.state).toBe("open");
    await expect(client.getRepository("acme", "app")).rejects.toBeInstanceOf(CircuitOpenError);
  });
});
