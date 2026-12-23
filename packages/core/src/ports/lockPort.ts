export type LockToken = string;

export interface LockPort {
  acquire(repoId: string, ttlMs: number): Promise<LockToken>;
  release(repoId: string, token: LockToken): Promise<void>;
  /**
   * Extend TTL if `token` still owns the lock.
   * Returns false if ownership was lost (expired or stolen) — caller must not continue.
   */
  renew(repoId: string, token: LockToken, ttlMs: number): Promise<boolean>;
}
