import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { InventoryEntry, PlannerInput } from "../../ports/plannerPort.js";
import { createHeuristicPlanner } from "./heuristicPlanner.js";
import { buildInventoryFromRepo } from "./inventory.js";
import { sanitizeCommitMessage } from "./sanitize.js";
import { contentMatchesSecret, isSecretPath } from "./secrets.js";
import { semanticValidatePlan } from "./semanticValidate.js";

function inventory(paths: string[]): InventoryEntry[] {
  return paths.map((path) => ({ path, kind: "text" as const, bytes: 10, preview: "x" }));
}

function baseInput(paths: string[], target = 5): PlannerInput {
  return {
    files: inventory(paths),
    importEdges: [],
    stackHints: ["node"],
    targetCommitCount: target,
  };
}

describe("sanitizeCommitMessage", () => {
  it("collapses newlines and caps at 72 chars", () => {
    const msg = sanitizeCommitMessage(`feat: hello\nworld ${"x".repeat(80)}`);
    expect(msg.includes("\n")).toBe(false);
    expect(msg.length).toBeLessThanOrEqual(72);
  });
});

describe("secrets", () => {
  it("detects secret paths and content", () => {
    expect(isSecretPath(".env")).toBe(true);
    expect(isSecretPath("src/app.ts")).toBe(false);
    expect(contentMatchesSecret("AKIAIOSFODNN7EXAMPLE12")).toBe(true);
  });

  it("keeps secret paths and secret-looking content out of the inventory", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "drip-inv-"));
    try {
      await writeFile(path.join(root, ".env"), "TOKEN=abc\n");
      await writeFile(path.join(root, "keys.txt"), "aws AKIAIOSFODNN7EXAMPLE12\n");
      await writeFile(path.join(root, "app.ts"), "export const x = 1;\n");
      const built = await buildInventoryFromRepo(root);
      expect(built.files.map((f) => f.path)).toEqual(["app.ts"]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("semanticValidatePlan", () => {
  it("requires exact inventory cover and contiguous indexes", () => {
    const files = inventory(["a.ts", "b.ts"]);
    const errors = semanticValidatePlan(
      [
        {
          index: 0,
          message: "chore: a",
          files: ["a.ts"],
          verification: "none",
        },
      ],
      files,
    );
    expect(errors.some((e) => e.includes("missing"))).toBe(true);
  });
});

describe("heuristic planner", () => {
  it("partitions every inventory file exactly once", async () => {
    const paths = [
      "package.json",
      "pnpm-lock.yaml",
      "src/a.ts",
      "src/b.ts",
      "tests/a.test.ts",
      "README.md",
    ];
    const result = await createHeuristicPlanner().plan(baseInput(paths, 5));
    expect(result.source).toBe("heuristic");
    const all = result.commitGroups.flatMap((g) => g.files).sort();
    expect(all).toEqual([...paths].sort());
    expect(new Set(all).size).toBe(paths.length);
    expect(semanticValidatePlan(result.commitGroups, inventory(paths))).toEqual([]);
  });
});
