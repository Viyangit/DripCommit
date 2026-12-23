import {
  AlreadyAppliedError,
  EmptyPlanError,
  IllegalTransitionError,
  InvalidScheduleError,
  OutOfOrderError,
  UnknownCommitIndexError,
} from "./errors.js";

export {
  AlreadyAppliedError,
  EmptyPlanError,
  IllegalTransitionError,
  InvalidScheduleError,
  OutOfOrderError,
  UnknownCommitIndexError,
} from "./errors.js";

export type PlanStatus =
  "draft" | "approved" | "scheduled" | "running" | "paused" | "completed" | "failed";

export interface Clock {
  now: () => Date;
}

export interface CommitGroup {
  index: number;
  message: string;
  files: string[];
  verificationCommand: string;
}

export interface Schedule {
  cron: string;
  timezone: string;
  /** e.g. weekdays | daily | 1,2,3 */
  days?: string;
  /** Local time window, e.g. 09:00-17:00 */
  window?: string;
  /** Max random delay inside the window, e.g. 30m */
  jitter?: string;
}

export interface Run {
  startedAt: string;
}

export type PlanSource = "llm" | "heuristic";

export interface Plan {
  id: string;
  status: PlanStatus;
  commitGroups: CommitGroup[];
  nextIndex: number;
  appliedIndexes: number[];
  schedule?: Schedule;
  currentRun?: Run;
  statusBeforePause?: "scheduled" | "running";
  failureReason?: string;
  lastAppliedAt?: string;
  source?: PlanSource;
}

export interface CreatePlanInput {
  id: string;
  commitGroups: CommitGroup[];
}

const CRON_PATTERN = /^\S+\s+\S+\s+\S+\s+\S+\s+\S+$/;

function clonePlan(plan: Plan): Plan {
  return structuredClone(plan);
}

function assertStatus(plan: Plan, action: string, allowed: readonly PlanStatus[]): void {
  if (!allowed.includes(plan.status)) {
    throw new IllegalTransitionError(plan.status, action);
  }
}

function hasPendingCommits(plan: Plan): boolean {
  return plan.nextIndex < plan.commitGroups.length;
}

function isValidTimeZone(timezone: string): boolean {
  try {
    Intl.DateTimeFormat("en-US", { timeZone: timezone });
    return true;
  } catch {
    return false;
  }
}

function assertValidSchedule(schedule: Schedule): void {
  if (!CRON_PATTERN.test(schedule.cron.trim())) {
    throw new InvalidScheduleError(`invalid cron '${schedule.cron}'`);
  }
  if (!isValidTimeZone(schedule.timezone)) {
    throw new InvalidScheduleError(`invalid timezone '${schedule.timezone}'`);
  }
}

export function createPlan(input: CreatePlanInput): Plan {
  if (input.commitGroups.length === 0) {
    throw new EmptyPlanError();
  }

  return {
    id: input.id,
    status: "draft",
    commitGroups: structuredClone(input.commitGroups),
    nextIndex: 0,
    appliedIndexes: [],
  };
}

export function approve(plan: Plan): Plan {
  assertStatus(plan, "approve", ["draft"]);
  const next = clonePlan(plan);
  next.status = "approved";
  return next;
}

export function schedule(plan: Plan, scheduleInput: Schedule): Plan {
  assertStatus(plan, "schedule", ["approved"]);
  assertValidSchedule(scheduleInput);
  const next = clonePlan(plan);
  next.status = "scheduled";
  next.schedule = { ...scheduleInput };
  return next;
}

export function startRun(plan: Plan, clock: Clock): Plan {
  assertStatus(plan, "startRun", ["scheduled"]);
  const next = clonePlan(plan);
  next.status = "running";
  next.currentRun = { startedAt: clock.now().toISOString() };
  delete next.statusBeforePause;
  return next;
}

export function pause(plan: Plan): Plan {
  assertStatus(plan, "pause", ["scheduled", "running"]);
  if (plan.status !== "scheduled" && plan.status !== "running") {
    throw new IllegalTransitionError(plan.status, "pause");
  }
  const next = clonePlan(plan);
  next.statusBeforePause = plan.status;
  next.status = "paused";
  return next;
}

export function resume(plan: Plan, clock: Clock): Plan {
  void clock; // reserved for run-audit timestamps without domain Date.now()
  assertStatus(plan, "resume", ["paused"]);
  if (plan.statusBeforePause !== "scheduled" && plan.statusBeforePause !== "running") {
    throw new IllegalTransitionError(plan.status, "resume");
  }
  const next = clonePlan(plan);
  next.status = plan.statusBeforePause;
  delete next.statusBeforePause;
  return next;
}

export function complete(plan: Plan): Plan {
  if (hasPendingCommits(plan)) {
    throw new IllegalTransitionError(plan.status, "complete");
  }
  assertStatus(plan, "complete", ["scheduled"]);
  const next = clonePlan(plan);
  next.status = "completed";
  delete next.currentRun;
  return next;
}

export function fail(plan: Plan, reason: string): Plan {
  assertStatus(plan, "fail", ["scheduled", "running", "paused"]);
  const next = clonePlan(plan);
  next.status = "failed";
  next.failureReason = reason;
  delete next.currentRun;
  delete next.statusBeforePause;
  return next;
}

/** failed → scheduled, preserving nextIndex / appliedIndexes. */
export function retry(plan: Plan): Plan {
  assertStatus(plan, "retry", ["failed"]);
  const next = clonePlan(plan);
  next.status = "scheduled";
  delete next.failureReason;
  delete next.currentRun;
  delete next.statusBeforePause;
  return next;
}

/** Terminal abort from active (non-terminal) states. */
export function abort(plan: Plan, reason = "aborted"): Plan {
  assertStatus(plan, "abort", ["draft", "approved", "scheduled", "running", "paused"]);
  const next = clonePlan(plan);
  next.status = "failed";
  next.failureReason = reason;
  delete next.currentRun;
  delete next.statusBeforePause;
  return next;
}

export function applyCommit(plan: Plan, index: number, clock: Clock): Plan {
  if (plan.status !== "running") {
    throw new IllegalTransitionError(plan.status, "applyCommit");
  }

  const known = plan.commitGroups.some((group) => group.index === index);
  if (!known) {
    throw new UnknownCommitIndexError(index);
  }

  if (plan.appliedIndexes.includes(index)) {
    throw new AlreadyAppliedError(index);
  }

  if (index !== plan.nextIndex) {
    throw new OutOfOrderError(index, plan.nextIndex);
  }

  const appliedAt = clock.now().toISOString();
  const next = clonePlan(plan);
  next.appliedIndexes = [...plan.appliedIndexes, index];
  next.nextIndex = plan.nextIndex + 1;
  next.lastAppliedAt = appliedAt;
  next.status = "scheduled";
  delete next.currentRun;
  delete next.statusBeforePause;
  return next;
}
