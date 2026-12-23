import { describe, expect, it } from "vitest";
import { createGitHubClient } from "../github/client.js";
import { createCircuitBreaker } from "../resilience/index.js";
import { createHttpLlm } from "../llm/httpLlm.js";
import { redactSecrets } from "./redact.js";

describe("secret redaction", () => {
  it("tokens and auth headers never appear in errors or logs", async () => {
    const token = "ghp_abcdefghijklmnopqrstuvwxyz0123456789";
    const raw = `Authorization: Bearer ${token} failed for sk-abcdefghijklmnopqrstuvwxyz`;
    expect(redactSecrets(raw)).not.toContain(token);
    expect(redactSecrets(raw)).not.toContain("sk-abcdefghijklmnopqrstuvwxyz");
    expect(redactSecrets(raw)).toContain("[REDACTED]");

    const fetchMock = async () =>
      new Response(JSON.stringify({ message: `bad token ${token}` }), {
        status: 401,
        headers: { "content-type": "application/json" },
      });

    const gh = createGitHubClient({
      auth: token,
      baseUrl: "https://api.github.test",
      fetch: fetchMock as unknown as typeof fetch,
      breaker: createCircuitBreaker({ failureThreshold: 10 }),
      backoff: { maxAttempts: 1, sleep: async () => undefined },
      enableRetryPlugin: false,
      maxThrottleRetries: 0,
    });

    await expect(gh.getRepository("a", "b")).rejects.toSatisfy((err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err);
      return !msg.includes(token) && !msg.includes("ghp_");
    });

    const llm = createHttpLlm({
      baseUrl: "https://llm.test/v1",
      apiKey: "sk-abcdefghijklmnopqrstuvwxyz",
      fetch: async () =>
        new Response(`unauthorized sk-abcdefghijklmnopqrstuvwxyz`, { status: 401 }),
      breaker: createCircuitBreaker({ failureThreshold: 10 }),
      backoff: { maxAttempts: 1, sleep: async () => undefined },
    });

    await expect(
      llm.complete({ prompt: "x", timeoutMs: 1000, maxTokens: 10, temperature: 0 }),
    ).rejects.toSatisfy((err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err);
      return !msg.includes("sk-abcdefghijklmnopqrstuvwxyz");
    });
  });
});
