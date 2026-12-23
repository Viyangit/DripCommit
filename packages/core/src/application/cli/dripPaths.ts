import path from "node:path";

export function dripDir(repoRoot: string): string {
  return path.join(repoRoot, ".drip");
}

export function configPath(repoRoot: string): string {
  return path.join(dripDir(repoRoot), "config.json");
}

export function planPath(repoRoot: string): string {
  return path.join(dripDir(repoRoot), "plan.json");
}

export function lockPath(repoRoot: string): string {
  return path.join(dripDir(repoRoot), "lock.json");
}

export function workflowPath(repoRoot: string): string {
  return path.join(repoRoot, ".github", "workflows", "drip.yml");
}

export function validateCachePath(repoRoot: string): string {
  return path.join(dripDir(repoRoot), "validate-cache.json");
}
