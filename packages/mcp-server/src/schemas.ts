import { z } from "zod";

/** Absolute or relative path to a git repository managed by DripCommit. */
export const RepoPathSchema = z
  .string()
  .min(1)
  .describe("Path to the target git repository (absolute preferred).");

export const AnalyzeRepoInputSchema = z
  .object({
    repoPath: RepoPathSchema,
  })
  .strict();

export const GeneratePlanInputSchema = z
  .object({
    repoPath: RepoPathSchema,
    force: z
      .boolean()
      .optional()
      .describe("Overwrite an existing non-draft or edited draft plan. Default false."),
  })
  .strict();

export const ValidatePlanInputSchema = z
  .object({
    repoPath: RepoPathSchema,
    timeoutMs: z
      .number()
      .int()
      .positive()
      .optional()
      .describe("Per-commit verification timeout in milliseconds. Default 120000."),
  })
  .strict();

const CommitGroupInputSchema = z
  .object({
    index: z.number().int().nonnegative().describe("0-based contiguous commit index."),
    message: z.string().min(1).describe("Conventional commit message for this drip commit."),
    files: z
      .array(z.string().min(1))
      .min(1)
      .describe("Repo-relative file paths included in this commit."),
    verificationCommand: z
      .string()
      .describe('Shell command to verify cumulative state, or "none".'),
  })
  .strict();

export const EditPlanInputSchema = z
  .object({
    repoPath: RepoPathSchema,
    commitGroups: z
      .array(CommitGroupInputSchema)
      .min(1)
      .optional()
      .describe("Replace the entire draft commitGroups list. Mutually exclusive with updates."),
    updates: z
      .array(
        z
          .object({
            index: z.number().int().nonnegative(),
            message: z.string().min(1).optional(),
            files: z.array(z.string().min(1)).min(1).optional(),
            verificationCommand: z.string().optional(),
          })
          .strict(),
      )
      .min(1)
      .optional()
      .describe("Patch draft commit groups by index. Mutually exclusive with commitGroups."),
  })
  .strict()
  .refine(
    (v) => (v.commitGroups !== undefined) !== (v.updates !== undefined),
    { message: "provide exactly one of commitGroups or updates" },
  );

export const SchedulePlanInputSchema = z
  .object({
    repoPath: RepoPathSchema,
    cron: z
      .string()
      .min(1)
      .describe('5-field cron expression, e.g. "0 9 * * 1-5".'),
    timezone: z
      .string()
      .min(1)
      .default("UTC")
      .describe("IANA timezone for the schedule. Default UTC."),
    force: z
      .boolean()
      .optional()
      .describe("Overwrite an existing drip.yml workflow. Default false."),
    confirm: z
      .boolean()
      .optional()
      .describe(
        "Must be true to mutate. Without confirm, returns a preview of the schedule and workflow only.",
      ),
  })
  .strict();

export const StatusInputSchema = z
  .object({
    repoPath: RepoPathSchema,
  })
  .strict();

export const PauseInputSchema = z
  .object({
    repoPath: RepoPathSchema,
  })
  .strict();

export const ResumeInputSchema = z
  .object({
    repoPath: RepoPathSchema,
  })
  .strict();

export const FlushInputSchema = z
  .object({
    repoPath: RepoPathSchema,
    confirm: z
      .boolean()
      .optional()
      .describe(
        "Must be true to publish remaining commits. Without confirm, returns a preview of indexes that would be flushed.",
      ),
    dryRun: z
      .boolean()
      .optional()
      .describe("When confirm is true, simulate without mutating git/plan. Default false."),
  })
  .strict();
