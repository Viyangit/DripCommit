import type { Plan } from "../../domain/planStateMachine.js";
import { digestFiles, prefixCacheKey } from "./cache.js";
import { findForwardDependencyIssues } from "./dependencyOrder.js";
import { firstFiftyLines } from "./preview.js";
import type {
  PrefixCacheStore,
  CommandRunner,
  ValidateReport,
  ValidateStepResult,
  WorktreeFactory,
} from "./types.js";

export interface ValidatePlanOptions {
  runner: CommandRunner;
  worktrees: WorktreeFactory;
  cache: PrefixCacheStore;
  /** Per-command timeout. Defaults to 120_000. */
  timeoutMs?: number;
}

function isNoopCommand(command: string): boolean {
  const trimmed = command.trim();
  return trimmed.length === 0 || trimmed === "none";
}

function cumulativeFiles(
  plan: Plan,
  contents: Map<string, string>,
  upToIndex: number,
): Array<{ path: string; content: string }> {
  const files: Array<{ path: string; content: string }> = [];
  const seen = new Set<string>();
  for (const group of plan.commitGroups) {
    if (group.index > upToIndex) {
      break;
    }
    for (const rel of group.files) {
      if (seen.has(rel)) {
        continue;
      }
      seen.add(rel);
      files.push({ path: rel, content: contents.get(rel) ?? "" });
    }
  }
  return files;
}

/**
 * Validate each commit's cumulative tree with the configured command.
 * Detects forward dependencies, honors timeouts, and caches unchanged prefixes.
 */
export async function validatePlan(
  plan: Plan,
  contents: Map<string, string>,
  options: ValidatePlanOptions,
): Promise<ValidateReport> {
  const timeoutMs = options.timeoutMs ?? 120_000;
  const dependencyIssues = findForwardDependencyIssues(plan, contents);
  const steps: ValidateStepResult[] = [];

  for (const group of plan.commitGroups) {
    const command = group.verificationCommand;
    const started = Date.now();

    if (isNoopCommand(command)) {
      steps.push({
        index: group.index,
        message: group.message,
        command: command.trim() || "none",
        status: "skipped",
        outputPreview: "",
        durationMs: Date.now() - started,
        cacheHit: false,
      });
      continue;
    }

    const files = cumulativeFiles(plan, contents, group.index);
    const contentDigest = digestFiles(files);
    const cacheKey = prefixCacheKey({
      planId: plan.id,
      upToIndex: group.index,
      command,
      contentDigest,
    });

    const cached = options.cache.get(cacheKey);
    if (cached) {
      steps.push({
        index: group.index,
        message: group.message,
        command,
        status: cached.status === "pass" ? "cached_pass" : "cached_fail",
        outputPreview: cached.outputPreview,
        durationMs: Date.now() - started,
        cacheHit: true,
      });
      continue;
    }

    const runResult = await options.worktrees.withTempWorktree(async (session) => {
      await session.writeFiles(files);
      return options.runner.run(command, session.cwd, { timeoutMs });
    });

    const outputPreview = firstFiftyLines(runResult.output);
    const durationMs = Date.now() - started;

    if (runResult.timedOut) {
      steps.push({
        index: group.index,
        message: group.message,
        command,
        status: "timeout",
        outputPreview,
        durationMs,
        cacheHit: false,
      });
      continue;
    }

    const status = runResult.exitCode === 0 ? "pass" : "fail";
    options.cache.set(cacheKey, { status, outputPreview });
    steps.push({
      index: group.index,
      message: group.message,
      command,
      status,
      outputPreview,
      durationMs,
      cacheHit: false,
    });
  }

  const stepsOk = steps.every(
    (s) =>
      s.status === "pass" ||
      s.status === "cached_pass" ||
      s.status === "skipped",
  );

  return {
    planId: plan.id,
    ok: stepsOk && dependencyIssues.length === 0,
    steps,
    dependencyIssues,
  };
}
