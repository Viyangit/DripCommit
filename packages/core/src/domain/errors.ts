export class IllegalTransitionError extends Error {
  override readonly name = "IllegalTransitionError";
  constructor(
    readonly from: string,
    readonly action: string,
  ) {
    super(`Illegal transition: cannot ${action} from ${from}`);
  }
}

export class AlreadyAppliedError extends Error {
  override readonly name = "AlreadyAppliedError";
  constructor(readonly index: number) {
    super(`Commit index ${index} was already applied`);
  }
}

export class OutOfOrderError extends Error {
  override readonly name = "OutOfOrderError";
  constructor(
    readonly index: number,
    readonly expected: number,
  ) {
    super(`Commit index ${index} is out of order; expected ${expected}`);
  }
}

export class EmptyPlanError extends Error {
  override readonly name = "EmptyPlanError";
  constructor() {
    super("Plan must contain at least one commit group");
  }
}

export class InvalidScheduleError extends Error {
  override readonly name = "InvalidScheduleError";
  constructor(readonly reason: string) {
    super(`Invalid schedule: ${reason}`);
  }
}

export class UnknownCommitIndexError extends Error {
  override readonly name = "UnknownCommitIndexError";
  constructor(readonly index: number) {
    super(`Unknown commit index: ${index}`);
  }
}

export class PathEscapesRepoError extends Error {
  override readonly name = "PathEscapesRepoError";
  constructor(readonly attemptedPath: string) {
    super(`Path escapes repository root: ${attemptedPath}`);
  }
}
