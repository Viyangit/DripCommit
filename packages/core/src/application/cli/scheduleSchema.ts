import { z } from "zod";
import type { Schedule } from "../../domain/planStateMachine.js";

const CRON_PATTERN = /^\S+\s+\S+\s+\S+\s+\S+\s+\S+$/;

function isValidTimeZone(timezone: string): boolean {
  try {
    Intl.DateTimeFormat("en-US", { timeZone: timezone });
    return true;
  } catch {
    return false;
  }
}

export const CronScheduleInputSchema = z
  .object({
    mode: z.literal("cron"),
    cron: z
      .string()
      .min(1)
      .refine((c) => CRON_PATTERN.test(c.trim()), { message: "invalid cron expression" }),
    timezone: z.string().min(1).refine(isValidTimeZone, { message: "invalid timezone" }),
  })
  .strict();

export const WindowScheduleInputSchema = z
  .object({
    mode: z.literal("window"),
    days: z.string().min(1),
    window: z.string().min(1),
    jitter: z.string().min(1),
    timezone: z.string().min(1).refine(isValidTimeZone, { message: "invalid timezone" }),
  })
  .strict();

export const ScheduleCliInputSchema = z.union([CronScheduleInputSchema, WindowScheduleInputSchema]);

export type ScheduleCliInput = z.infer<typeof ScheduleCliInputSchema>;

/**
 * Persist schedule for plan.json + workflow generation.
 * Window mode wakes at window-start (UTC cron approximated as 09:00 weekdays for MVP)
 * and applies real timezone/window/jitter in the Action gate step.
 */
export function toStoredSchedule(input: ScheduleCliInput): Schedule {
  if (input.mode === "cron") {
    return { cron: input.cron.trim(), timezone: input.timezone };
  }
  return {
    cron: "0 9 * * 1-5",
    timezone: input.timezone,
    days: input.days,
    window: input.window,
    jitter: input.jitter,
  };
}
