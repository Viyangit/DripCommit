export const packageName = "@dripcommit/core" as const;

export {
  AlreadyAppliedError,
  EmptyPlanError,
  IllegalTransitionError,
  InvalidScheduleError,
  OutOfOrderError,
  PathEscapesRepoError,
  UnknownCommitIndexError,
} from "./domain/errors.js";

export {
  abort,
  applyCommit,
  approve,
  complete,
  createPlan,
  fail,
  pause,
  resume,
  retry,
  schedule,
  startRun,
  type Clock,
  type CommitGroup,
  type Plan,
  type PlanStatus,
  type Run,
  type Schedule,
} from "./domain/planStateMachine.js";

export { assertWithinRepoRoot } from "./application/pathPolicy.js";

export {
  createPublisher,
  dripIdTrailerValue,
  LockAcquireError,
  LockFencingError,
  LockHeldError,
  LockUnavailableError,
  LockReleaseError,
  NonFastForwardError,
  PublishError,
  PushRejectedError,
  SecretScanError,
  type ContentPort,
  type CrashPoint,
  type PublishGitPort,
  type PublisherDeps,
  type PublisherLogger,
} from "./application/publisher.js";
export {
  computeBackoffDelayMs,
  withExponentialBackoff,
  type BackoffOptions,
} from "./application/resilience/backoff.js";
export {
  RetriesExhaustedError,
  RetryAfterTooLargeError,
  getRetryAfterMs,
  isRetryableError,
} from "./application/resilience/errors.js";

export { AppError, type ExitCode } from "./application/cli/errors.js";
export {
  abortPlan,
  analyzeRepo,
  approvePlan,
  createDraftPlan,
  editPlan,
  EditPlanInputSchema,
  flushPlan,
  getStatus,
  initRepo,
  pausePlan,
  resumePlan,
  retryPlan,
  runOnce,
  schedulePlan,
  validatePlanRepo,
  type EditPlanInput,
  type RunAction,
  type RunOptions,
} from "./application/cli/useCases.js";
export type { BuiltInventory } from "./application/planner/inventory.js";
export {
  createMemoryPrefixCache,
  createExecaCommandRunner,
  createFilePrefixCache,
  createFsWorktreeFactory,
  findForwardDependencyIssues,
  firstFiftyLines,
  formatValidateReportTable,
  validatePlan,
  type CommandRunner,
  type DependencyIssue,
  type PrefixCacheStore,
  type ValidatePlanOptions,
  type ValidateReport,
  type ValidateStatus,
  type ValidateStepResult,
  type WorktreeFactory,
} from "./application/validator/index.js";
export {
  ScheduleCliInputSchema,
  toStoredSchedule,
  type ScheduleCliInput,
} from "./application/cli/scheduleSchema.js";
export { renderDripWorkflow } from "./application/cli/workflowTemplate.js";
export { readConfig, writeConfig, readPlan, writePlan } from "./application/cli/store.js";
export { createExecaGit, gitChildEnv, type ExecaGitOptions } from "./infra/execaGit.js";

export type { GitFile, GitPort } from "./ports/gitPort.js";
export type { LockPort, LockToken } from "./ports/lockPort.js";
export type { StatePort } from "./ports/statePort.js";
export type { VerifyPort } from "./ports/verifyPort.js";
export type { SecretScanPort } from "./ports/secretScanPort.js";
export type {
  ImportEdge,
  InventoryEntry,
  PlannedCommitGroup,
  PlannerInput,
  PlannerPort,
  PlannerResult,
  VerificationKey,
} from "./ports/plannerPort.js";
export type { LlmPort, LlmRequest, LlmResponse, LlmUsage } from "./ports/llmPort.js";
export { LlmProviderError, LlmRateLimitError, LlmTimeoutError } from "./ports/llmPort.js";
export { createHeuristicPlanner } from "./application/planner/heuristicPlanner.js";
export { createLlmPlanner } from "./application/planner/llmPlanner.js";
export { createFakeLlm } from "./application/planner/fakeLlm.js";
export {
  buildPlannerPrompt,
  plannerOutputJsonSchema,
  TINY_REPO_THRESHOLD_FILES,
} from "./application/planner/prompt.js";
export {
  buildInventoryFromRepo,
  defaultTargetCommitCount,
} from "./application/planner/inventory.js";
export { mapVerification, detectRepoScripts } from "./application/planner/mapVerification.js";
export { plannerResultToPlan } from "./application/planner/toPlan.js";
export type { PlanSource } from "./domain/planStateMachine.js";

export {
  CommitGroupSchema,
  parsePlanJson,
  PlanJsonSchema,
  PlanStatusSchema,
  RunSchema,
  ScheduleSchema,
  type PlanJson,
} from "./schemas/plan.js";
