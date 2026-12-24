import type {
  ImportEdge,
  InventoryEntry,
  PlannedCommitGroup,
  PlannerInput,
  PlannerPort,
  PlannerResult,
  VerificationKey,
} from "../../ports/plannerPort.js";
import { TINY_REPO_THRESHOLD_FILES } from "./inventory.js";
import { sanitizeCommitMessage } from "./sanitize.js";

function topFolder(filePath: string): string {
  const i = filePath.indexOf("/");
  return i >= 0 ? filePath.slice(0, i) : "";
}

function scorePath(filePath: string, edges: ImportEdge[]): number {
  const base = filePath.split("/").pop() ?? filePath;
  let score = 100;
  if (/^package\.json$|^pyproject\.toml$|^Cargo\.toml$|^go\.mod$/i.test(base)) {
    score = 0;
  } else if (/lock/i.test(base)) {
    score = 1;
  } else if (/tsconfig|eslint|prettier|babel|webpack|vite\.config/i.test(base)) {
    score = 10;
  } else if (/^src\//.test(filePath) && !/test|spec/.test(filePath)) {
    const importedBy = edges.filter((e) => e.to.includes(filePath.replace(/\.[^.]+$/, ""))).length;
    score = 40 - Math.min(20, importedBy);
  } else if (/test|spec|__tests__/.test(filePath)) {
    score = 80;
  } else if (/^README|\.md$/i.test(base) || /^docs\//.test(filePath)) {
    score = 90;
  }
  return score;
}

function verificationFor(files: string[]): VerificationKey {
  if (files.some((f) => /package\.json$/i.test(f))) {
    return "install";
  }
  if (files.some((f) => /test|spec/.test(f))) {
    return "test";
  }
  if (files.some((f) => /^src\//.test(f) || /\.(ts|js|go|rs)$/.test(f))) {
    return "build";
  }
  return "none";
}

function messageFor(files: string[], index: number): string {
  const folder = topFolder(files[0] ?? "") || "root";
  if (files.some((f) => /package\.json$/i.test(f))) {
    return sanitizeCommitMessage("chore: scaffold project tooling");
  }
  if (files.every((f) => /\.md$/i.test(f) || /^docs\//.test(f))) {
    return sanitizeCommitMessage("docs: add project documentation");
  }
  if (files.some((f) => /test|spec/.test(f))) {
    return sanitizeCommitMessage("test: add automated tests");
  }
  return sanitizeCommitMessage(`feat: add ${folder || "module"} files (${index + 1})`);
}

function chunkByBalance(sorted: string[], target: number): string[][] {
  const n = Math.max(1, Math.min(target, sorted.length));
  const size = Math.ceil(sorted.length / n);
  const groups: string[][] = [];
  for (let i = 0; i < sorted.length; i += size) {
    groups.push(sorted.slice(i, i + size));
  }
  return groups.filter((g) => g.length > 0);
}

function keepLockWithManifest(groups: string[][]): string[][] {
  const lockNames = ["package-lock.json", "yarn.lock", "pnpm-lock.yaml", "bun.lockb"];
  const flat = groups.map((g) => [...g]);
  for (const group of flat) {
    for (const lock of lockNames) {
      const lockPath = group.find((f) => f === lock || f.endsWith(`/${lock}`));
      if (!lockPath) {
        continue;
      }
      const dir = lockPath.includes("/") ? lockPath.slice(0, lockPath.lastIndexOf("/") + 1) : "";
      const manifest = `${dir}package.json`;
      const manifestGroup = flat.find((g) => g.includes(manifest));
      if (manifestGroup && manifestGroup !== group) {
        group.splice(group.indexOf(lockPath), 1);
        manifestGroup.push(lockPath);
      }
    }
  }
  return flat.filter((g) => g.length > 0);
}

export function createHeuristicPlanner(): PlannerPort {
  return {
    async plan(input: PlannerInput): Promise<PlannerResult> {
      const paths = input.files.map((f) => f.path);
      if (paths.length === 0) {
        return {
          source: "heuristic",
          commitGroups: [
            {
              index: 0,
              message: sanitizeCommitMessage("chore: initial project files"),
              files: ["README.md"],
              verification: "none",
            },
          ],
        };
      }

      const sorted = [...paths].sort(
        (a, b) =>
          scorePath(a, input.importEdges) - scorePath(b, input.importEdges) || a.localeCompare(b),
      );

      let target = input.targetCommitCount;
      if (paths.length < TINY_REPO_THRESHOLD_FILES) {
        target = Math.max(1, Math.min(5, paths.length));
      } else {
        target = Math.min(30, Math.max(5, target));
      }

      // Prefer folder/type cohesion: stable sort already by score; chunk for balance
      let buckets = chunkByBalance(sorted, target);
      buckets = keepLockWithManifest(buckets);

      // Secondary: merge ultra-small trailing leftovers into previous when tiny
      if (buckets.length > 1) {
        const last = buckets[buckets.length - 1]!;
        const prev = buckets[buckets.length - 2]!;
        if (
          last.length === 1 &&
          prev.length + last.length <= Math.ceil(paths.length / target) + 1
        ) {
          prev.push(...last);
          buckets.pop();
        }
      }

      const commitGroups: PlannedCommitGroup[] = buckets.map((files, index) => ({
        index,
        message: messageFor(files, index),
        files,
        verification: verificationFor(files),
      }));

      return { source: "heuristic", commitGroups };
    },
  };
}

/** @deprecated thin wrapper used by older CLI path — prefer createHeuristicPlanner */
export function inventoryPaths(files: InventoryEntry[]): string[] {
  return files.map((f) => f.path);
}
