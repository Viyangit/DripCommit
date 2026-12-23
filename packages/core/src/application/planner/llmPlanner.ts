import { ZodError } from "zod";
import {
  LlmProviderError,
  LlmRateLimitError,
  LlmTimeoutError,
  type LlmPort,
} from "../../ports/llmPort.js";
import type {
  PlannedCommitGroup,
  PlannerInput,
  PlannerPort,
  PlannerResult,
} from "../../ports/plannerPort.js";
import { buildPlannerPrompt, plannerOutputJsonSchema } from "./prompt.js";
import { sanitizeCommitMessage } from "./sanitize.js";
import { parseLlmPlannerOutput } from "./schema.js";
import { formatValidationErrors, semanticValidatePlan } from "./semanticValidate.js";

export interface LlmPlannerOptions {
  llm: LlmPort;
  fallback: PlannerPort;
  timeoutMs?: number;
  maxTokens?: number;
}

function toPlanned(groups: PlannedCommitGroup[]): PlannedCommitGroup[] {
  return groups.map((g) => ({
    ...g,
    message: sanitizeCommitMessage(g.message),
  }));
}

async function attempt(
  llm: LlmPort,
  input: PlannerInput,
  validationError: string | undefined,
  timeoutMs: number,
  maxTokens: number,
): Promise<PlannedCommitGroup[]> {
  const prompt = buildPlannerPrompt({
    targetCommitCount: input.targetCommitCount,
    stackHints: input.stackHints ?? [],
    fileInventory: input.files,
    importEdges: input.importEdges,
    ...(validationError !== undefined ? { validationError } : {}),
  });

  const response = await llm.complete({
    prompt,
    schema: plannerOutputJsonSchema,
    timeoutMs,
    maxTokens,
    temperature: 0,
  });

  const parsed = parseLlmPlannerOutput(response.text);
  const groups: PlannedCommitGroup[] = parsed.commitGroups.map((g) => ({
    index: g.index,
    message: g.message,
    files: g.files,
    verification: g.verification,
  }));

  const errors = semanticValidatePlan(groups, input.files);
  if (errors.length > 0) {
    throw new SemanticValidationError(formatValidationErrors(errors));
  }
  return toPlanned(groups);
}

export class SemanticValidationError extends Error {
  override readonly name = "SemanticValidationError";
  constructor(readonly details: string) {
    super(details);
  }
}

function shouldFallback(error: unknown): boolean {
  return (
    error instanceof LlmTimeoutError ||
    error instanceof LlmRateLimitError ||
    error instanceof LlmProviderError ||
    error instanceof SemanticValidationError ||
    error instanceof SyntaxError ||
    error instanceof ZodError
  );
}

export function createLlmPlanner(options: LlmPlannerOptions): PlannerPort {
  const timeoutMs = options.timeoutMs ?? 30_000;
  const maxTokens = options.maxTokens ?? 4_096;

  return {
    async plan(input: PlannerInput): Promise<PlannerResult> {
      try {
        try {
          const groups = await attempt(options.llm, input, undefined, timeoutMs, maxTokens);
          return { source: "llm", commitGroups: groups };
        } catch (first) {
          if (
            first instanceof SemanticValidationError ||
            first instanceof SyntaxError ||
            first instanceof ZodError
          ) {
            const details =
              first instanceof SemanticValidationError
                ? first.details
                : first instanceof Error
                  ? first.message
                  : "invalid JSON";
            try {
              const groups = await attempt(options.llm, input, details, timeoutMs, maxTokens);
              return { source: "llm", commitGroups: groups };
            } catch (second) {
              if (shouldFallback(second)) {
                return options.fallback.plan(input);
              }
              throw second;
            }
          }
          if (shouldFallback(first)) {
            return options.fallback.plan(input);
          }
          throw first;
        }
      } catch (error) {
        if (shouldFallback(error)) {
          return options.fallback.plan(input);
        }
        throw error;
      }
    },
  };
}
