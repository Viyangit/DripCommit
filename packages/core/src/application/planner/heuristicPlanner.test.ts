import { describe, expect, it } from "vitest";
import { MAX_COMMITS, MAX_GROUP_FILES, planGroups } from "./heuristicPlanner.js";
import { detectRepoScripts, mapVerification } from "./mapVerification.js";

function summary(paths: string[]) {
  return planGroups(paths).map((g) => ({ message: g.message, files: g.files }));
}

function expectExactPartition(paths: string[]) {
  const all = planGroups(paths).flatMap((g) => g.files);
  expect([...all].sort()).toEqual([...new Set(paths)].sort());
  expect(new Set(all).size).toBe(all.length);
}

const TODO_API = [
  "package.json",
  "package-lock.json",
  "tsconfig.json",
  ".gitignore",
  "src/server.ts",
  "src/db.ts",
  "src/routes/todos.ts",
  "src/routes/health.ts",
  "tests/todos.test.ts",
  "tests/health.test.ts",
  "README.md",
  "docs/api.md",
];

describe("rule-based planner", () => {
  it("orders a Todo API as scaffold, source, tests, docs", () => {
    expect(summary(TODO_API)).toEqual([
      {
        message: "chore: add project tooling",
        files: [".gitignore", "package-lock.json", "package.json", "tsconfig.json"],
      },
      {
        message: "feat: add src",
        files: ["src/db.ts", "src/routes/health.ts", "src/routes/todos.ts", "src/server.ts"],
      },
      {
        message: "test: add tests",
        files: ["tests/health.test.ts", "tests/todos.test.ts"],
      },
      { message: "docs: add README and docs", files: ["README.md", "docs/api.md"] },
    ]);
  });

  it("keeps docs and notes apart and puts README with docs", () => {
    expect(summary(["README.md", "docs/guide.md", "notes/ideas.txt"])).toEqual([
      { message: "chore: add notes", files: ["notes/ideas.txt"] },
      { message: "docs: add README and docs", files: ["README.md", "docs/guide.md"] },
    ]);
  });

  it("gives each source folder its own commit, src then lib then app then the rest", () => {
    const messages = planGroups([
      "server/index.ts",
      "app/page.tsx",
      "lib/util.ts",
      "src/main.ts",
      "index.js",
    ]).map((g) => g.message);
    expect(messages).toEqual([
      "feat: add src and root files",
      "feat: add lib",
      "feat: add app",
      "feat: add server",
    ]);
  });

  it("treats colocated test files and LICENSE by rule, not by folder", () => {
    const groups = planGroups(["src/a.ts", "src/a.test.ts", "pkg/b_test.go", "LICENSE"]);
    expect(groups.map((g) => [g.message, g.files])).toEqual([
      ["feat: add src", ["src/a.ts"]],
      ["test: add tests", ["pkg/b_test.go", "src/a.test.ts"]],
      ["docs: add documentation", ["LICENSE"]],
    ]);
  });

  it("partitions every file exactly once and is deterministic", () => {
    const paths = [
      ...TODO_API,
      "scripts/seed.ts",
      "assets/logo.png",
      ".github/workflows/ci.yml",
      "src/models/todo.ts",
    ];
    expectExactPartition(paths);
    expect(planGroups([...paths].reverse())).toEqual(planGroups(paths));
  });

  it("never uses numeric counters in messages", () => {
    const paths = Array.from({ length: 40 }, (_, i) => `src/m${String(i).padStart(2, "0")}.ts`);
    for (const group of planGroups(paths)) {
      expect(group.message).not.toMatch(/\(\d+\)/);
    }
  });

  it(`splits a folder over ${MAX_GROUP_FILES} files by subfolder`, () => {
    const paths = [
      ...Array.from({ length: 10 }, (_, i) => `src/api/r${i}.ts`),
      ...Array.from({ length: 10 }, (_, i) => `src/ui/c${i}.tsx`),
    ];
    const groups = planGroups(paths);
    expect(groups.map((g) => g.message)).toEqual(["feat: add src/api", "feat: add src/ui"]);
    expect(groups.every((g) => g.files.length <= MAX_GROUP_FILES)).toBe(true);
    expectExactPartition(paths);
  });

  it("does not pack a split subfolder together with its siblings", () => {
    const paths = [
      ...Array.from({ length: 10 }, (_, i) => `packages/a/src/x/f${i}.ts`),
      ...Array.from({ length: 10 }, (_, i) => `packages/a/src/y/f${i}.ts`),
      "packages/b/index.ts",
      "packages/c/index.ts",
      "packages/a/src/x/f0.test.ts",
    ];
    const groups = planGroups(paths);
    expect(groups.map((g) => g.message)).toEqual([
      "feat: add packages/a/src/x",
      "feat: add packages/a/src/y",
      "feat: add packages",
      "test: add tests for packages/a/src/x",
    ]);
    expect(groups[2]!.files).toEqual(["packages/b/index.ts", "packages/c/index.ts"]);
  });

  it("adds (part n) when split groups share a message", () => {
    const paths = Array.from({ length: 20 }, (_, i) => `tests/t${String(i).padStart(2, "0")}/x.test.ts`);
    expect(planGroups(paths).map((g) => g.message)).toEqual([
      "test: add tests",
      "test: add tests (part 2)",
    ]);
  });

  it(`caps the plan at ${MAX_COMMITS} commits`, () => {
    const paths = Array.from({ length: 50 }, (_, i) => `mod${String(i).padStart(2, "0")}/index.ts`);
    const groups = planGroups(paths);
    expect(groups).toHaveLength(MAX_COMMITS);
    expect(groups.map((g) => g.index)).toEqual([...Array(MAX_COMMITS).keys()]);
    expectExactPartition(paths);
  });

  it("refuses to plan an empty file list", () => {
    expect(() => planGroups([])).toThrow(/Nothing to plan/);
  });
});

describe("verification", () => {
  it("picks keys by category", () => {
    const keys = planGroups(TODO_API).map((g) => g.verification);
    expect(keys).toEqual(["install", "build", "test", "none"]);
  });

  it("runs nothing when the repo has no package.json scripts", () => {
    const commands = planGroups(TODO_API).map((g) => mapVerification(g.verification, {}));
    expect(commands).toEqual(["none", "none", "none", "none"]);
  });

  it("only uses scripts that exist in package.json", () => {
    const scripts = detectRepoScripts({ scripts: { test: "vitest" } });
    expect(mapVerification("install", scripts)).toBe("npm install");
    expect(mapVerification("build", scripts)).toBe("none");
    expect(mapVerification("test", scripts)).toBe("npm test");
  });
});
