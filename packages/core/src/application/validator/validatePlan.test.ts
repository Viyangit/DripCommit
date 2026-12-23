import { describe, expect, it, vi } from "vitest";
import { createPlan, type Plan } from "../../domain/planStateMachine.js";
import { createMemoryPrefixCache } from "./cache.js";
import { findForwardDependencyIssues } from "./dependencyOrder.js";
import { firstFiftyLines } from "./preview.js";
import { formatValidateReportTable } from "./reportTable.js";
import type { CommandRunner, WorktreeFactory } from "./types.js";
import { validatePlan } from "./validatePlan.js";

function brokenForwardDepPlan(): Plan {
  return createPlan({
    id: "broken-deps",
    commitGroups: [
      {
        index: 0,
        message: "feat: add app entry",
        files: ["src/app.ts"],
        verificationCommand: "node -e \"require('fs').accessSync('src/app.ts')\"",
      },
      {
        index: 1,
        message: "feat: add util",
        files: ["src/util.ts"],
        verificationCommand: "node -e \"require('fs').accessSync('src/util.ts')\"",
      },
      {
        index: 2,
        message: "feat: add helper used too early",
        files: ["src/helper.ts"],
        verificationCommand: "node -e \"require('fs').accessSync('src/helper.ts')\"",
      },
    ],
  });
}

function brokenForwardContents(): Map<string, string> {
  return new Map([
    // Commit 0 imports helper that only appears in commit 2
    ["src/app.ts", `import { help } from "./helper.js";\nexport const app = help();\n`],
    ["src/util.ts", `export const util = 1;\n`],
    ["src/helper.ts", `export function help() { return "ok"; }\n`],
  ]);
}

function memoryWorktrees(): WorktreeFactory {
  return {
    async withTempWorktree(fn) {
      const written: Array<{ path: string; content: string }> = [];
      return fn({
        cwd: "/tmp/fake-validate",
        async writeFiles(files) {
          written.splice(0, written.length, ...files);
        },
      });
    },
  };
}

describe("firstFiftyLines", () => {
  it("truncates after 50 lines", () => {
    const lines = Array.from({ length: 60 }, (_, i) => `L${i}`).join("\n");
    const preview = firstFiftyLines(lines);
    expect(preview.split("\n").length).toBe(51); // 50 lines + ellipsis marker line
    expect(preview.endsWith("…")).toBe(true);
  });
});

describe("findForwardDependencyIssues", () => {
  it("detects commit 0 depending on a file from commit 2 and suggests reorder", () => {
    const plan = brokenForwardDepPlan();
    const issues = findForwardDependencyIssues(plan, brokenForwardContents());
    expect(issues.length).toBeGreaterThanOrEqual(1);
    const issue = issues[0]!;
    expect(issue.fromCommit).toBe(0);
    expect(issue.dependsOnCommit).toBe(2);
    expect(issue.dependencyPath).toBe("src/helper.ts");
    expect(issue.suggestion).toMatch(/Move/);
  });
});

describe("validatePlan", () => {
  it("reports a deliberately broken plan: forward deps + failing command", async () => {
    const plan = createPlan({
      id: "broken-plan",
      commitGroups: [
        {
          index: 0,
          message: "feat: entry imports future file",
          files: ["src/app.ts"],
          verificationCommand: "node -e \"process.exit(0)\"",
        },
        {
          index: 1,
          message: "test: deliberately fail",
          files: ["src/fail.ts"],
          verificationCommand: "node -e \"console.error('boom'); process.exit(1)\"",
        },
        {
          index: 2,
          message: "feat: late dependency",
          files: ["src/helper.ts"],
          verificationCommand: "node -e \"process.exit(0)\"",
        },
      ],
    });
    const contents = new Map([
      ["src/app.ts", `import { help } from "./helper.js";\n`],
      ["src/fail.ts", `export const x = 1;\n`],
      ["src/helper.ts", `export function help() { return 1; }\n`],
    ]);

    const runner: CommandRunner = {
      async run(command) {
        if (command.includes("process.exit(1)")) {
          return { exitCode: 1, output: "boom\n", timedOut: false };
        }
        return { exitCode: 0, output: "ok\n", timedOut: false };
      },
    };

    const report = await validatePlan(plan, contents, {
      runner,
      worktrees: memoryWorktrees(),
      cache: createMemoryPrefixCache(),
    });

    expect(report.ok).toBe(false);
    expect(report.dependencyIssues.some((i) => i.fromCommit === 0 && i.dependsOnCommit === 2)).toBe(
      true,
    );
    expect(report.steps.map((s) => s.status)).toEqual(["pass", "fail", "pass"]);
    expect(report.steps[1]!.outputPreview).toContain("boom");

    const table = formatValidateReportTable(report);
    expect(table).toContain("STATUS");
    expect(table).toContain("fail");
    expect(table).toContain("Dependency order issues:");
    expect(table).toContain("Result: FAIL");
  });

  it("marks hanging commands as timeout", async () => {
    const plan = createPlan({
      id: "hang",
      commitGroups: [
        {
          index: 0,
          message: "chore: hang",
          files: ["a.ts"],
          verificationCommand: "sleep 999",
        },
      ],
    });
    const runner: CommandRunner = {
      async run() {
        return { exitCode: 124, output: "killed by timeout\n", timedOut: true };
      },
    };
    const report = await validatePlan(plan, new Map([["a.ts", "export {};\n"]]), {
      runner,
      worktrees: memoryWorktrees(),
      cache: createMemoryPrefixCache(),
      timeoutMs: 50,
    });
    expect(report.ok).toBe(false);
    expect(report.steps[0]!.status).toBe("timeout");
  });

  it("skips none commands and caches unchanged prefixes", async () => {
    const plan = createPlan({
      id: "cache-demo",
      commitGroups: [
        {
          index: 0,
          message: "chore: skip",
          files: ["a.ts"],
          verificationCommand: "none",
        },
        {
          index: 1,
          message: "chore: build",
          files: ["b.ts"],
          verificationCommand: "echo build",
        },
      ],
    });
    const contents = new Map([
      ["a.ts", "a"],
      ["b.ts", "b"],
    ]);
    const run = vi.fn(async () => ({ exitCode: 0, output: "build\n", timedOut: false }));
    const runner: CommandRunner = { run };
    const cache = createMemoryPrefixCache();

    const first = await validatePlan(plan, contents, {
      runner,
      worktrees: memoryWorktrees(),
      cache,
    });
    expect(first.steps[0]!.status).toBe("skipped");
    expect(first.steps[1]!.status).toBe("pass");
    expect(run).toHaveBeenCalledTimes(1);

    const second = await validatePlan(plan, contents, {
      runner,
      worktrees: memoryWorktrees(),
      cache,
    });
    expect(second.steps[1]!.status).toBe("cached_pass");
    expect(second.steps[1]!.cacheHit).toBe(true);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("materializes cumulative files into the worktree for each step", async () => {
    const seen: string[][] = [];
    const worktrees: WorktreeFactory = {
      async withTempWorktree(fn) {
        return fn({
          cwd: "/tmp/cum",
          async writeFiles(files) {
            seen.push(files.map((f) => f.path).sort());
          },
        });
      },
    };
    const plan = createPlan({
      id: "cum",
      commitGroups: [
        {
          index: 0,
          message: "a",
          files: ["a.ts"],
          verificationCommand: "true",
        },
        {
          index: 1,
          message: "b",
          files: ["b.ts"],
          verificationCommand: "true",
        },
      ],
    });
    await validatePlan(
      plan,
      new Map([
        ["a.ts", "1"],
        ["b.ts", "2"],
      ]),
      {
        runner: { async run() { return { exitCode: 0, output: "", timedOut: false }; } },
        worktrees,
        cache: createMemoryPrefixCache(),
      },
    );
    expect(seen[0]).toEqual(["a.ts"]);
    expect(seen[1]).toEqual(["a.ts", "b.ts"]);
  });
});
