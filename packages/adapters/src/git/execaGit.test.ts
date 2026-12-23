import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { PathEscapesRepoError, type GitPort } from "@dripcommit/core";
import { execa } from "execa";
import { afterEach, describe, expect, it } from "vitest";
import { createExecaGit, gitChildEnv } from "./execaGit.js";

async function git(cwd: string, args: readonly string[]): Promise<string> {
  const result = await execa("git", args, { cwd, shell: false });
  return result.stdout.trim();
}

async function createTempDir(prefix: string): Promise<string> {
  return mkdtemp(path.join(tmpdir(), prefix));
}

interface Fixture {
  root: string;
  bare: string;
  clone: string;
  gitPort: GitPort;
}

async function createFixture(): Promise<Fixture> {
  const root = await createTempDir("drip-git-");
  const bare = path.join(root, "remote.git");
  const clone = path.join(root, "clone");

  await execa("git", ["init", "--bare", "-b", "main", bare], { shell: false });
  await execa("git", ["clone", bare, clone], { shell: false });
  await git(clone, ["config", "user.email", "drip@example.com"]);
  await git(clone, ["config", "user.name", "DripCommit"]);
  await writeFile(path.join(clone, "README.md"), "# fixture\n", "utf8");
  await git(clone, ["add", "README.md"]);
  await git(clone, ["commit", "-m", "chore: initial"]);
  await git(clone, ["push", "-u", "origin", "HEAD:main"]);

  return {
    root,
    bare,
    clone,
    gitPort: createExecaGit({ repoRoot: clone }),
  };
}

const fixtures: string[] = [];

afterEach(async () => {
  for (const dir of fixtures.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

describe("createExecaGit integration", () => {
  it("applies files, commits with trailers, pushes to a local bare remote, and detects the trailer", async () => {
    const fixture = await createFixture();
    fixtures.push(fixture.root);
    const worktree = path.join(fixture.root, "wt");

    await fixture.gitPort.createWorktree(worktree);
    await fixture.gitPort.applyFiles([
      { path: "src/hello.ts", content: "export const hello = 'world';\n" },
    ]);
    const sha = await fixture.gitPort.commit("feat: add hello", {
      "Drip-Id": "plan_test:0",
    });
    expect(sha).toMatch(/^[0-9a-f]{40}$/);

    await fixture.gitPort.push();
    await expect(fixture.gitPort.remoteHasTrailer("Drip-Id")).resolves.toBe(true);
    await expect(fixture.gitPort.remoteHasTrailer("Missing-Trailer")).resolves.toBe(false);

    await fixture.gitPort.cleanup();
  });

  it("rejects path traversal in applyFiles", async () => {
    const fixture = await createFixture();
    fixtures.push(fixture.root);
    const worktree = path.join(fixture.root, "wt-escape");

    await fixture.gitPort.createWorktree(worktree);
    await expect(
      fixture.gitPort.applyFiles([{ path: "../outside.txt", content: "nope\n" }]),
    ).rejects.toBeInstanceOf(PathEscapesRepoError);
    await fixture.gitPort.cleanup();
  });

  it("always uses the current time for commits (ignores GIT_*_DATE and has no date API)", async () => {
    // 1) Port surface: commit accepts only message + trailers (no date argument).
    type CommitParams = Parameters<GitPort["commit"]>;
    type ExpectExact = CommitParams extends [
      message: string,
      trailers: Readonly<Record<string, string>>,
    ]
      ? CommitParams["length"] extends 2
        ? true
        : false
      : false;
    const commitArityIsTwo: ExpectExact = true;
    expect(commitArityIsTwo).toBe(true);

    // 2) Child env never forwards overridden dates.
    const scrubbed = gitChildEnv({
      PATH: process.env.PATH,
      GIT_AUTHOR_DATE: "1999-01-01T00:00:00",
      GIT_COMMITTER_DATE: "1999-01-01T00:00:00",
    });
    expect(scrubbed.GIT_AUTHOR_DATE).toBeUndefined();
    expect(scrubbed.GIT_COMMITTER_DATE).toBeUndefined();

    // 3) Even if the parent process has old date env vars, the commit is "now".
    const fixture = await createFixture();
    fixtures.push(fixture.root);
    const worktree = path.join(fixture.root, "wt-date");
    const previousAuthor = process.env.GIT_AUTHOR_DATE;
    const previousCommitter = process.env.GIT_COMMITTER_DATE;
    process.env.GIT_AUTHOR_DATE = "1999-01-01T00:00:00";
    process.env.GIT_COMMITTER_DATE = "1999-01-01T00:00:00";

    try {
      await fixture.gitPort.createWorktree(worktree);
      await fixture.gitPort.applyFiles([{ path: "now.txt", content: "fresh\n" }]);
      const before = Date.now();
      const sha = await fixture.gitPort.commit("chore: timestamp check", {
        "Drip-Id": "plan_test:1",
      });
      const after = Date.now();

      const authorUnix = Number(await git(worktree, ["show", "-s", "--format=%at", sha]));
      const authorMs = authorUnix * 1000;
      expect(authorMs).toBeGreaterThanOrEqual(before - 5_000);
      expect(authorMs).toBeLessThanOrEqual(after + 5_000);
      expect(authorMs).toBeGreaterThan(Date.parse("2000-01-01T00:00:00Z"));
    } finally {
      if (previousAuthor === undefined) {
        delete process.env.GIT_AUTHOR_DATE;
      } else {
        process.env.GIT_AUTHOR_DATE = previousAuthor;
      }
      if (previousCommitter === undefined) {
        delete process.env.GIT_COMMITTER_DATE;
      } else {
        process.env.GIT_COMMITTER_DATE = previousCommitter;
      }
      await fixture.gitPort.cleanup();
    }
  });
});
