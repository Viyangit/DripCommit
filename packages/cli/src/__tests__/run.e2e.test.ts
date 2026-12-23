import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  AppError,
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

const projectFiles = ["README.md", "one.txt", "two.txt"];

/** Bare remote + clone with an empty pushed root and a scheduled plan over `projectFiles`. */
async function scheduledClone(prefix: string): Promise<{ root: string; clone: string }> {
  const root = await mkdtemp(path.join(tmpdir(), prefix));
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
  for (const file of projectFiles) {
    await writeFile(path.join(clone, file), `${file}\n`);
  }

  await initRepo(clone);
  await createDraftPlan(clone, { force: true });
  await approvePlan(clone);
  await schedulePlan(
    clone,
    { mode: "cron", cron: "0 9 * * 1-5", timezone: "UTC" },
    { force: true },
  );
  return { root, clone };
}

describe("run against local bare repo", () => {
  it("publishes one commit with Drip-Id trailer", async () => {
    const { root, clone } = await scheduledClone("drip-run-");

    const result = await runOnce(clone, {
      git: createExecaGit({ repoRoot: clone }),
      worktreePath: path.join(root, "wt"),
    });
    expect(result.action).toBe("published");
    expect(result.index).toBe(0);

    await git(clone, ["fetch", "origin"]);
    const log = await git(clone, ["log", "origin/main", "--format=%B"]);
    expect(log).toContain("Drip-Id:");
  });

  it("reads planned files from --source instead of the repo folder", async () => {
    const { root, clone } = await scheduledClone("drip-run-src-");
    const source = path.join(root, "source");
    await mkdir(source);
    for (const file of projectFiles) {
      await rename(path.join(clone, file), path.join(source, file));
      await writeFile(path.join(source, file), `${file} from source\n`);
    }

    const result = await runOnce(clone, {
      git: createExecaGit({ repoRoot: clone }),
      worktreePath: path.join(root, "wt"),
      sourceRoot: source,
    });
    expect(result.action).toBe("published");

    await git(clone, ["fetch", "origin"]);
    const published = result.plan.commitGroups[0]!.files;
    expect(published.length).toBeGreaterThan(0);
    for (const file of published) {
      expect(await git(clone, ["show", `origin/main:${file}`])).toBe(`${file} from source`);
    }
  });

  it("fails and pushes nothing when a planned file is missing from the source", async () => {
    const { root, clone } = await scheduledClone("drip-run-missing-");
    const source = path.join(root, "empty-source");
    await mkdir(source);

    const error = await runOnce(clone, {
      git: createExecaGit({ repoRoot: clone }),
      worktreePath: path.join(root, "wt"),
      sourceRoot: source,
    }).then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).code).toBe("SOURCE_FILE_MISSING");

    await git(clone, ["fetch", "origin"]);
    expect(await git(clone, ["rev-list", "--count", "origin/main"])).toBe("1");
  });

  it("fails clearly when the source folder does not exist", async () => {
    const { root, clone } = await scheduledClone("drip-run-nosrc-");
    await expect(
      runOnce(clone, { dryRun: true, sourceRoot: path.join(root, "nope") }),
    ).rejects.toMatchObject({ code: "SOURCE_MISSING" });
  });
});
