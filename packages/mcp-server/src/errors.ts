import { AppError } from "@dripcommit/core";
import { ZodError } from "zod";

export interface StructuredErrorBody {
  ok: false;
  code: string;
  message: string;
  fix: string;
}

export function toStructuredError(error: unknown): StructuredErrorBody {
  if (error instanceof AppError) {
    return {
      ok: false,
      code: error.code,
      message: error.message,
      fix: error.fix,
    };
  }
  if (error instanceof ZodError) {
    return {
      ok: false,
      code: "INVALID_INPUT",
      message: error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("; "),
      fix: "fix the tool arguments to match the schema",
    };
  }
  return {
    ok: false,
    code: "INTERNAL",
    message: error instanceof Error ? error.message : String(error),
    fix: "retry; if it persists, run get_status and inspect the plan",
  };
}

export function errorToolResult(error: unknown): {
  isError: true;
  content: Array<{ type: "text"; text: string }>;
} {
  const body = toStructuredError(error);
  return {
    isError: true,
    content: [{ type: "text", text: JSON.stringify(body) }],
  };
}

export function okToolResult(payload: Record<string, unknown>): {
  content: Array<{ type: "text"; text: string }>;
} {
  return {
    content: [{ type: "text", text: JSON.stringify({ ok: true, ...payload }) }],
  };
}
