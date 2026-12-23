import { describe, expect, it } from "vitest";
import {
  createCircuitBreaker,
  createGitHubClient,
  createHttpLlm,
  createMemoryRedis,
  createRedisRepoLock,
  createRedisTokenBucket,
  packageName,
} from "./index.js";

describe("@dripcommit/adapters", () => {
  it("exports resilience and hosted adapter factories", () => {
    expect(packageName).toBe("@dripcommit/adapters");
    expect(typeof createCircuitBreaker).toBe("function");
    expect(typeof createGitHubClient).toBe("function");
    expect(typeof createHttpLlm).toBe("function");
    expect(typeof createMemoryRedis).toBe("function");
    expect(typeof createRedisTokenBucket).toBe("function");
    expect(typeof createRedisRepoLock).toBe("function");
  });
});

