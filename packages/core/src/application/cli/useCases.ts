import { access } from "node:fs/promises";
import path from "node:path";
import {
  abort as abortPlanDomain,
  approve as approveDomain,
  pause as pauseDomain,
  resume as resumeDomain,
  retry as retryDomain,
  schedule as scheduleDomain,
  type Clock,
  type Plan,
} from "../../domain/planStateMachine.js";
import { IllegalTransitionError, InvalidScheduleError } from "../../domain/errors.js";
import { createPublisher, LockAcquireError, type PublishGitPort } from "../publisher.js";
import { assertWithinRepoRoot } from "../pathPolicy.js";
import { createExecaGit } from "../../infra/execaGit.js";
import { AppError } from "./errors.js";
import { createFileLock } from "./fileLock.js";
import { buildHeuristicPlan } from "./heuristicPlan.js";
import { configPath, validateCachePath } from "./dripPaths.js";
import {
  toStoredSchedule,
  type ScheduleCliInput,
  ScheduleCliInputSchema,
} from "./scheduleSchema.js";
import {
  fingerprintPlan,
  planFileExists,
  readConfig,
  readPlan,
  workflowFileExists,
  writeConfig,
  writePlan,
  writeWorkflowFile,
} from "./store.js";
import {
  createExecaCommandRunner,
  createFilePrefixCache,
  createFsWorktreeFactory,
  formatValidateReportTable,
  validatePlan,
  type ValidateReport,
} from "../validator/index.js";
import { buildInventoryFromRepo, type BuiltInventory } from "../planner/inventory.js";
import { CommitGroupSchema } from "../../schemas/plan.js";
import type { CommitGroup } from "../../domain/planStateMachine.js";
import { z } from "zod";

const systemClock: Clock = { now: () => new Date() };

async function assertGitRepo(repoRoot: string): Promise<void> {
  try {
    await access(path.join(repoRoot, ".git"));
  } catch {
    throw new AppError("NOT_A_REPO", "Not a git repository", "run git init first", 1);
  }
}

function mapDomainError(error: unknown): never {
  if (error instanceof AppError) {
    throw error;
  }
  if (error instanceof IllegalTransitionError) {
    throw new AppError("ILLEGAL_TRANSITION", error.message, "check dripcommit status", 2);
  }
  if (error instanceof InvalidScheduleError) {
    throw new AppError("INVALID_SCHEDULE", error.message, "pass a valid --cron and --timezone", 1);
  }
  if (error instanceof LockAcquireError) {
    throw new AppError(
      "LOCK_HELD",
      "Repository lock is held",
      "wait for the lock TTL or stop the other run",
      4,
    );
  }
  throw new AppError(
    "INTERNAL",
    error instanceof Error ? error.message : String(error),
    "re-run with --debug",
    3,
  );
}

export async function initRepo(
  repoRoot: string,
): Promise<{ repoRoot: string; configPath: string }> {
  const root = path.resolve(repoRoot);
  await assertGitRepo(root);
  await writeConfig(root, { repoRoot: root });
  return { repoRoot: root, configPath: configPath(root) };
}

export async function createDraftPlan(
  repoRoot: string,
  options: { force?: boolean } = {},
): Promise<Plan> {
  const root = path.resolve(repoRoot);
  await assertGitRepo(root);
  const config = await readConfig(root);
  if (!config) {
    throw new AppError("CONFIG_MISSING", "DripCommit is not initialized", "run dripcommit init", 2);
  }

  if (await planFileExists(root)) {
    const existing = await readPlan(root);
    if (existing.status === "draft") {
      const currentFp = fingerprintPlan(existing);
      if (config.planFingerprint && config.planFingerprint !== currentFp && !options.force) {
        throw new AppError(
          "DRAFT_EDITED",
          "Draft plan was edited",
          "re-run with --force to overwrite",
          2,
        );
      }
      if (!options.force && config.planFingerprint === currentFp) {
        // allow replace of untouched generated draft without --force? Table: need --force if edited.
        // Untouched: allow overwrite by default for regenerate, or require force always if exists?
        // "needs --force if the existing draft was edited" → unedited can replace without --force
      } else if (!options.force && !config.planFingerprint) {
        // exists but no fingerprint — treat as edited
        throw new AppError(
          "DRAFT_EDITED",
          "Draft plan was edited",
          "re-run with --force to overwrite",
          2,
        );
      }
    } else if (!options.force) {
      throw new AppError(
        "PLAN_EXISTS",
        `Plan already exists in status ${existing.status}`,
        "use --force to replace with a new draft",
        2,
      );
    }
  }

  const plan = await buildHeuristicPlan(root, `plan_${Date.now().toString(16)}`);
  await writePlan(root, plan);
  await writeConfig(root, { ...config, planFingerprint: fingerprintPlan(plan) });
  return plan;
}

export async function approvePlan(repoRoot: string): Promise<Plan> {
  try {
    const root = path.resolve(repoRoot);
    const plan = approveDomain(await readPlan(root));
    await writePlan(root, plan);
    return plan;
  } catch (error) {
    mapDomainError(error);
  }
}

export async function schedulePlan(
  repoRoot: string,
  input: ScheduleCliInput,
  options: { force?: boolean; dryRun?: boolean } = {},
): Promise<{
  plan: Plan;
  schedule: { cron: string; timezone: string };
  workflowPath: string;
  dryRun: boolean;
}> {
  try {
    const root = path.resolve(repoRoot);
    const parsed = ScheduleCliInputSchema.parse(input);
    const stored = toStoredSchedule(parsed);
    let plan = await readPlan(root);
    plan = scheduleDomain(plan, stored);

    const { renderDripWorkflow } = await import("./workflowTemplate.js");
    const wf = renderDripWorkflow({ schedule: stored });

    const target = path.join(root, ".github", "workflows", "drip.yml");
    if ((await workflowFileExists(root)) && !options.force && !options.dryRun) {
      throw new AppError(
        "WORKFLOW_EXISTS",
        "Workflow file already exists",
        "re-run with --force to overwrite",
        1,
      );
    }

    if (!options.dryRun) {
      await writePlan(root, plan);
      await writeWorkflowFile(root, wf);
    }

    return { plan, schedule: stored, workflowPath: target, dryRun: Boolean(options.dryRun) };
  } catch (error) {
    if (error instanceof AppError) {
      throw error;
    }
    const { ZodError } = await import("zod");
    if (error instanceof ZodError) {
      throw new AppError(
        "INVALID_SCHEDULE",
        "Invalid schedule options",
        "fix --cron/--timezone or --days/--window/--jitter",
        1,
      );
    }
    mapDomainError(error);
  }
}

export async function getStatus(repoRoot: string): Promise<Plan> {
  return readPlan(path.resolve(repoRoot));
}

export async function analyzeRepo(repoRoot: string): Promise<BuiltInventory> {
  const root = path.resolve(repoRoot);
  await assertGitRepo(root);
  return buildInventoryFromRepo(root);
}

const CommitGroupPatchSchema = z
  .object({
    index: z.number().int().nonnegative(),
    message: z.string().min(1).optional(),
    files: z.array(z.string().min(1)).min(1).optional(),
    verificationCommand: z.string().optional(),
  })
  .strict();

export const EditPlanInputSchema = z
  .object({
    /** Replace the full commitGroups list (draft only). */
    commitGroups: z.array(CommitGroupSchema).min(1).optional(),
    /** Patch individual groups by index (draft only). */
    updates: z.array(CommitGroupPatchSchema).min(1).optional(),
  })
  .strict()
  .refine(
    (v) =>
      (v.commitGroups !== undefined) !== (v.updates !== undefined),
    { message: "provide exactly one of commitGroups or updates" },
  );

export type EditPlanInput = z.infer<typeof EditPlanInputSchema>;

/**
 * Edit a draft plan in place. Rejects non-draft plans.
 */
export async function editPlan(repoRoot: string, input: EditPlanInput): Promise<Plan> {
  const root = path.resolve(repoRoot);
  await assertGitRepo(root);
  const parsed = EditPlanInputSchema.parse(input);
  const current = await readPlan(root);
  if (current.status !== "draft") {
    throw new AppError(
      "PLAN_NOT_DRAFT",
      `Plan is ${current.status}; only draft plans can be edited`,
      "abort or finish the current plan, then run generate_plan",
      2,
    );
  }

  let commitGroups: CommitGroup[];
  if (parsed.commitGroups) {
    commitGroups = structuredClone(parsed.commitGroups);
  } else {
    const byIndex = new Map(current.commitGroups.map((g) => [g.index, structuredClone(g)]));
    for (const update of parsed.updates ?? []) {
      const existing = byIndex.get(update.index);
      if (!existing) {
        throw new AppError(
          "UNKNOWN_COMMIT_INDEX",
          `No commit group at index ${update.index}`,
          "pass an index that exists in the current draft",
          1,
        );
      }
      if (update.message !== undefined) {
        existing.message = update.message;
      }
      if (update.files !== undefined) {
        existing.files = [...update.files];
      }
      if (update.verificationCommand !== undefined) {
        existing.verificationCommand = update.verificationCommand;
      }
      byIndex.set(update.index, existing);
    }
    commitGroups = [...byIndex.values()].sort((a, b) => a.index - b.index);
  }

  // Contiguous indexes starting at 0
  for (let i = 0; i < commitGroups.length; i++) {
    if (commitGroups[i]!.index !== i) {
      throw new AppError(
        "PLAN_INVALID",
        `commitGroups indexes must be contiguous starting at 0 (found ${commitGroups[i]!.index} at position ${i})`,
        "renumber commitGroups indexes 0..n-1",
        1,
      );
    }
  }

  const next: Plan = {
    ...current,
    commitGroups,
    nextIndex: 0,
    appliedIndexes: [],
  };
  await writePlan(root, next);
  const config = await readConfig(root);
  if (config) {
    await writeConfig(root, { ...config, planFingerprint: fingerprintPlan(next) });
  }
  return next;
}

export async function pausePlan(repoRoot: string): Promise<Plan> {
  try {
    const root = path.resolve(repoRoot);
    const plan = pauseDomain(await readPlan(root));
    await writePlan(root, plan);
    return plan;
  } catch (error) {
    mapDomainError(error);
  }
}

export async function resumePlan(repoRoot: string): Promise<Plan> {
  try {
    const root = path.resolve(repoRoot);
    const plan = resumeDomain(await readPlan(root), systemClock);
    await writePlan(root, plan);
    return plan;
  } catch (error) {
    mapDomainError(error);
  }
}

export async function retryPlan(repoRoot: string): Promise<Plan> {
  try {
    const root = path.resolve(repoRoot);
    const plan = retryDomain(await readPlan(root));
    await writePlan(root, plan);
    return plan;
  } catch (error) {
    mapDomainError(error);
  }
}

export async function abortPlan(repoRoot: string): Promise<Plan> {
  try {
    const root = path.resolve(repoRoot);
    const plan = abortPlanDomain(await readPlan(root), "aborted by user");
    await writePlan(root, plan);
    return plan;
  } catch (error) {
    mapDomainError(error);
  }
}

export type RunAction = "published" | "paused" | "noop" | "completed";

export interface RunOptions {
  dryRun?: boolean;
  git?: PublishGitPort;
  worktreePath?: string;
  /** Folder holding the finished project (e.g. a checkout of drip-source). Defaults to the repo root. */
  sourceRoot?: string;
}

export async function runOnce(
  repoRoot: string,
  options: RunOptions = {},
): Promise<{ action: RunAction; plan: Plan; index?: number; dryRun: boolean }> {
  const root = path.resolve(repoRoot);
  const sourceRoot = path.resolve(options.sourceRoot ?? root);
  const plan = await readPlan(root);

  if (plan.status === "paused") {
    return { action: "paused", plan, dryRun: Boolean(options.dryRun) };
  }
  if (plan.status === "completed" || plan.nextIndex >= plan.commitGroups.length) {
    return { action: "completed", plan, dryRun: Boolean(options.dryRun) };
  }
  if (plan.status !== "scheduled" && plan.status !== "running") {
    if (plan.status === "failed") {
      throw new AppError("PLAN_FAILED", "Plan is failed", "run dripcommit retry", 2);
    }
    throw new AppError(
      "NOT_SCHEDULED",
      `Plan status is ${plan.status}`,
      "run dripcommit schedule",
      2,
    );
  }

  try {
    await access(sourceRoot);
  } catch {
    throw new AppError(
      "SOURCE_MISSING",
      `Source folder not found: ${sourceRoot}`,
      "pass --source pointing at the finished project (e.g. a checkout of drip-source)",
      2,
    );
  }

  if (options.dryRun) {
    return {
      action: "published",
      plan,
      index: plan.nextIndex,
      dryRun: true,
    };
  }

  const clock = systemClock;
  const git = options.git ?? createExecaGit({ repoRoot: root });
  const worktreePath = options.worktreePath ?? path.join(root, ".drip", "worktree");
  const lock = createFileLock(root, clock);

  try {
    await git.createWorktree(worktreePath);
  } catch {
    // worktree may already exist from a prior crash
    try {
      await git.resetWorktree();
    } catch {
      await git.createWorktree(worktreePath);
    }
  }

  const index = plan.nextIndex;
  const publisher = createPublisher({
    repoId: root,
    worktreePath,
    lockTtlMs: 60_000,
    clock,
    git,
    lock,
    state: {
      async loadPlan() {
        return readPlan(root);
      },
      async savePlan(next) {
        await writePlan(root, next);
      },
    },
    verify: {
      async run(command, cwd) {
        if (command === "none" || command.trim() === "") {
          return;
        }
        const { execa } = await import("execa");
        await execa(command, {
          cwd,
          shell: true,
          timeout: 120_000,
          extendEnv: true,
        });
      },
    },
    secretScan: {
      async scan() {
        // MVP: no-op scanner
      },
    },
    content: {
      async resolveFiles(p, commitIndex) {
        const { readFile } = await import("node:fs/promises");
        const group = p.commitGroups.find((g) => g.index === commitIndex);
        if (!group) {
          return [];
        }
        const files = [];
        for (const rel of group.files) {
          const absolute = assertWithinRepoRoot(sourceRoot, rel);
          let content: string;
          try {
            content = await readFile(absolute, "utf8");
          } catch {
            throw new AppError(
              "SOURCE_FILE_MISSING",
              `Planned file ${rel} is missing from ${sourceRoot}`,
              "restore the file in the source folder or edit the plan",
              2,
            );
          }
          files.push({ path: rel, content });
        }
        return files;
      },
    },
  });

  try {
    await publisher.publishOnce();
  } catch (error) {
    mapDomainError(error);
  } finally {
    await git.cleanup().catch(() => undefined);
  }

  const updated = await readPlan(root);
  return { action: "published", plan: updated, index, dryRun: false };
}

export async function validatePlanRepo(
  repoRoot: string,
  options: { timeoutMs?: number } = {},
): Promise<{ report: ValidateReport; table: string }> {
  const root = path.resolve(repoRoot);
  await assertGitRepo(root);
  const plan = await readPlan(root);

  const contents = new Map<string, string>();
  const { readFile } = await import("node:fs/promises");
  for (const group of plan.commitGroups) {
    for (const rel of group.files) {
      if (contents.has(rel)) {
        continue;
      }
      try {
        contents.set(rel, await readFile(path.join(root, rel), "utf8"));
      } catch {
        contents.set(rel, "");
      }
    }
  }

  const cache = createFilePrefixCache(validateCachePath(root));
  await cache.hydrate();

  const report = await validatePlan(plan, contents, {
    runner: createExecaCommandRunner(),
    worktrees: createFsWorktreeFactory(),
    cache,
    ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
  });

  await cache.persist();
  return { report, table: formatValidateReportTable(report) };
}

export async function flushPlan(
  repoRoot: string,
  options: RunOptions = {},
): Promise<{
  published: number[];
  failedAt?: number;
  plan: Plan;
  dryRun: boolean;
  error?: AppError;
}> {
  const published: number[] = [];
  let plan = await readPlan(path.resolve(repoRoot));

  while (
    plan.status !== "completed" &&
    plan.status !== "paused" &&
    plan.nextIndex < plan.commitGroups.length
  ) {
    const index = plan.nextIndex;
    try {
      const result = await runOnce(repoRoot, options);
      plan = result.plan;
      if (result.action === "published" && result.index !== undefined) {
        published.push(result.index);
      }
      if (result.action === "paused" || result.action === "completed" || result.action === "noop") {
        break;
      }
      if (options.dryRun) {
        break;
      }
      if (plan.nextIndex === index && !options.dryRun) {
        break;
      }
    } catch (error) {
      const latest = await readPlan(path.resolve(repoRoot));
      const appError =
        error instanceof AppError
          ? error
          : new AppError(
              "FLUSH_FAILED",
              error instanceof Error ? error.message : String(error),
              "check dripcommit status and retry",
              3,
            );
      return {
        published,
        failedAt: index,
        plan: latest,
        dryRun: Boolean(options.dryRun),
        error: appError,
      };
    }
  }

  return { published, plan, dryRun: Boolean(options.dryRun) };
}
