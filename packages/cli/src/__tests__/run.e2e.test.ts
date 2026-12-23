import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  createExecaGit,
  createDraftPlan,
  initRepo,
  approvePlan,
  schedulePlan,
  runOnce,
} from "@dripcommit/core";
import { execa } from "execa";
import { afterEach, describe, expect, it } from "vitest";

async function git(cwd: string, args: string[]): Promise<string> {
  const result = await execa("git", args, { cwd, shell: false });
  return result.stdout.trim();
}

const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

describe("run against local bare repo", () => {
  it("publishes one commit with Drip-Id trailer", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "drip-run-"));
    dirs.push(root);
    const bare = path.join(root, "remote.git");
    const clone = path.join(root, "clone");
    await execa("git", ["init", "--bare", "-b", "main", bare], { shell: false });
    await execa("git", ["clone", bare, clone], { shell: false });
    await git(clone, ["config", "user.email", "t@example.com"]);
    await git(clone, ["config", "user.name", "t"]);
    // Empty root commit so the first drip group always introduces new files.
    await git(clone, ["commit", "--allow-empty", "-m", "chore: empty root"]);
    await git(clone, ["push", "-u", "origin", "HEAD:main"]);
    await writeFile(path.join(clone, "README.md"), "# drip\n");
    await writeFile(path.join(clone, "one.txt"), "one\n");
    await writeFile(path.join(clone, "two.txt"), "two\n");

    await initRepo(clone);
    await createDraftPlan(clone, { force: true });
    await approvePlan(clone);
    await schedulePlan(
      clone,
      { mode: "cron", cron: "0 9 * * 1-5", timezone: "UTC" },
      { force: true },
    );

    const gitPort = createExecaGit({ repoRoot: clone });
    const result = await runOnce(clone, {
      git: gitPort,
      worktreePath: path.join(root, "wt"),
    });
    expect(result.action).toBe("published");
    expect(result.index).toBe(0);

    await git(clone, ["fetch", "origin"]);
    const log = await git(clone, ["log", "origin/main", "--format=%B"]);
    expect(log).toContain("Drip-Id:");
  });
});
