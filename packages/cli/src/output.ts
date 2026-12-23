import { AppError, type ExitCode } from "@dripcommit/core";

export interface GlobalOpts {
  json?: boolean;
  debug?: boolean;
}

export function printSuccess(
  opts: GlobalOpts,
  payload: Record<string, unknown>,
  human: string,
): void {
  if (opts.json) {
    process.stdout.write(`${JSON.stringify({ ok: true, ...payload })}\n`);
    return;
  }
  process.stdout.write(`${human}\n`);
}

export function printError(opts: GlobalOpts, error: unknown): ExitCode {
  if (error instanceof AppError) {
    if (opts.json) {
      process.stdout.write(
        `${JSON.stringify({
          ok: false,
          code: error.code,
          message: error.message,
          fix: error.fix,
        })}\n`,
      );
    } else {
      process.stderr.write(`error: ${error.message}\n`);
      process.stderr.write(`fix: ${error.fix}\n`);
    }
    if (opts.debug && error.stack) {
      process.stderr.write(`${error.stack}\n`);
    }
    return error.exitCode;
  }

  const message = error instanceof Error ? error.message : String(error);
  if (opts.json) {
    process.stdout.write(
      `${JSON.stringify({
        ok: false,
        code: "INTERNAL",
        message,
        fix: "re-run with --debug",
      })}\n`,
    );
  } else {
    process.stderr.write(`error: ${message}\n`);
    process.stderr.write(`fix: re-run with --debug\n`);
  }
  if (opts.debug && error instanceof Error && error.stack) {
    process.stderr.write(`${error.stack}\n`);
  }
  return 3;
}

export function requireYes(opts: GlobalOpts & { yes?: boolean }, action: string): void {
  if (opts.yes) {
    return;
  }
  if (!process.stdin.isTTY) {
    throw new AppError("CONFIRM_REQUIRED", `${action} requires confirmation`, "pass --yes", 1);
  }
  throw new AppError(
    "CONFIRM_REQUIRED",
    `${action} requires confirmation`,
    "pass --yes (interactive prompt not implemented in M5)",
    1,
  );
}
