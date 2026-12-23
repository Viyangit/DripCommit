import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { execa } from "execa";
import { assertWithinRepoRoot } from "../application/pathPolicy.js";
import {
  NonFastForwardError,
  type PublishGitPort,
} from "../application/publisher.js";
import type { GitFile } from "../ports/gitPort.js";

export interface ExecaGitOptions {
  /** Working copy that owns the worktrees (clone with a remote). */
  repoRoot: string;
  remote?: string;
  timeoutMs?: number;
  gitBinary?: string;
}

function buildCommitMessage(message: string, trailers: Readonly<Record<string, string>>): string {
  const trailerLines = Object.entries(trailers).map(([key, value]) => `${key}: ${value}`);
  if (trailerLines.length === 0) {
    return `${message.trimEnd()}\n`;
  }
  return `${message.trimEnd()}\n\n${trailerLines.join("\n")}\n`;
}

/** Env for git child processes: never inherit overridden author/committer dates. */
export function gitChildEnv(baseEnv: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env = { ...baseEnv };
  delete env.GIT_AUTHOR_DATE;
  delete env.GIT_COMMITTER_DATE;
  return env;
}

export function createExecaGit(options: ExecaGitOptions): PublishGitPort {
  const repoRoot = path.resolve(options.repoRoot);
  const remote = options.remote ?? "origin";
  const timeoutMs = options.timeoutMs ?? 30_000;
  const gitBinary = options.gitBinary ?? "git";

  let worktreePath: string | undefined;

  async function git(
    cwd: string,
    args: readonly string[],
    input?: string,
  ): Promise<{ stdout: string }> {
    const result = await execa(gitBinary, args, {
      cwd,
      timeout: timeoutMs,
      // extendEnv:false so scrubbed GIT_*_DATE deletions are not re-filled from process.env
      extendEnv: false,
      env: gitChildEnv(),
      shell: false,
      ...(input !== undefined ? { input } : { stdin: "ignore" as const }),
    });
    return { stdout: result.stdout };
  }

  function requireWorktree(): string {
    if (!worktreePath) {
      throw new Error("No active worktree; call createWorktree first");
    }
    return worktreePath;
  }

  return {
    async createWorktree(requestedPath: string): Promise<void> {
      const absolute = path.resolve(requestedPath);
      await git(repoRoot, ["worktree", "add", "--detach", absolute, "HEAD"]);
      worktreePath = absolute;
    },

    async applyFiles(files: GitFile[]): Promise<void> {
      const wt = requireWorktree();

      for (const file of files) {
        const destination = assertWithinRepoRoot(wt, file.path);
        await mkdir(path.dirname(destination), { recursive: true });
        await writeFile(destination, file.content, "utf8");
      }

      if (files.length === 0) {
        return;
      }

      const relativeArgs = files.map((file) => {
        assertWithinRepoRoot(wt, file.path);
        return file.path.replaceAll("\\", "/");
      });
      await git(wt, ["add", "--", ...relativeArgs]);
    },

    async commit(message: string, trailers: Readonly<Record<string, string>>): Promise<string> {
      const wt = requireWorktree();
      const fullMessage = buildCommitMessage(message, trailers);
      // No --date flag and no date parameters — timestamps come from the system clock only.
      await git(wt, ["commit", "--no-verify", "-F", "-"], fullMessage);
      const { stdout } = await git(wt, ["rev-parse", "HEAD"]);
      return stdout.trim();
    },

    async push(remoteName = remote, ref = "HEAD:refs/heads/main"): Promise<void> {
      const wt = requireWorktree();
      try {
        await git(wt, ["push", remoteName, ref]);
      } catch (error) {
        const message =
          error && typeof error === "object" && "stderr" in error
            ? String((error as { stderr?: string }).stderr ?? "")
            : error instanceof Error
              ? error.message
              : String(error);
        if (
          /non-fast-forward/i.test(message) ||
          /\[rejected\].*fetch first/i.test(message) ||
          /failed to push some refs/i.test(message)
        ) {
          throw new NonFastForwardError(message.trim() || "non-fast-forward push rejected");
        }
        throw error;
      }
    },

    async remoteHasTrailer(name: string, value?: string): Promise<boolean> {
      await git(repoRoot, ["fetch", remote, "--prune"]);

      let logBody = "";
      for (const branch of ["main", "master"] as const) {
        try {
          const { stdout } = await git(repoRoot, [
            "log",
            `${remote}/${branch}`,
            "--format=%B%n---",
          ]);
          logBody = stdout;
          break;
        } catch {
          // try next default branch name
        }
      }

      return logHasTrailer(logBody, name, value);
    },

    async localHasTrailer(name: string, value: string): Promise<boolean> {
      const cwd = worktreePath ?? repoRoot;
      const { stdout } = await git(cwd, ["log", "--format=%B%n---"]);
      return logHasTrailer(stdout, name, value);
    },

    async resetWorktree(): Promise<void> {
      const wt = requireWorktree();
      await git(wt, ["reset", "--hard", "HEAD"]);
      await git(wt, ["clean", "-fd"]);
    },

    async cleanup(): Promise<void> {
      if (!worktreePath) {
        return;
      }
      const wt = worktreePath;
      worktreePath = undefined;
      try {
        await git(repoRoot, ["worktree", "remove", "--force", wt]);
      } catch {
        await git(repoRoot, ["worktree", "prune"]);
      }
    },
  };
}

function logHasTrailer(logBody: string, name: string, value?: string): boolean {
  const prefix = `${name}:`;
  return logBody.split(/\r?\n/).some((line) => {
    if (!line.startsWith(prefix)) {
      return false;
    }
    if (value === undefined) {
      return true;
    }
    return line.slice(prefix.length).trim() === value;
  });
}
