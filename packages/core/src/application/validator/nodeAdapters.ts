import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { execa } from "execa";
import { assertWithinRepoRoot } from "../pathPolicy.js";
import type {
  CommandRunner,
  PrefixCacheStore,
  WorktreeFactory,
  WorktreeSession,
} from "./types.js";

export function createExecaCommandRunner(): CommandRunner {
  return {
    async run(command, cwd, options) {
      try {
        const result = await execa(command, {
          cwd,
          shell: true,
          timeout: options.timeoutMs,
          extendEnv: true,
          reject: false,
          all: true,
        });
        const timedOut = Boolean(result.timedOut);
        const output = result.all ?? `${result.stdout ?? ""}\n${result.stderr ?? ""}`;
        return {
          exitCode: timedOut ? 124 : (result.exitCode ?? 1),
          output,
          timedOut,
        };
      } catch (error) {
        const err = error as {
          timedOut?: boolean;
          all?: string;
          stdout?: string;
          stderr?: string;
          exitCode?: number;
          message?: string;
        };
        const timedOut = Boolean(err.timedOut);
        const combined = `${err.stdout ?? ""}\n${err.stderr ?? ""}`.trim();
        const output = err.all ?? (combined || err.message || String(error));
        return {
          exitCode: timedOut ? 124 : (err.exitCode ?? 1),
          output,
          timedOut,
        };
      }
    },
  };
}

export function createFsWorktreeFactory(prefix = "drip-validate-"): WorktreeFactory {
  return {
    async withTempWorktree(fn) {
      const cwd = await mkdtemp(path.join(tmpdir(), prefix));
      const session: WorktreeSession = {
        cwd,
        async writeFiles(files) {
          for (const file of files) {
            const abs = assertWithinRepoRoot(cwd, file.path);
            await mkdir(path.dirname(abs), { recursive: true });
            await writeFile(abs, file.content, "utf8");
          }
        },
      };
      try {
        return await fn(session);
      } finally {
        await rm(cwd, { recursive: true, force: true });
      }
    },
  };
}

export interface FilePrefixCache extends PrefixCacheStore {
  hydrate(): Promise<void>;
  persist(): Promise<void>;
}

export function createFilePrefixCache(cacheFilePath: string): FilePrefixCache {
  const memory: Record<string, { status: "pass" | "fail"; outputPreview: string }> = {};
  let dirty = false;

  return {
    get(key) {
      return memory[key];
    },
    set(key, value) {
      memory[key] = value;
      dirty = true;
    },
    async hydrate() {
      try {
        const raw = JSON.parse(await readFile(cacheFilePath, "utf8")) as {
          entries?: Record<string, { status: "pass" | "fail"; outputPreview: string }>;
        };
        Object.assign(memory, raw.entries ?? {});
      } catch {
        // cold cache
      }
    },
    async persist() {
      if (!dirty) {
        return;
      }
      await mkdir(path.dirname(cacheFilePath), { recursive: true });
      await writeFile(
        cacheFilePath,
        `${JSON.stringify({ entries: memory }, null, 2)}\n`,
        "utf8",
      );
      dirty = false;
    },
  };
}
