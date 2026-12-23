import { z } from "zod";

export const CommitGroupSchema = z.object({
  index: z.number().int().nonnegative(),
  message: z.string().min(1),
  files: z.array(z.string().min(1)).min(1),
  verificationCommand: z.string(),
});

export const ScheduleSchema = z.object({
  cron: z.string().min(1),
  timezone: z.string().min(1),
  days: z.string().min(1).optional(),
  window: z.string().min(1).optional(),
  jitter: z.string().min(1).optional(),
});

export const RunSchema = z.object({
  startedAt: z.string().datetime({ offset: true }),
});

export const PlanStatusSchema = z.enum([
  "draft",
  "approved",
  "scheduled",
  "running",
  "paused",
  "completed",
  "failed",
]);

/** Zod schema for persisted plan.json (boundary validation). */
export const PlanJsonSchema = z.object({
  id: z.string().min(1),
  status: PlanStatusSchema,
  commitGroups: z.array(CommitGroupSchema).min(1),
  nextIndex: z.number().int().nonnegative(),
  appliedIndexes: z.array(z.number().int().nonnegative()),
  schedule: ScheduleSchema.optional(),
  currentRun: RunSchema.optional(),
  statusBeforePause: z.enum(["scheduled", "running"]).optional(),
  failureReason: z.string().optional(),
  lastAppliedAt: z.string().datetime({ offset: true }).optional(),
  source: z.enum(["llm", "heuristic"]).optional(),
});

export type PlanJson = z.infer<typeof PlanJsonSchema>;

export function parsePlanJson(input: unknown): PlanJson {
  return PlanJsonSchema.parse(input);
}
