import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const root = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      "@dripcommit/core": path.join(root, "packages/core/src/index.ts"),
      "@dripcommit/cli": path.join(root, "packages/cli/src/index.ts"),
    },
  },
  test: {
    include: ["packages/*/src/**/*.test.ts"],
    // Needs Docker; the redis-testcontainers CI job sets DRIP_TESTCONTAINERS=1 and must not skip.
    exclude: [
      "**/node_modules/**",
      "**/dist/**",
      ...(process.env.DRIP_TESTCONTAINERS === "1" ? [] : ["**/redis.testcontainers.test.ts"]),
    ],
  },
});

