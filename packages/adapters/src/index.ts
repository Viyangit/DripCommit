export const packageName = "@dripcommit/adapters" as const;

export { createExecaGit, gitChildEnv, type ExecaGitOptions } from "./git/execaGit.js";

export {
  CircuitOpenError,
  RetriesExhaustedError,
  RetryAfterTooLargeError,
  computeBackoffDelayMs,
  createCircuitBreaker,
  getHttpStatus,
  getRetryAfterMs,
  isCircuitFailure,
  isClientAuthOrNotFound,
  isRetryableError,
  withExponentialBackoff,
  type BackoffOptions,
  type CircuitBreaker,
  type CircuitBreakerOptions,
  type CircuitState,
  type RetryAfterError,
} from "./resilience/index.js";

export {
  createGitHubClient,
  type GitHubClient,
  type GitHubClientOptions,
} from "./github/client.js";

export { createHttpLlm, type HttpLlmOptions } from "./llm/httpLlm.js";

export {
  createIoredisClient,
  createMemoryRedis,
  createRedisRepoLock,
  createRedisTokenBucket,
  RateLimitUnavailableError,
  RENEW_LUA,
  SAFE_RELEASE_LUA,
  TOKEN_BUCKET_LUA,
  type Clock as RedisClock,
  type RedisClient,
  type RedisRepoLockOptions,
  type RedisTokenBucket,
  type TakeResult,
  type TokenBucketOptions,
} from "./redis/index.js";

export { redactErrorMessage, redactSecrets } from "./security/redact.js";
