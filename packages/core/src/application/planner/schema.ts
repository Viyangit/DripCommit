import { z } from "zod";

export const VerificationKeySchema = z.enum(["install", "build", "test", "none"]);

export const LlmCommitGroupSchema = z.object({
  index: z.number().int().nonnegative(),
  message: z.string().min(1),
  files: z.array(z.string().min(1)).min(1),
  verification: VerificationKeySchema,
});

export const LlmPlannerOutputSchema = z.object({
  commitGroups: z.array(LlmCommitGroupSchema).min(1),
});

export type LlmPlannerOutput = z.infer<typeof LlmPlannerOutputSchema>;

export function parseLlmPlannerOutput(raw: string): LlmPlannerOutput {
  const trimmed = raw.trim();
  const unfenced = trimmed
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
  const parsed: unknown = JSON.parse(unfenced);
  return LlmPlannerOutputSchema.parse(parsed);
}
