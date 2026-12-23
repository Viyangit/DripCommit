import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { LockHeldError } from "../publisher.js";
import { createFileLock } from "./fileLock.js";

const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

describe("createFileLock", () => {
  it("concurrent acquire: only one winner", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "drip-lock-"));
    dirs.push(root);
    let now = 1_000;
    const lock = createFileLock(root, { now: () => new Date(now) });

    const results = await Promise.allSettled(
      Array.from({ length: 20 }, () => lock.acquire("repo", 5_000)),
    );
    const fulfilled = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter((r) => r.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected.length).toBe(19);
    expect(rejected.every((r) => r.status === "rejected" && r.reason instanceof LockHeldError)).toBe(
      true,
    );

    now = 10_000;
    await expect(lock.acquire("repo", 5_000)).resolves.toBeTruthy();
  });
});
