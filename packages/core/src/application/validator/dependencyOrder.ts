import type { Plan } from "../../domain/planStateMachine.js";
import type { DependencyIssue } from "./types.js";

function extractRelativeImports(content: string): string[] {
  const out: string[] = [];
  const re =
    /(?:import\s+(?:[\s\S]*?)\s+from\s+|require\s*\(\s*|import\s*\(\s*)['"](\.[^'"]+)['"]/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(content)) !== null) {
    out.push(match[1]!);
  }
  return out;
}

function normalizeJoin(fromFile: string, spec: string): string {
  const dir = fromFile.includes("/") ? fromFile.slice(0, fromFile.lastIndexOf("/")) : "";
  const joined = dir ? `${dir}/${spec}` : spec;
  const parts = joined.replaceAll("\\", "/").split("/");
  const stack: string[] = [];
  for (const part of parts) {
    if (part === "" || part === ".") {
      continue;
    }
    if (part === "..") {
      stack.pop();
      continue;
    }
    stack.push(part);
  }
  return stack.join("/");
}

function stripKnownExt(p: string): string {
  return p.replace(/\.(?:[cm]?[jt]sx?|json)$/i, "");
}

function resolveAgainstInventory(specPath: string, inventory: Set<string>): string | undefined {
  const base = stripKnownExt(specPath);
  const candidates = [
    specPath,
    base,
    `${base}.ts`,
    `${base}.js`,
    `${base}.tsx`,
    `${base}.jsx`,
    `${base}.mjs`,
    `${base}.cjs`,
    `${base}/index.ts`,
    `${base}/index.js`,
  ];
  return candidates.find((c) => inventory.has(c));
}

/**
 * Detects when a file in an earlier commit imports a file only introduced later.
 */
export function findForwardDependencyIssues(
  plan: Plan,
  contents: Map<string, string>,
): DependencyIssue[] {
  const introducedAt = new Map<string, number>();
  for (const group of plan.commitGroups) {
    for (const file of group.files) {
      if (!introducedAt.has(file)) {
        introducedAt.set(file, group.index);
      }
    }
  }
  const inventory = new Set(introducedAt.keys());
  const issues: DependencyIssue[] = [];

  for (const group of plan.commitGroups) {
    for (const file of group.files) {
      const body = contents.get(file);
      if (body === undefined) {
        continue;
      }
      for (const spec of extractRelativeImports(body)) {
        const normalized = normalizeJoin(file, spec);
        const resolved = resolveAgainstInventory(normalized, inventory);
        if (!resolved) {
          continue;
        }
        const depCommit = introducedAt.get(resolved);
        if (depCommit === undefined) {
          continue;
        }
        if (depCommit > group.index) {
          issues.push({
            fromCommit: group.index,
            importerPath: file,
            dependsOnCommit: depCommit,
            dependencyPath: resolved,
            suggestion: `Move "${resolved}" to commit ${group.index} (or earlier), or move "${file}" to commit ${depCommit} or later`,
          });
        }
      }
    }
  }

  return issues;
}
