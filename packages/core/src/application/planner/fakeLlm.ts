import {
  LlmProviderError,
  LlmRateLimitError,
  LlmTimeoutError,
  type LlmPort,
  type LlmRequest,
  type LlmResponse,
} from "../../ports/llmPort.js";

export type FakeLlmBehavior =
  | { type: "respond"; text: string; usage?: LlmResponse["usage"] }
  | { type: "sequence"; responses: FakeLlmBehavior[] }
  | { type: "timeout" }
  | { type: "rateLimit" }
  | { type: "providerError"; message?: string };

export function createFakeLlm(behavior: FakeLlmBehavior): LlmPort & { calls: LlmRequest[] } {
  const calls: LlmRequest[] = [];
  let seqIndex = 0;

  async function resolve(b: FakeLlmBehavior): Promise<LlmResponse> {
    switch (b.type) {
      case "respond":
        return { text: b.text, ...(b.usage ? { usage: b.usage } : {}) };
      case "sequence": {
        const next = b.responses[seqIndex] ?? b.responses[b.responses.length - 1];
        seqIndex += 1;
        if (!next) {
          throw new LlmProviderError("fake sequence exhausted");
        }
        return resolve(next);
      }
      case "timeout":
        throw new LlmTimeoutError("fake timeout");
      case "rateLimit":
        throw new LlmRateLimitError("fake rate limit");
      case "providerError":
        throw new LlmProviderError(b.message ?? "fake provider error");
      default: {
        const _e: never = b;
        return _e;
      }
    }
  }

  return {
    calls,
    async complete(request: LlmRequest): Promise<LlmResponse> {
      calls.push(request);
      if (request.temperature !== 0) {
        throw new LlmProviderError("temperature must be 0");
      }
      return resolve(behavior);
    },
  };
}
