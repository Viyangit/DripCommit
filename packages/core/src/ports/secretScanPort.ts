export interface SecretScanPort {
  scan(worktreePath: string): Promise<void>;
}
