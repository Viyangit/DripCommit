import type { LockPort, LockToken } from "../ports/lockPort.js";

export interface LockHeartbeat {
  /** True if a renew already failed. */
  hasLost(): boolean;
  stop(): Promise<void>;
}

/**
 * Renew the lock every ttlMs/3 until stopped. On renew failure, mark lost
 * so the publisher can abort before push.
 */
export function startLockHeartbeat(options: {
  lock: LockPort;
  repoId: string;
  token: LockToken;
  ttlMs: number;
  sleep: (ms: number) => Promise<void>;
}): LockHeartbeat {
  let stopped = false;
  let lost = false;
  const intervalMs = Math.max(1, Math.floor(options.ttlMs / 3));
  let wakeStop: (() => void) | undefined;
  const stoppedGate = new Promise<void>((resolve) => {
    wakeStop = resolve;
  });

  const loop = (async () => {
    while (!stopped) {
      await Promise.race([options.sleep(intervalMs), stoppedGate]);
      if (stopped) {
        break;
      }
      let ok = false;
      try {
        ok = await options.lock.renew(options.repoId, options.token, options.ttlMs);
      } catch {
        ok = false;
      }
      if (!ok) {
        lost = true;
        break;
      }
    }
  })();

  return {
    hasLost() {
      return lost;
    },
    async stop() {
      stopped = true;
      wakeStop?.();
      await loop;
    },
  };
}
