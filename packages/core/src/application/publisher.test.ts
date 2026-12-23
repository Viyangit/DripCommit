import { describe, expect, it, vi } from "vitest";
import {
  applyCommit,
  approve,
  createPlan,
  pause,
  schedule,
  startRun,
  type Clock,
  type Plan,
} from "../domain/planStateMachine.js";
import type { GitFile, GitPort } from "../ports/gitPort.js";
import type { LockPort, LockToken } from "../ports/lockPort.js";
import type { StatePort } from "../ports/statePort.js";
import {
  LockAcquireError,
  LockFencingError,
  LockHeldError,
  LockUnavailableError,
  NonFastForwardError,
  LockReleaseError,
  PublishError,
  PushRejectedError,
  SecretScanError,
  createPublisher,
  type CrashPoint,
  type PublisherDeps,
} from "./publisher.js";

const fixedNow = new Date("2026-12-05T12:00:00.000Z");

function createClock(nowMs = fixedNow.getTime()): Clock & { advance(ms: number): void } {
  let current = nowMs;
  return {
    now: () => new Date(current),
    advance(ms: number) {
      current += ms;
    },
  };
}

function scheduledPlanWithTwoCommits(): Plan {
  const draft = createPlan({
    id: "plan_pub",
    commitGroups: [
      {
        index: 0,
        message: "chore: first",
        files: ["a.txt"],
        verificationCommand: "npm test",
      },
      {
        index: 1,
        message: "feat: second",
        files: ["b.txt"],
        verificationCommand: "npm run build",
      },
    ],
  });
  return schedule(approve(draft), {
    cron: "0 9 * * 1-5",
    timezone: "UTC",
  });
}

function dripId(planId: string, index: number): string {
  return `${planId}:${index}`;
}

interface FakeCommit {
  sha: string;
  message: string;
  trailers: Record<string, string>;
}

function createFakeGit(options?: {
  remoteHasTrailerImpl?: () => Promise<boolean>;
  pushImpl?: () => Promise<void>;
}): GitPort & {
  local: FakeCommit[];
  remote: FakeCommit[];
  dirty: boolean;
  cleaned: boolean;
  commitCalls: Array<{ message: string; trailers: Record<string, string>; args: unknown[] }>;
  worktreePath: string;
} {
  const local: FakeCommit[] = [];
  const remote: FakeCommit[] = [];
  let shaCounter = 0;
  const commitCalls: Array<{
    message: string;
    trailers: Record<string, string>;
    args: unknown[];
  }> = [];

  const git = {
    local,
    remote,
    dirty: false,
    cleaned: false,
    commitCalls,
    worktreePath: "/tmp/drip-worktree",
    async createWorktree(worktreePath: string) {
      git.worktreePath = worktreePath;
    },
    async applyFiles() {
      git.dirty = true;
    },
    async commit(message: string, trailers: Readonly<Record<string, string>>) {
      commitCalls.push({
        message,
        trailers: { ...trailers },
        args: [message, trailers],
      });
      // commit arity must remain (message, trailers) only — no date
      const sha = `sha_${++shaCounter}`;
      local.push({ sha, message, trailers: { ...trailers } });
      return sha;
    },
    async push() {
      if (options?.pushImpl) {
        await options.pushImpl();
        return;
      }
      const unpushed = local.filter((c) => !remote.some((r) => r.sha === c.sha));
      remote.push(...unpushed);
    },
    async remoteHasTrailer(name: string, value?: string) {
      if (options?.remoteHasTrailerImpl) {
        return options.remoteHasTrailerImpl();
      }
      return remote.some((c) => {
        const found = c.trailers[name];
        if (found === undefined) {
          return false;
        }
        return value === undefined || found === value;
      });
    },
    async localHasTrailer(name: string, value: string) {
      return local.some((c) => c.trailers[name] === value);
    },
    async cleanup() {
      git.dirty = false;
    },
    async resetWorktree() {
      git.cleaned = true;
      git.dirty = false;
    },
  };

  return git as typeof git & GitPort;
}

function createFakeLock(
  clock: Clock,
  ttlMs: number,
): LockPort & {
  holder: { token: LockToken; expiresAt: number } | undefined;
} {
  const state: {
    holder: { token: LockToken; expiresAt: number } | undefined;
  } = { holder: undefined };
  let tokenSeq = 0;

  return {
    get holder() {
      return state.holder;
    },
    async acquire(repoId: string, requestedTtlMs: number): Promise<LockToken> {
      void repoId;
      const now = clock.now().getTime();
      if (state.holder && state.holder.expiresAt > now) {
        throw new LockHeldError("lock held");
      }
      const token = `tok_${++tokenSeq}`;
      state.holder = {
        token,
        expiresAt: now + (requestedTtlMs || ttlMs),
      };
      return token;
    },
    async renew(repoId: string, token: LockToken, requestedTtlMs: number): Promise<boolean> {
      void repoId;
      const now = clock.now().getTime();
      if (!state.holder || state.holder.token !== token || state.holder.expiresAt <= now) {
        return false;
      }
      state.holder = { token, expiresAt: now + (requestedTtlMs || ttlMs) };
      return true;
    },
    async release(repoId: string, token: LockToken): Promise<void> {
      void repoId;
      if (!state.holder || state.holder.token !== token) {
        throw new LockReleaseError("stale or unknown lock token");
      }
      state.holder = undefined;
    },
  };
}

function createFakeState(initial: Plan): StatePort & { plan: Plan; loadCount: number } {
  const box = { plan: structuredClone(initial), loadCount: 0 };
  return {
    get plan() {
      return box.plan;
    },
    set plan(value: Plan) {
      box.plan = value;
    },
    get loadCount() {
      return box.loadCount;
    },
    async loadPlan() {
      box.loadCount += 1;
      return structuredClone(box.plan);
    },
    async savePlan(plan: Plan) {
      box.plan = structuredClone(plan);
    },
  };
}

function createContentResolver(): PublisherDeps["content"] {
  return {
    async resolveFiles(_plan: Plan, index: number): Promise<GitFile[]> {
      if (index === 0) {
        return [{ path: "a.txt", content: "a\n" }];
      }
      return [{ path: "b.txt", content: "b\n" }];
    },
  };
}

type TestDeps = Omit<PublisherDeps, "git" | "lock" | "state"> & {
  git: ReturnType<typeof createFakeGit>;
  lock: ReturnType<typeof createFakeLock>;
  state: ReturnType<typeof createFakeState>;
};

function baseDeps(overrides: Partial<PublisherDeps> & { clock?: Clock } = {}): TestDeps {
  const clock = overrides.clock ?? createClock();
  const plan = scheduledPlanWithTwoCommits();
  const { git: gitOverride, lock: lockOverride, state: stateOverride, ...rest } = overrides;

  return {
    repoId: "repo_1",
    worktreePath: "/tmp/drip-worktree",
    lockTtlMs: 60_000,
    clock,
    verify: {
      run: vi.fn(async () => undefined),
    },
    secretScan: {
      scan: vi.fn(async () => undefined),
    },
    content: createContentResolver(),
    ...rest,
    git: (gitOverride as ReturnType<typeof createFakeGit> | undefined) ?? createFakeGit(),
    lock:
      (lockOverride as ReturnType<typeof createFakeLock> | undefined) ??
      createFakeLock(clock, 60_000),
    state:
      (stateOverride as ReturnType<typeof createFakeState> | undefined) ?? createFakeState(plan),
  };
}

describe("Publisher — happy path", () => {
  it("publishes the next pending commit end-to-end and advances plan state", async () => {
    const deps = baseDeps();
    const publisher = createPublisher(deps);
    await publisher.publishOnce();

    const git = deps.git as ReturnType<typeof createFakeGit>;
    expect(git.remote).toHaveLength(1);
    expect(git.remote[0]?.trailers["Drip-Id"]).toBe("plan_pub:0");
    expect(deps.state.plan.nextIndex).toBe(1);
    expect(deps.state.plan.status).toBe("scheduled");
  });

  it("commit trailer is Drip-Id: <planId>:<commitIndex>", async () => {
    const deps = baseDeps();
    await createPublisher(deps).publishOnce();
    const git = deps.git as ReturnType<typeof createFakeGit>;
    expect(git.commitCalls[0]?.trailers).toEqual({
      "Drip-Id": dripId("plan_pub", 0),
    });
  });

  it("releases the lock after success", async () => {
    const deps = baseDeps();
    const lock = deps.lock as ReturnType<typeof createFakeLock>;
    await createPublisher(deps).publishOnce();
    expect(lock.holder).toBeUndefined();
  });

  it("after a non-final commit, plan returns to scheduled", async () => {
    const deps = baseDeps();
    await createPublisher(deps).publishOnce();
    expect(deps.state.plan.status).toBe("scheduled");
    expect(deps.state.plan.nextIndex).toBe(1);
  });

  it("after the final commit, plan is marked completed", async () => {
    const deps = baseDeps();
    const publisher = createPublisher(deps);
    await publisher.publishOnce();
    await publisher.publishOnce();
    expect(deps.state.plan.status).toBe("completed");
    expect(deps.state.plan.nextIndex).toBe(2);
  });

  it("commit is never called with a custom date", async () => {
    type CommitParams = Parameters<GitPort["commit"]>;
    type OnlyMessageAndTrailers = CommitParams extends [string, Readonly<Record<string, string>>]
      ? CommitParams["length"] extends 2
        ? true
        : false
      : false;
    const ok: OnlyMessageAndTrailers = true;
    expect(ok).toBe(true);

    const deps = baseDeps();
    await createPublisher(deps).publishOnce();
    const git = deps.git as ReturnType<typeof createFakeGit>;
    for (const call of git.commitCalls) {
      expect(call.args).toHaveLength(2);
    }
  });

  it("verify is invoked with the commit group’s verificationCommand and the worktree cwd", async () => {
    const deps = baseDeps();
    await createPublisher(deps).publishOnce();
    expect(deps.verify.run).toHaveBeenCalledWith("npm test", deps.worktreePath);
  });
});

describe("Publisher — lock", () => {
  it("acquires lock with TTL + token before any other work", async () => {
    const order: string[] = [];
    const clock = createClock();
    const deps = baseDeps({ clock });
    const innerAcquire = deps.lock.acquire.bind(deps.lock);
    deps.lock.acquire = async (repoId, ttl) => {
      order.push("acquire");
      return innerAcquire(repoId, ttl);
    };
    const innerLoad = deps.state.loadPlan.bind(deps.state);
    deps.state.loadPlan = async () => {
      order.push("load");
      return innerLoad();
    };
    await createPublisher(deps).publishOnce();
    expect(order[0]).toBe("acquire");
    expect(order.indexOf("acquire")).toBeLessThan(order.indexOf("load"));
  });

  it("plan is loaded only after the lock is held", async () => {
    const deps = baseDeps();
    const lock = deps.lock as ReturnType<typeof createFakeLock>;
    const innerLoad = deps.state.loadPlan.bind(deps.state);
    deps.state.loadPlan = async () => {
      expect(lock.holder).toBeDefined();
      return innerLoad();
    };
    await createPublisher(deps).publishOnce();
    expect(deps.state.loadCount).toBeGreaterThanOrEqual(1);
  });

  it("fails closed if lock cannot be acquired", async () => {
    const clock = createClock();
    const deps = baseDeps({ clock });
    await deps.lock.acquire(deps.repoId, deps.lockTtlMs);
    await expect(createPublisher(deps).publishOnce()).rejects.toBeInstanceOf(LockHeldError);
    const git = deps.git as ReturnType<typeof createFakeGit>;
    expect(git.local).toHaveLength(0);
    expect(git.remote).toHaveLength(0);
  });

  it("surfaces LockUnavailableError when the lock backend is down", async () => {
    const deps = baseDeps();
    deps.lock.acquire = async () => {
      throw new LockUnavailableError("redis unavailable");
    };
    await expect(createPublisher(deps).publishOnce()).rejects.toBeInstanceOf(LockUnavailableError);
    const git = deps.git as ReturnType<typeof createFakeGit>;
    expect(git.local).toHaveLength(0);
    expect(git.remote).toHaveLength(0);
  });

  it("retry before lock TTL expiry fails closed", async () => {
    const clock = createClock();
    const deps = baseDeps({ clock, lockTtlMs: 10_000 });
    await deps.lock.acquire(deps.repoId, 10_000);
    clock.advance(1_000);
    await expect(createPublisher(deps).publishOnce()).rejects.toBeInstanceOf(LockHeldError);
  });

  it("heartbeat: verify longer than TTL never allows a second publisher mid-run", async () => {
    const clock = createClock();
    const ttlMs = 3_000;
    const sleep = async (ms: number) => {
      clock.advance(ms);
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 1);
      });
    };

    let contenderRejected = false;
    let renewCount = 0;
    const deps = baseDeps({
      clock,
      lockTtlMs: ttlMs,
      sleep,
    });
    const lock = deps.lock;
    const innerRenew = lock.renew.bind(lock);
    lock.renew = async (repoId, token, requestedTtlMs) => {
      renewCount += 1;
      return innerRenew(repoId, token, requestedTtlMs);
    };

    deps.verify = {
      async run() {
        // Elapse more than one TTL in heartbeat-sized steps so renews interleave.
        for (let i = 0; i < 5; i++) {
          await sleep(ttlMs / 3);
        }
        expect(clock.now().getTime()).toBeGreaterThan(ttlMs);
        try {
          await lock.acquire(deps.repoId, ttlMs);
          contenderRejected = false;
        } catch (error) {
          contenderRejected = error instanceof LockHeldError;
        }
      },
    };

    await createPublisher(deps).publishOnce();
    expect(contenderRejected).toBe(true);
    expect(renewCount).toBeGreaterThan(1);
    expect(deps.state.plan.appliedIndexes).toEqual([0]);
  });

  it("expired lock mid-run cannot overlap: fencing blocks push and second publisher may acquire", async () => {
    const clock = createClock();
    const deps = baseDeps({ clock, lockTtlMs: 1_000 });
    const git = deps.git as ReturnType<typeof createFakeGit>;
    let pushCalls = 0;
    const originalPush = git.push.bind(git);
    git.push = async () => {
      pushCalls += 1;
      await originalPush();
    };

    // Expire the lock after commit, before renew/push fencing check.
    const originalCommit = git.commit.bind(git);
    git.commit = async (message, trailers) => {
      const sha = await originalCommit(message, trailers);
      clock.advance(2_000); // past TTL without renew yet
      return sha;
    };

    await expect(createPublisher(deps).publishOnce()).rejects.toBeInstanceOf(LockFencingError);
    expect(pushCalls).toBe(0);
    expect(git.remote).toHaveLength(0);

    // Second publisher acquires (lock expired / released) and pushes without overlapping the first.
    await createPublisher({
      ...deps,
      lockTtlMs: 5_000,
      git,
      state: deps.state,
      lock: deps.lock,
    }).publishOnce();
    expect(pushCalls).toBe(1);
    expect(git.remote.length).toBeGreaterThanOrEqual(1);
  });

  it("retry after lock TTL expiry succeeds", async () => {
    const clock = createClock();
    const deps = baseDeps({ clock, lockTtlMs: 10_000 });
    await deps.lock.acquire(deps.repoId, 10_000);
    clock.advance(10_001);
    await createPublisher(deps).publishOnce();
    const git = deps.git as ReturnType<typeof createFakeGit>;
    expect(git.remote).toHaveLength(1);
  });

  it("a stale holder cannot release a newer lock", async () => {
    const clock = createClock();
    const lock = createFakeLock(clock, 10_000);
    const stale = await lock.acquire("repo_1", 10_000);
    clock.advance(10_001);
    const newer = await lock.acquire("repo_1", 10_000);
    await expect(lock.release("repo_1", stale)).rejects.toBeInstanceOf(LockReleaseError);
    expect(lock.holder?.token).toBe(newer);
    await lock.release("repo_1", newer);
    expect(lock.holder).toBeUndefined();
  });
});

describe("Publisher — crash-safety", () => {
  const crashPoints: CrashPoint[] = [
    "afterAcquireLock",
    "afterPickNext",
    "afterApplyFiles",
    "afterVerify",
    "afterSecretScan",
    "afterCommit",
    "afterPush",
    "afterMarkDone",
  ];

  it.each(crashPoints)(
    "crash at %s then retry never duplicates commits on local or remote",
    async (crashPoint) => {
      const deps = baseDeps();
      const git = deps.git as ReturnType<typeof createFakeGit>;
      const publisher = createPublisher({ ...deps, crashAfter: crashPoint });

      await expect(publisher.publishOnce()).rejects.toBeInstanceOf(PublishError);

      const publisherRetry = createPublisher(deps);
      await publisherRetry.publishOnce();

      const localIds = git.local.map((c) => c.trailers["Drip-Id"]);
      const remoteIds = git.remote.map((c) => c.trailers["Drip-Id"]);
      expect(localIds).toEqual(["plan_pub:0"]);
      expect(remoteIds).toEqual(["plan_pub:0"]);
      expect(new Set(localIds).size).toBe(localIds.length);
      expect(new Set(remoteIds).size).toBe(remoteIds.length);
    },
  );

  it("crash after local commit but before push — retry pushes existing commit without a second commit", async () => {
    const deps = baseDeps();
    const git = deps.git as ReturnType<typeof createFakeGit>;
    await expect(
      createPublisher({ ...deps, crashAfter: "afterCommit" }).publishOnce(),
    ).rejects.toBeInstanceOf(PublishError);

    expect(git.local).toHaveLength(1);
    expect(git.remote).toHaveLength(0);

    await createPublisher(deps).publishOnce();
    expect(git.local).toHaveLength(1);
    expect(git.remote).toHaveLength(1);
    expect(git.remote[0]?.sha).toBe(git.local[0]?.sha);
    expect(git.commitCalls).toHaveLength(1);
  });

  it("crash after push before markDone — retry sees trailer, marks done, does not commit or push again", async () => {
    const deps = baseDeps();
    const git = deps.git as ReturnType<typeof createFakeGit>;
    await expect(
      createPublisher({ ...deps, crashAfter: "afterPush" }).publishOnce(),
    ).rejects.toBeInstanceOf(PublishError);

    expect(git.remote).toHaveLength(1);
    const commitCallsBefore = git.commitCalls.length;
    const remoteBefore = git.remote.map((c) => c.sha);

    await createPublisher(deps).publishOnce();
    expect(git.commitCalls).toHaveLength(commitCallsBefore);
    expect(git.remote.map((c) => c.sha)).toEqual(remoteBefore);
    expect(deps.state.plan.appliedIndexes).toContain(0);
  });

  it("crash after markDone before unlock — retry is a no-op for that index; no duplicate", async () => {
    const deps = baseDeps();
    const git = deps.git as ReturnType<typeof createFakeGit>;
    await expect(
      createPublisher({ ...deps, crashAfter: "afterMarkDone" }).publishOnce(),
    ).rejects.toBeInstanceOf(PublishError);

    await createPublisher(deps).publishOnce();
    expect(git.local.map((c) => c.trailers["Drip-Id"])).toEqual(["plan_pub:0"]);
    expect(git.remote.map((c) => c.trailers["Drip-Id"])).toEqual(["plan_pub:0"]);
    expect(deps.state.plan.nextIndex).toBe(1);
  });

  it("crash during applyFiles — retry cleans the dirty worktree first", async () => {
    const deps = baseDeps();
    const git = deps.git as ReturnType<typeof createFakeGit>;
    const order: string[] = [];
    const innerApply = git.applyFiles.bind(git);
    git.applyFiles = async (files) => {
      order.push("apply");
      await innerApply(files);
      throw new PublishError("crash after applyFiles");
    };
    const innerReset = git.resetWorktree.bind(git);
    git.resetWorktree = async () => {
      order.push("clean");
      await innerReset();
    };

    await expect(createPublisher(deps).publishOnce()).rejects.toBeInstanceOf(PublishError);
    expect(git.dirty).toBe(true);

    // restore apply for retry
    git.applyFiles = innerApply;
    await createPublisher(deps).publishOnce();
    expect(order.filter((s) => s === "clean").length).toBeGreaterThanOrEqual(1);
    expect(order.indexOf("clean")).toBeLessThan(order.lastIndexOf("apply"));
    expect(git.cleaned).toBe(true);
    expect(git.remote).toHaveLength(1);
  });
});

describe("Publisher — fail-closed and errors", () => {
  it("if remoteHasTrailer throws, fail closed and do not push", async () => {
    const git = createFakeGit({
      remoteHasTrailerImpl: async () => {
        throw new Error("remote lookup failed");
      },
    });
    // Pretend a local commit already exists awaiting push decision
    git.local.push({
      sha: "sha_existing",
      message: "chore: first",
      trailers: { "Drip-Id": "plan_pub:0" },
    });
    const deps = baseDeps({ git });
    await expect(createPublisher(deps).publishOnce()).rejects.toThrow(/remote lookup failed/i);
    expect(git.remote).toHaveLength(0);
  });

  it("does not run when plan is paused", async () => {
    const plan = pause(scheduledPlanWithTwoCommits());
    const deps = baseDeps({ state: createFakeState(plan) });
    await createPublisher(deps).publishOnce();
    const git = deps.git as ReturnType<typeof createFakeGit>;
    expect(git.local).toHaveLength(0);
    expect(git.remote).toHaveLength(0);
  });

  it("does not run when no pending commits", async () => {
    let plan = scheduledPlanWithTwoCommits();
    const clock = createClock();
    plan = applyCommit(startRun(plan, clock), 0, clock);
    plan = applyCommit(startRun(plan, clock), 1, clock);
    const deps = baseDeps({ state: createFakeState(plan), clock });
    await createPublisher(deps).publishOnce();
    const git = deps.git as ReturnType<typeof createFakeGit>;
    expect(git.local).toHaveLength(0);
  });

  it("verify failure — no push; lock released", async () => {
    const deps = baseDeps({
      verify: {
        run: async () => {
          throw new Error("tests failed");
        },
      },
    });
    const lock = deps.lock as ReturnType<typeof createFakeLock>;
    await expect(createPublisher(deps).publishOnce()).rejects.toThrow(/tests failed/i);
    const git = deps.git as ReturnType<typeof createFakeGit>;
    expect(git.remote).toHaveLength(0);
    expect(lock.holder).toBeUndefined();
  });

  it("secret-scan failure — no push; lock released; message/logs never contain matched secret", async () => {
    const secretValue = "super-secret-token-value";
    const logs: string[] = [];
    const deps = baseDeps({
      secretScan: {
        scan: async () => {
          throw new SecretScanError("secret detected", { redactedRule: "generic-token" });
        },
      },
      logger: {
        error: (msg: string, meta?: Record<string, unknown>) => {
          logs.push(msg);
          logs.push(JSON.stringify(meta ?? {}));
        },
      },
      content: {
        async resolveFiles() {
          return [{ path: "a.txt", content: `token=${secretValue}\n` }];
        },
      },
    });

    let caught: unknown;
    try {
      await createPublisher(deps).publishOnce();
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(SecretScanError);
    expect(String(caught)).not.toContain(secretValue);
    expect((caught as SecretScanError).message).not.toContain(secretValue);
    expect(logs.join("\n")).not.toContain(secretValue);

    const git = deps.git as ReturnType<typeof createFakeGit>;
    expect(git.remote).toHaveLength(0);
    expect((deps.lock as ReturnType<typeof createFakeLock>).holder).toBeUndefined();
  });

  it("push rejected (non-fast-forward) — no markDone; error surfaces; lock released", async () => {
    const git = createFakeGit({
      pushImpl: async () => {
        throw new NonFastForwardError("non-fast-forward");
      },
    });
    const deps = baseDeps({ git });
    await expect(createPublisher(deps).publishOnce()).rejects.toBeInstanceOf(NonFastForwardError);
    expect(deps.state.plan.appliedIndexes).toEqual([]);
    expect((deps.lock as ReturnType<typeof createFakeLock>).holder).toBeUndefined();
  });

  it("after timed-out push, probes remote Drip-Id once after retries then succeeds", async () => {
    let pushAttempts = 0;
    let trailerProbes = 0;
    const git = createFakeGit({
      pushImpl: async () => {
        pushAttempts += 1;
        if (pushAttempts === 1) {
          const last = git.local[git.local.length - 1]!;
          git.remote.push(last);
        }
        throw new Error("push timed out");
      },
    });
    const innerRemote = git.remoteHasTrailer.bind(git);
    git.remoteHasTrailer = async (name, value) => {
      trailerProbes += 1;
      return innerRemote(name, value);
    };
    const deps = baseDeps({
      git,
      sleep: async () => undefined,
      pushMaxAttempts: 3,
    });
    await createPublisher(deps).publishOnce();
    expect(pushAttempts).toBe(3);
    // initial idempotency check + one post-retry probe (not per attempt)
    expect(trailerProbes).toBe(2);
    expect(deps.state.plan.appliedIndexes).toEqual([0]);
  });

  it("retries transient push failures with withExponentialBackoff then succeeds", async () => {
    let pushAttempts = 0;
    const backoffSleeps: number[] = [];
    const git = createFakeGit({
      pushImpl: async () => {
        pushAttempts += 1;
        if (pushAttempts < 3) {
          throw new Error("remote hung up");
        }
      },
    });
    const deps = baseDeps({
      git,
      sleep: async (ms) => {
        // Ignore heartbeat interval sleeps (ttl/3 for default 60s lock).
        if (ms <= 2_000) {
          backoffSleeps.push(ms);
        }
      },
      pushMaxAttempts: 3,
    });
    await createPublisher(deps).publishOnce();
    expect(pushAttempts).toBe(3);
    expect(backoffSleeps.length).toBe(2);
    expect(deps.state.plan.appliedIndexes).toEqual([0]);
  });

  it("NonFastForwardError is a PushRejectedError", () => {
    const err = new NonFastForwardError("nff");
    expect(err).toBeInstanceOf(PushRejectedError);
    expect(err.name).toBe("NonFastForwardError");
  });

  it("lock release throws — does not hide the original error", async () => {
    const deps = baseDeps({
      verify: {
        run: async () => {
          throw new Error("verify exploded");
        },
      },
    });
    deps.lock.release = async () => {
      throw new LockReleaseError("unlock failed");
    };
    await expect(createPublisher(deps).publishOnce()).rejects.toSatisfy((err: unknown) => {
      const message = err instanceof Error ? err.message : String(err);
      return /verify exploded/i.test(message);
    });
  });
});

describe("Publisher — step order", () => {
  it("runs steps in order: acquireLock → loadPlan → pickNext → cleanWorktree → applyFiles → verify → secretScan → commit → push → markDone → releaseLock", async () => {
    const order: string[] = [];
    const deps = baseDeps();
    const git = deps.git as ReturnType<typeof createFakeGit>;

    const wrap = <T extends object, K extends keyof T>(obj: T, key: K, label: string) => {
      const original = obj[key];
      if (typeof original !== "function") {
        return;
      }
      (obj as Record<string, unknown>)[key as string] = async (...args: unknown[]) => {
        order.push(label);
        return (original as (...a: unknown[]) => unknown).apply(obj, args);
      };
    };

    wrap(deps.lock, "acquire", "acquireLock");
    wrap(deps.state, "loadPlan", "loadPlan");
    wrap(git, "resetWorktree", "cleanWorktree");
    wrap(git, "applyFiles", "applyFiles");
    wrap(deps.verify, "run", "verify");
    wrap(deps.secretScan, "scan", "secretScan");
    wrap(git, "commit", "commit");
    wrap(git, "push", "push");
    const innerSave = deps.state.savePlan.bind(deps.state);
    deps.state.savePlan = async (plan) => {
      order.push("markDone");
      return innerSave(plan);
    };
    wrap(deps.lock, "release", "releaseLock");

    // pickNext is internal — observe via load then apply
    await createPublisher(deps).publishOnce();

    expect(order).toEqual([
      "acquireLock",
      "loadPlan",
      "cleanWorktree",
      "applyFiles",
      "verify",
      "secretScan",
      "commit",
      "push",
      "markDone",
      "releaseLock",
    ]);
  });
});
