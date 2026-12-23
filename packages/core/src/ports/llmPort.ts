export interface LlmUsage {
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
}

export interface LlmRequest {
  prompt: string;
  /** JSON schema for structured output when the provider supports it. */
  schema?: unknown;
  timeoutMs: number;
  maxTokens: number;
  temperature: 0;
  signal?: AbortSignal;
}

export interface LlmResponse {
  text: string;
  usage?: LlmUsage;
}

export interface LlmPort {
  complete(request: LlmRequest): Promise<LlmResponse>;
}

export class LlmTimeoutError extends Error {
  override readonly name = "LlmTimeoutError";
}

export class LlmRateLimitError extends Error {
  override readonly name = "LlmRateLimitError";
}

export class LlmProviderError extends Error {
  override readonly name = "LlmProviderError";
}
