export type ExitCode = 0 | 1 | 2 | 3 | 4;

export class AppError extends Error {
  override readonly name = "AppError";
  constructor(
    readonly code: string,
    message: string,
    readonly fix: string,
    readonly exitCode: ExitCode,
  ) {
    super(message);
  }
}
