import path from "node:path";
import { PathEscapesRepoError } from "../domain/errors.js";

/**
 * Resolve `relativePath` under `repoRoot` or throw if it escapes the root.
 * Returns an absolute path inside the repo.
 */
export function assertWithinRepoRoot(repoRoot: string, relativePath: string): string {
  if (relativePath.length === 0) {
    throw new PathEscapesRepoError(relativePath);
  }
  if (path.isAbsolute(relativePath)) {
    throw new PathEscapesRepoError(relativePath);
  }
  if (relativePath.includes("\0")) {
    throw new PathEscapesRepoError(relativePath);
  }

  const root = path.resolve(repoRoot);
  const resolved = path.resolve(root, relativePath);
  const rel = path.relative(root, resolved);

  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new PathEscapesRepoError(relativePath);
  }

  return resolved;
}
