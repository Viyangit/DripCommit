import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

async function collectTsFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await collectTsFiles(full)));
    } else if (entry.name.endsWith(".ts")) {
      files.push(full);
    }
  }
  return files;
}

describe("CLI import boundary", () => {
  it("imports only @dripcommit/core from workspace packages", async () => {
    const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
    const files = await collectTsFiles(root);
    const violations: string[] = [];
    for (const file of files) {
      const source = await readFile(file, "utf8");
      const imports = [...source.matchAll(/from\s+["']([^"']+)["']/g)].map((m) => m[1]!);
      for (const spec of imports) {
        if (spec.startsWith("@dripcommit/") && spec !== "@dripcommit/core") {
          violations.push(`${path.relative(root, file)} → ${spec}`);
        }
      }
    }
    expect(violations).toEqual([]);
  });
});
