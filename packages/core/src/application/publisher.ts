import {
  applyCommit,
  complete,
  startRun,
  type Clock,
  type Plan,
} from "../domain/planStateMachine.js";
import type { GitFile, GitPort } from "../ports/gitPort.js";
import type { LockPort, LockToken } from "../ports/lockPort.js";
import type { SecretScanPort } from "../ports/secretScanPort.js";
import type { StatePort } from "../ports/statePort.js";
import type { VerifyPort } from "../ports/verifyPort.js";
import { startLockHeartbeat, type LockHeartbeat } from "./lockHeartbeat.js";
import { withExponentialBackoff } from "./resilience/backoff.js";
import { RetriesExhaustedError } from "./resilience/errors.js";

export type CrashPoint =
  | "afterAcquireLock"
  | "afterPickNext"
  | "afterApplyFiles"
  | "afterVerify"
  | "afterSecretScan"
  | "afterCommit"
  | "afterPush"
  | "afterMarkDone";

export class PublishError extends Error {
  override readonly name = "PublishError";
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
  }
}

export class LockAcquireError extends Error {
  override readonly name = "LockAcquireError";
  constructor(message: string) {
    super(message);
  }
}

/** Lock is held by another run (contention). */
export class LockHeldError extends Error {
  override readonly name = "LockHeldError";
  constructor(message = "repository lock is held") {
    super(message);
  }
}

/** Lock backend unavailable (e.g. Redis down). Fail closed — do not proceed. */
export class LockUnavailableError extends Error {
  override readonly name = "LockUnavailableError";
  constructor(message = "lock backend unavailable") {
    super(message);
  }
}

/** Fencing token lost (TTL expired or stolen) before a mutating step. */
export class LockFencingError extends Error {
  override readonly name = "LockFencingError";
  constructor(message = "lost lock ownership before mutating step") {
    super(message);
  }
}

export class LockReleaseError extends Error {
  override readonly name = "LockReleaseError";
  constructor(message: string) {
    super(message);
  }
}

export class PushRejectedError extends Error {
  override readonly name: string = "PushRejectedError";
  constructor(message: string) {
    super(message);
  }
}

/** Remote rejected a non-fast-forward push. */
export class NonFastForwardError extends PushRejectedError {
  override readonly name: string = "NonFastForwardError";
  constructor(message = "non-fast-forward push rejected") {
    super(message);
  }
}

export class SecretScanError extends Error {
  override readonly name = "SecretScanError";
  readonly redactedRule?: string;
  constructor(message: string, options?: { redactedRule?: string }) {
    super(message);
    if (options?.redactedRule !== undefined) {
      this.redactedRule = options.redactedRule;
    }
  }
}

/** Git operations required by the publisher (extends the shared GitPort). */
export interface PublishGitPort extends GitPort {
  resetWorktree(): Promise<void>;
  remoteHasTrailer(name: string, value?: string): Promise<boolean>;
  localHasTrailer(name: string, value: string): Promise<boolean>;
}

export interface ContentPort {
  resolveFiles(plan: Plan, commitIndex: number): Promise<GitFile[]>;
}

export interface PublisherLogger {
  error(message: string, meta?: Record<string, unknown>): void;
}

export interface PublisherDeps {
  repoId: string;
  worktreePath: string;
  lockTtlMs: number;
  clock: Clock;
  git: PublishGitPort;
  lock: LockPort;
  state: StatePort;
  verify: VerifyPort;
  secretScan: SecretScanPort;
  content: ContentPort;
  logger?: PublisherLogger;
  /** Test-only hook to simulate mid-run crashes. */
  crashAfter?: CrashPoint;
  /** Max push attempts for transient failures. Default 3. */
  pushMaxAttempts?: number;
  sleep?: (ms: number) => Promise<void>;
}

const DRIP_ID_TRAILER = "Drip-Id";

export function dripIdTrailerValue(planId: string, commitIndex: number): string {
  return `${planId}:${commitIndex}`;
}

function hasPendingCommits(plan: Plan): boolean {
  return plan.nextIndex < plan.commitGroups.length;
}

function markCommitDone(plan: Plan, index: number, clock: Clock): Plan {
  let next = plan;
  if (next.status === "scheduled") {
    next = startRun(next, clock);
  }
  next = applyCommit(next, index, clock);
  if (!hasPendingCommits(next)) {
    next = complete(next);
  }
  return next;
}

async function maybeCrash(deps: PublisherDeps, point: CrashPoint): Promise<void> {
  if (deps.crashAfter === point) {
    throw new PublishError(`crash ${point}`);
  }
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

export function createPublisher(deps: PublisherDeps): { publishOnce: () => Promise<void> } {
  return {
    async publishOnce(): Promise<void> {
      let token: LockToken | undefined;
      let primaryError: unknown;
      let heartbeat: LockHeartbeat | undefined;
      const sleep = deps.sleep ?? defaultSleep;

      try {
        try {
          token = await deps.lock.acquire(deps.repoId, deps.lockTtlMs);
        } catch (error) {
          if (
            error instanceof LockHeldError ||
            error instanceof LockUnavailableError ||
            error instanceof LockAcquireError
          ) {
            throw error;
          }
          throw new LockAcquireError(
            error instanceof Error ? error.message : "lock acquire failed",
          );
        }

        heartbeat = startLockHeartbeat({
          lock: deps.lock,
          repoId: deps.repoId,
          token,
          ttlMs: deps.lockTtlMs,
          sleep,
        });

        await maybeCrash(deps, "afterAcquireLock");

        const plan = await deps.state.loadPlan();

        if (plan.status === "paused" || plan.status === "completed" || plan.status === "failed") {
          return;
        }

        if (!hasPendingCommits(plan)) {
          return;
        }

        const index = plan.nextIndex;
        const group = plan.commitGroups.find((g) => g.index === index);
        if (!group) {
          throw new PublishError(`missing commit group ${index}`);
        }

        await maybeCrash(deps, "afterPickNext");

        const dripValue = dripIdTrailerValue(plan.id, index);

        let remoteHas: boolean;
        try {
          remoteHas = await deps.git.remoteHasTrailer(DRIP_ID_TRAILER, dripValue);
        } catch (error) {
          throw error instanceof Error ? error : new PublishError(String(error));
        }

        if (remoteHas) {
          const marked = markCommitDone(plan, index, deps.clock);
          await maybeCrash(deps, "afterMarkDone");
          await deps.state.savePlan(marked);
          return;
        }

        const localHas = await deps.git.localHasTrailer(DRIP_ID_TRAILER, dripValue);
        if (!localHas) {
          await deps.git.resetWorktree();

          const files = await deps.content.resolveFiles(plan, index);
          await deps.git.applyFiles(files);
          await maybeCrash(deps, "afterApplyFiles");

          if (group.verificationCommand.trim() !== "" && group.verificationCommand !== "none") {
            await deps.verify.run(group.verificationCommand, deps.worktreePath);
          }
          if (heartbeat.hasLost()) {
            throw new LockFencingError("lost lock ownership during verify (heartbeat)");
          }
          await maybeCrash(deps, "afterVerify");

          try {
            await deps.secretScan.scan(deps.worktreePath);
          } catch (error) {
            if (error instanceof SecretScanError) {
              deps.logger?.error(error.message, {
                redactedRule: error.redactedRule,
              });
            }
            throw error;
          }
          await maybeCrash(deps, "afterSecretScan");

          await deps.git.commit(group.message, { [DRIP_ID_TRAILER]: dripValue });
        }

        await maybeCrash(deps, "afterCommit");

        if (heartbeat.hasLost()) {
          throw new LockFencingError("lost lock ownership before push (heartbeat)");
        }

        // Fencing: renew proves we still own the lock before push (and extends TTL).
        const stillHeld = await deps.lock.renew(deps.repoId, token, deps.lockTtlMs);
        if (!stillHeld) {
          throw new LockFencingError("lost lock ownership before push");
        }

        const pushMaxAttempts = deps.pushMaxAttempts ?? 3;
        try {
          await withExponentialBackoff(
            async () => {
              try {
                await deps.git.push();
              } catch (error) {
                if (error instanceof PushRejectedError) {
                  throw error;
                }
                const err =
                  error instanceof Error ? error : new PublishError(String(error));
                throw Object.assign(err, { retryable: true });
              }
            },
            {
              maxAttempts: pushMaxAttempts,
              baseDelayMs: 50,
              maxDelayMs: 2_000,
              maxTotalWaitMs: 30_000,
              sleep,
              random: () => 0,
              isRetryable: (error) =>
                !(error instanceof PushRejectedError) &&
                Boolean(
                  error &&
                    typeof error === "object" &&
                    "retryable" in error &&
                    (error as { retryable?: boolean }).retryable,
                ),
            },
          );
        } catch (error) {
          if (error instanceof PushRejectedError) {
            throw error;
          }
          // Probe remote once after retries/backoff — not on every attempt.
          const alreadyRemote = await deps.git.remoteHasTrailer(DRIP_ID_TRAILER, dripValue);
          if (alreadyRemote) {
            // treat as success
          } else if (error instanceof RetriesExhaustedError) {
            throw error.causeError instanceof Error
              ? error.causeError
              : new PublishError(String(error.causeError ?? error));
          } else {
            throw error instanceof Error ? error : new PublishError(String(error));
          }
        }
        await maybeCrash(deps, "afterPush");

        const marked = markCommitDone(plan, index, deps.clock);
        await maybeCrash(deps, "afterMarkDone");
        await deps.state.savePlan(marked);
      } catch (error) {
        primaryError = error;
      }

      if (heartbeat) {
        await heartbeat.stop().catch(() => undefined);
      }

      let releaseError: unknown;
      if (token !== undefined) {
        try {
          await deps.lock.release(deps.repoId, token);
        } catch (error) {
          releaseError = error;
        }
      }

      if (primaryError !== undefined) {
        // Prefer the original failure; do not hide it behind unlock errors.
        throw primaryError instanceof Error ? primaryError : new PublishError(String(primaryError));
      }

      if (releaseError !== undefined) {
        throw releaseError instanceof LockReleaseError
          ? releaseError
          : new LockReleaseError(
              releaseError instanceof Error ? releaseError.message : "lock release failed",
            );
      }
    },
  };
}
