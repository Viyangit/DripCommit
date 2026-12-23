import { describe, expect, it } from "vitest";
import {
  AlreadyAppliedError,
  applyCommit,
  approve,
  complete,
  createPlan,
  EmptyPlanError,
  fail,
  IllegalTransitionError,
  InvalidScheduleError,
  OutOfOrderError,
  pause,
  resume,
  schedule,
  startRun,
  UnknownCommitIndexError,
  type Clock,
  type Plan,
  type PlanStatus,
} from "./planStateMachine.js";

const fixedNow = new Date("2026-12-05T10:00:00.000Z");
const fixedClock: Clock = {
  now: () => fixedNow,
};

const validSchedule = {
  cron: "0 9 * * 1-5",
  timezone: "Asia/Kolkata",
} as const;

type Action =
  "approve" | "schedule" | "startRun" | "pause" | "resume" | "complete" | "fail" | "applyCommit";

const ALL_STATUSES: PlanStatus[] = [
  "draft",
  "approved",
  "scheduled",
  "running",
  "paused",
  "completed",
  "failed",
];

const ALL_ACTIONS: Action[] = [
  "approve",
  "schedule",
  "startRun",
  "pause",
  "resume",
  "complete",
  "fail",
  "applyCommit",
];

/** Legal (status, action) pairs for a plan that still has pending commits. */
const LEGAL_WITH_PENDING = new Set<string>([
  "draft:approve",
  "approved:schedule",
  "scheduled:startRun",
  "scheduled:pause",
  "scheduled:fail",
  "running:pause",
  "running:fail",
  "running:applyCommit",
  "paused:resume",
  "paused:fail",
]);

function draftPlan(overrides: Partial<Plan> = {}): Plan {
  return createPlan({
    id: "plan_test",
    commitGroups: [
      {
        index: 0,
        message: "chore: scaffold",
        files: ["package.json"],
        verificationCommand: "npm test",
      },
      {
        index: 1,
        message: "feat: add server",
        files: ["src/server.ts"],
        verificationCommand: "npm test",
      },
    ],
    ...overrides,
  });
}

function scheduledPlan(): Plan {
  return schedule(approve(draftPlan()), validSchedule);
}

function runningPlan(): Plan {
  return startRun(scheduledPlan(), fixedClock);
}

/** Apply every commit via one-commit runs, then complete. */
function completedPlan(): Plan {
  let plan: Plan = runningPlan();
  plan = applyCommit(plan, 0, fixedClock);
  plan = startRun(plan, fixedClock);
  plan = applyCommit(plan, 1, fixedClock);
  return complete(plan);
}

function planIn(status: PlanStatus): Plan {
  switch (status) {
    case "draft":
      return draftPlan();
    case "approved":
      return approve(draftPlan());
    case "scheduled":
      return scheduledPlan();
    case "running":
      return runningPlan();
    case "paused":
      return pause(runningPlan());
    case "completed":
      return completedPlan();
    case "failed":
      return fail(runningPlan(), "boom");
  }
}

function invoke(action: Action, plan: Plan): Plan {
  switch (action) {
    case "approve":
      return approve(plan);
    case "schedule":
      return schedule(plan, validSchedule);
    case "startRun":
      return startRun(plan, fixedClock);
    case "pause":
      return pause(plan);
    case "resume":
      return resume(plan, fixedClock);
    case "complete":
      return complete(plan);
    case "fail":
      return fail(plan, "reason");
    case "applyCommit":
      return applyCommit(plan, plan.nextIndex, fixedClock);
  }
}

const illegalCases = ALL_STATUSES.flatMap((status) =>
  ALL_ACTIONS.filter((action) => !LEGAL_WITH_PENDING.has(`${status}:${action}`)).map((action) => ({
    status,
    action,
  })),
);

describe("Plan state machine — legal transitions", () => {
  it("draft → approved", () => {
    const plan = approve(draftPlan());
    expect(plan).toMatchObject({ status: "approved" });
  });

  it("approved → scheduled", () => {
    const plan = schedule(approve(draftPlan()), validSchedule);
    expect(plan).toMatchObject({
      status: "scheduled",
      schedule: validSchedule,
    });
  });

  it("scheduled → running", () => {
    const plan = startRun(scheduledPlan(), fixedClock);
    expect(plan).toMatchObject({
      status: "running",
      currentRun: { startedAt: fixedNow.toISOString() },
    });
  });

  it("scheduled → paused", () => {
    expect(pause(scheduledPlan())).toMatchObject({ status: "paused" });
  });

  it("running → paused", () => {
    expect(pause(runningPlan())).toMatchObject({ status: "paused" });
  });

  it("running → scheduled after one commit (run finishes)", () => {
    const plan = applyCommit(runningPlan(), 0, fixedClock);
    expect(plan).toMatchObject({
      status: "scheduled",
      nextIndex: 1,
      appliedIndexes: [0],
      lastAppliedAt: fixedNow.toISOString(),
    });
  });

  it("resume() returns to scheduled when paused from scheduled", () => {
    const paused = pause(scheduledPlan());
    const plan = resume(paused, fixedClock);
    expect(plan).toMatchObject({ status: "scheduled" });
  });

  it("resume() returns to running when paused from running", () => {
    const paused = pause(runningPlan());
    const plan = resume(paused, fixedClock);
    expect(plan).toMatchObject({
      status: "running",
      currentRun: { startedAt: fixedNow.toISOString() },
    });
  });

  it("scheduled → completed when no commits are pending", () => {
    let plan: Plan = runningPlan();
    plan = applyCommit(plan, 0, fixedClock);
    plan = startRun(plan, fixedClock);
    plan = applyCommit(plan, 1, fixedClock);
    expect(plan).toMatchObject({ status: "scheduled", nextIndex: 2 });
    plan = complete(plan);
    expect(plan).toMatchObject({ status: "completed" });
  });

  it("complete() fails while commits are pending", () => {
    expect(() => complete(scheduledPlan())).toThrow(IllegalTransitionError);
    expect(() => complete(runningPlan())).toThrow(IllegalTransitionError);
  });

  it("running → failed", () => {
    const plan = fail(runningPlan(), "verify failed");
    expect(plan).toMatchObject({
      status: "failed",
      failureReason: "verify failed",
    });
  });

  it("paused → failed", () => {
    expect(fail(pause(runningPlan()), "aborted")).toMatchObject({
      status: "failed",
    });
  });

  it("scheduled → failed", () => {
    expect(fail(scheduledPlan(), "aborted before first run")).toMatchObject({
      status: "failed",
    });
  });
});

describe("Plan state machine — illegal transitions (full matrix)", () => {
  it.each(illegalCases)(
    "rejects $status → $action",
    ({ status, action }: { status: PlanStatus; action: Action }) => {
      expect(() => invoke(action, planIn(status))).toThrow(IllegalTransitionError);
    },
  );
});

describe("Plan commit application rules", () => {
  it("never applies the same commit twice", () => {
    let plan = applyCommit(runningPlan(), 0, fixedClock);
    plan = startRun(plan, fixedClock);
    expect(() => applyCommit(plan, 0, fixedClock)).toThrow(AlreadyAppliedError);
  });

  it("rejects applying a commit that is not the next pending index", () => {
    expect(() => applyCommit(runningPlan(), 1, fixedClock)).toThrow(OutOfOrderError);
  });

  it("records appliedAt from the injected clock", () => {
    const later = new Date("2026-12-05T18:30:00.000Z");
    const clock: Clock = { now: () => later };
    const plan = applyCommit(runningPlan(), 0, clock);
    expect(plan.lastAppliedAt).toBe(later.toISOString());
  });
});

describe("Plan immutability", () => {
  it("transitions never mutate the input plan", () => {
    const original = draftPlan();
    const snapshot = structuredClone(original);

    const approved = approve(original);
    expect(original).toEqual(snapshot);
    expect(approved).not.toBe(original);

    const scheduled = schedule(approved, validSchedule);
    const approvedSnapshot = structuredClone(approved);
    expect(approved).toEqual(approvedSnapshot);

    const running = startRun(scheduled, fixedClock);
    const scheduledSnapshot = structuredClone(scheduled);
    startRun(scheduled, fixedClock);
    expect(scheduled).toEqual(scheduledSnapshot);
    expect(running).not.toBe(scheduled);

    const runningSnapshot = structuredClone(running);
    const afterApply = applyCommit(running, 0, fixedClock);
    expect(running).toEqual(runningSnapshot);
    expect(afterApply).not.toBe(running);
  });
});

describe("Plan edge cases", () => {
  it("rejects createPlan with an empty commit group list", () => {
    expect(() => createPlan({ id: "empty", commitGroups: [] })).toThrow(EmptyPlanError);
  });

  it("rejects invalid cron", () => {
    expect(() =>
      schedule(approve(draftPlan()), {
        cron: "not-a-cron",
        timezone: "UTC",
      }),
    ).toThrow(InvalidScheduleError);
  });

  it("rejects invalid timezone", () => {
    expect(() =>
      schedule(approve(draftPlan()), {
        cron: "0 9 * * *",
        timezone: "Not/AZone",
      }),
    ).toThrow(InvalidScheduleError);
  });

  it("rejects an unknown commit index", () => {
    expect(() => applyCommit(runningPlan(), 99, fixedClock)).toThrow(UnknownCommitIndexError);
  });

  it.each(ALL_STATUSES.filter((status) => status !== "running") as PlanStatus[])(
    "rejects applyCommit while status is %s",
    (status) => {
      expect(() => applyCommit(planIn(status), 0, fixedClock)).toThrow(IllegalTransitionError);
    },
  );
});
