import { mkdir, open, readFile, unlink, writeFile } from "node:fs/promises";
import type { Clock } from "../../domain/planStateMachine.js";
import type { LockPort, LockToken } from "../../ports/lockPort.js";
import { LockHeldError, LockReleaseError } from "../publisher.js";
import { dripDir, lockPath } from "./dripPaths.js";

interface LockFile {
  token: LockToken;
  expiresAt: number;
}

/**
 * File lock using O_EXCL atomic create, with age-based stale cleanup.
 */
export function createFileLock(repoRoot: string, clock: Clock): LockPort {
  const file = lockPath(repoRoot);
  const dir = dripDir(repoRoot);

  async function readLock(): Promise<LockFile | undefined> {
    try {
      return JSON.parse(await readFile(file, "utf8")) as LockFile;
    } catch {
      return undefined;
    }
  }

  async function tryExclusiveCreate(body: LockFile): Promise<boolean> {
    await mkdir(dir, { recursive: true });
    try {
      const handle = await open(file, "wx");
      try {
        await handle.writeFile(`${JSON.stringify(body)}\n`, "utf8");
      } finally {
        await handle.close();
      }
      return true;
    } catch (error) {
      const code =
        error && typeof error === "object" && "code" in error
          ? String((error as { code?: string }).code)
          : "";
      if (code === "EEXIST") {
        return false;
      }
      throw error;
    }
  }

  return {
    async acquire(_repoId: string, ttlMs: number): Promise<LockToken> {
      const now = clock.now().getTime();
      const token = `tok_${now}_${Math.random().toString(16).slice(2)}`;
      const body: LockFile = { token, expiresAt: now + ttlMs };

      if (await tryExclusiveCreate(body)) {
        return token;
      }

      const existing = await readLock();
      if (existing && existing.expiresAt > now) {
        throw new LockHeldError("lock held");
      }

      // Stale lock: remove and retry exclusive create once.
      try {
        await unlink(file);
      } catch {
        // raced with another cleaner
      }
      if (await tryExclusiveCreate(body)) {
        return token;
      }
      throw new LockHeldError("lock held");
    },

    async renew(_repoId: string, token: LockToken, ttlMs: number): Promise<boolean> {
      const now = clock.now().getTime();
      const existing = await readLock();
      if (!existing || existing.token !== token || existing.expiresAt <= now) {
        return false;
      }
      await writeFile(
        file,
        `${JSON.stringify({ token, expiresAt: now + ttlMs } satisfies LockFile)}\n`,
        "utf8",
      );
      return true;
    },

    async release(_repoId: string, token: LockToken): Promise<void> {
      try {
        const existing = await readLock();
        if (!existing) {
          throw new LockReleaseError("lock file missing");
        }
        if (existing.token !== token) {
          throw new LockReleaseError("stale or unknown lock token");
        }
        await unlink(file);
      } catch (error) {
        if (error instanceof LockReleaseError) {
          throw error;
        }
        throw new LockReleaseError("lock file missing");
      }
    },
  };
}
