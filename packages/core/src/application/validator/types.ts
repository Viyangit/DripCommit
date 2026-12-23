export type ValidateStatus = "pass" | "fail" | "timeout" | "skipped" | "cached_pass" | "cached_fail";

export interface ValidateStepResult {
  index: number;
  message: string;
  command: string;
  status: ValidateStatus;
  /** First ≤50 lines of combined stdout/stderr. */
  outputPreview: string;
  durationMs: number;
  cacheHit: boolean;
}

export interface DependencyIssue {
  /** Commit that contains the importer. */
  fromCommit: number;
  importerPath: string;
  /** Commit that introduces the dependency (later than fromCommit). */
  dependsOnCommit: number;
  dependencyPath: string;
  suggestion: string;
}

export interface ValidateReport {
  planId: string;
  ok: boolean;
  steps: ValidateStepResult[];
  dependencyIssues: DependencyIssue[];
}

export interface CommandRunResult {
  exitCode: number;
  output: string;
  timedOut: boolean;
}

export interface CommandRunner {
  run(
    command: string,
    cwd: string,
    options: { timeoutMs: number },
  ): Promise<CommandRunResult>;
}

export interface WorktreeSession {
  cwd: string;
  writeFiles(files: Array<{ path: string; content: string }>): Promise<void>;
}

export interface WorktreeFactory {
  withTempWorktree<T>(fn: (session: WorktreeSession) => Promise<T>): Promise<T>;
}

export interface PrefixCacheStore {
  get(key: string): { status: "pass" | "fail"; outputPreview: string } | undefined;
  set(key: string, value: { status: "pass" | "fail"; outputPreview: string }): void;
}
