export interface VerifyPort {
  run(command: string, cwd: string): Promise<void>;
}
