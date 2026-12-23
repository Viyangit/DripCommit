/**
 * Git operations used by application services.
 * Implementations live in adapters; the domain never imports git/execa.
 */
export interface GitFile {
  /** Path relative to the worktree / repo root. */
  path: string;
  content: string;
}

export interface GitPort {
  createWorktree(worktreePath: string): Promise<void>;
  applyFiles(files: GitFile[]): Promise<void>;
  /**
   * Create a commit with the given message and trailers.
   * Timestamps are always the current time — there is no date parameter.
   * @returns The new commit SHA.
   */
  commit(message: string, trailers: Readonly<Record<string, string>>): Promise<string>;
  push(remote?: string, ref?: string): Promise<void>;
  /** True if any commit reachable from the remote default branch has this trailer. */
  remoteHasTrailer(name: string, value?: string): Promise<boolean>;
  /** True if any local commit has this trailer name/value. */
  localHasTrailer(name: string, value: string): Promise<boolean>;
  /** Reset the active worktree to a clean state (hard reset + clean). */
  resetWorktree(): Promise<void>;
  cleanup(): Promise<void>;
}
