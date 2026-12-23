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
    // Run explicitly in the Linux CI redis-testcontainers job (must not silently skip).
    exclude: ["**/redis.testcontainers.test.ts"],
  },
});

