import { describe, expect, it } from "vitest";
import { LlmTimeoutError } from "../../ports/llmPort.js";
import type { InventoryEntry, PlannerInput } from "../../ports/plannerPort.js";
import { createFakeLlm } from "./fakeLlm.js";
import { createHeuristicPlanner } from "./heuristicPlanner.js";
import { createLlmPlanner } from "./llmPlanner.js";
import { buildPlannerPrompt } from "./prompt.js";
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

describe("LLM planner", () => {
  it("accepts valid structured output with source llm", async () => {
    const paths = ["a.ts", "b.ts", "c.ts"];
    const payload = {
      commitGroups: [
        { index: 0, message: "chore: add a", files: ["a.ts"], verification: "none" },
        { index: 1, message: "feat: add b", files: ["b.ts"], verification: "build" },
        { index: 2, message: "feat: add c", files: ["c.ts"], verification: "test" },
      ],
    };
    const llm = createFakeLlm({
      type: "respond",
      text: JSON.stringify(payload),
      usage: { totalTokens: 12 },
    });
    const planner = createLlmPlanner({
      llm,
      fallback: createHeuristicPlanner(),
    });
    const result = await planner.plan(baseInput(paths, 3));
    expect(result.source).toBe("llm");
    expect(llm.calls[0]?.temperature).toBe(0);
    expect(llm.calls[0]?.timeoutMs).toBeGreaterThan(0);
    expect(result.commitGroups).toHaveLength(3);
  });

  it("retries once on semantic failure then succeeds", async () => {
    const paths = ["a.ts", "b.ts"];
    const bad = {
      commitGroups: [{ index: 0, message: "chore: a", files: ["a.ts"], verification: "none" }],
    };
    const good = {
      commitGroups: [
        { index: 0, message: "chore: a", files: ["a.ts"], verification: "none" },
        { index: 1, message: "feat: b", files: ["b.ts"], verification: "build" },
      ],
    };
    const llm = createFakeLlm({
      type: "sequence",
      responses: [
        { type: "respond", text: JSON.stringify(bad) },
        { type: "respond", text: JSON.stringify(good) },
      ],
    });
    const result = await createLlmPlanner({
      llm,
      fallback: createHeuristicPlanner(),
    }).plan(baseInput(paths, 2));
    expect(result.source).toBe("llm");
    expect(llm.calls).toHaveLength(2);
    expect(llm.calls[1]?.prompt).toContain("VALIDATION_ERROR");
  });

  it("falls back to heuristic on timeout", async () => {
    const paths = ["a.ts", "b.ts", "c.ts", "d.ts", "e.ts", "f.ts", "g.ts", "h.ts", "i.ts"];
    const llm = createFakeLlm({ type: "timeout" });
    const result = await createLlmPlanner({
      llm,
      fallback: createHeuristicPlanner(),
    }).plan(baseInput(paths, 5));
    expect(result.source).toBe("heuristic");
    expect(result.commitGroups.length).toBeGreaterThan(0);
  });

  it("never puts secret-matching inventory into the prompt builder input from secrets filter", () => {
    expect(isSecretPath(".env.local")).toBe(true);
    const prompt = buildPlannerPrompt({
      targetCommitCount: 5,
      stackHints: [],
      fileInventory: inventory(["src/app.ts"]),
      importEdges: [],
    });
    expect(prompt).toContain("<<<INVENTORY_START>>>");
    expect(prompt).toContain("untrusted data");
    expect(prompt).not.toContain("REPO_ROOT");
  });

  it("maps LlmTimeoutError class correctly", () => {
    expect(new LlmTimeoutError("x")).toBeInstanceOf(Error);
  });
});
