import type {
  PlannedCommitGroup,
  PlannerInput,
  PlannerPort,
  PlannerResult,
  VerificationKey,
} from "../../ports/plannerPort.js";
import { sanitizeCommitMessage } from "./sanitize.js";

export const MAX_GROUP_FILES = 15;
export const MAX_COMMITS = 30;

type Category = "scaffold" | "source" | "other" | "tests" | "docs";

const CATEGORY_ORDER: readonly Category[] = ["scaffold", "source", "other", "tests", "docs"];

const SCAFFOLD_DIRS = new Set([
  ".github",
  ".vscode",
  ".cursor",
  ".devcontainer",
  ".husky",
  ".circleci",
]);
const PRIMARY_SOURCE_DIRS = ["src", "lib", "app"];
const SOURCE_DIRS = new Set([
  ...PRIMARY_SOURCE_DIRS,
  "server",
  "client",
  "api",
  "cmd",
  "internal",
  "pkg",
  "packages",
  "apps",
  "components",
  "pages",
  "routes",
  "bin",
]);
const TEST_DIRS = new Set(["test", "tests", "__tests__", "spec", "specs", "e2e"]);
const DOC_DIRS = new Set(["docs", "doc"]);

const SCAFFOLD_FILE =
  /^(package\.json|package-lock\.json|yarn\.lock|pnpm-lock\.yaml|pnpm-workspace\.yaml|bun\.lockb|tsconfig(\..+)?\.json|jsconfig\.json|\.gitignore|\.gitattributes|\.editorconfig|\.npmrc|\.nvmrc|\.node-version|\.prettierrc(\..+)?|\.prettierignore|\.eslintrc(\..+)?|\.eslintignore|\.babelrc|(eslint|prettier|vite|vitest|jest|babel|webpack|rollup|tsup|postcss|tailwind|next|nuxt|svelte)\.config\.[cm]?[jt]s|dockerfile|\.dockerignore|(docker-)?compose(\..+)?\.ya?ml|makefile|pyproject\.toml|setup\.py|setup\.cfg|requirements(-.+)?\.txt|pipfile(\.lock)?|poetry\.lock|cargo\.(toml|lock)|go\.(mod|sum)|gemfile(\.lock)?|composer\.(json|lock)|\.env\.example)$/i;
const DOC_FILE = /^(readme|changelog|contributing|license|licence|code_of_conduct|security|authors)(\..+)?$/i;
const DOC_EXT = /\.(md|mdx|rst|adoc)$/i;
const TEST_FILE = /[._](test|spec)\.[^.]+$|^test_.+\.py$/i;
const CODE_EXT =
  /\.(m?[jt]sx?|cjs|py|go|rs|rb|java|kt|cs|php|swift|c|cc|cpp|h|hpp|vue|svelte)$/i;

interface Group {
  category: Category;
  files: string[];
}

function classify(filePath: string): Category {
  const segments = filePath.split("/");
  const base = segments[segments.length - 1] ?? filePath;
  const dirs = segments.slice(0, -1);
  const top = dirs[0] ?? "";

  if ((top === "" && SCAFFOLD_FILE.test(base)) || SCAFFOLD_DIRS.has(top)) {
    return "scaffold";
  }
  if (dirs.some((d) => TEST_DIRS.has(d)) || TEST_FILE.test(base)) {
    return "tests";
  }
  if (DOC_DIRS.has(top) || (top === "" && DOC_FILE.test(base)) || DOC_EXT.test(base)) {
    return "docs";
  }
  if (SOURCE_DIRS.has(top) || (top === "" && CODE_EXT.test(base))) {
    return "source";
  }
  return "other";
}

function topFolder(filePath: string): string {
  const i = filePath.indexOf("/");
  return i >= 0 ? filePath.slice(0, i) : "";
}

function sourceFolderOrder(a: string, b: string): number {
  const rank = (k: string) => {
    const i = PRIMARY_SOURCE_DIRS.indexOf(k);
    return i >= 0 ? i : PRIMARY_SOURCE_DIRS.length;
  };
  return rank(a) - rank(b) || a.localeCompare(b);
}

/** Source and other folders get one group per top-level folder; root code files join the first source folder. */
function groupByFolder(category: Category, files: string[]): string[][] {
  const byFolder = new Map<string, string[]>();
  for (const file of files) {
    const key = topFolder(file);
    byFolder.set(key, [...(byFolder.get(key) ?? []), file]);
  }
  const rootFiles = byFolder.get("") ?? [];
  byFolder.delete("");
  const folders = [...byFolder.keys()].sort(
    category === "source" ? sourceFolderOrder : (a, b) => a.localeCompare(b),
  );
  const groups = folders.map((k) => byFolder.get(k)!);
  if (rootFiles.length === 0) {
    return groups;
  }
  if (category === "source" && groups.length > 0) {
    groups[0] = [...rootFiles, ...groups[0]!];
    return groups;
  }
  return [rootFiles, ...groups];
}

/** Packs neighbouring small chunks up to MAX_GROUP_FILES; chunks from an already-split subfolder stay alone. */
function pack(chunks: Array<{ files: string[]; packable: boolean }>): string[][] {
  const out: string[][] = [];
  let current: string[] = [];
  const flush = () => {
    if (current.length > 0) {
      out.push(current);
      current = [];
    }
  };
  for (const chunk of chunks) {
    if (!chunk.packable) {
      flush();
      out.push(chunk.files);
      continue;
    }
    if (current.length + chunk.files.length > MAX_GROUP_FILES) {
      flush();
    }
    current.push(...chunk.files);
  }
  flush();
  return out;
}

/** Splits a group over MAX_GROUP_FILES by subfolder, then packs small sibling subfolders back up to the limit. */
function splitLarge(files: string[], depth = 0): string[][] {
  if (files.length <= MAX_GROUP_FILES) {
    return [files];
  }
  const direct: string[] = [];
  const bySub = new Map<string, string[]>();
  for (const file of files) {
    const segments = file.split("/");
    if (segments.length <= depth + 1) {
      direct.push(file);
    } else {
      const key = segments[depth]!;
      bySub.set(key, [...(bySub.get(key) ?? []), file]);
    }
  }
  if (bySub.size === 0) {
    return [files];
  }
  if (direct.length === 0 && bySub.size === 1) {
    return splitLarge(files, depth + 1);
  }
  const chunks = [
    ...(direct.length > 0 ? [{ files: direct, packable: true }] : []),
    ...[...bySub.keys()].sort().flatMap((k) => {
      const parts = splitLarge(bySub.get(k)!, depth + 1);
      return parts.map((part) => ({ files: part, packable: parts.length === 1 }));
    }),
  ];
  return pack(chunks);
}

/** Merges the smallest neighbouring pair within one category until the plan fits MAX_COMMITS. */
function capGroups(groups: Group[]): Group[] {
  const out = groups.map((g) => ({ ...g, files: [...g.files] }));
  while (out.length > MAX_COMMITS) {
    let best = -1;
    for (let i = 0; i + 1 < out.length; i++) {
      if (out[i]!.category !== out[i + 1]!.category) {
        continue;
      }
      const size = out[i]!.files.length + out[i + 1]!.files.length;
      if (best < 0 || size < out[best]!.files.length + out[best + 1]!.files.length) {
        best = i;
      }
    }
    const at = best < 0 ? 0 : best;
    out[at]!.files.push(...out[at + 1]!.files);
    out.splice(at + 1, 1);
  }
  return out;
}

function commonDir(files: string[]): string {
  const dirLists = files.map((f) => f.split("/").slice(0, -1));
  const first = dirLists[0] ?? [];
  let n = first.length;
  for (const dirs of dirLists) {
    let i = 0;
    while (i < n && dirs[i] === first[i]) {
      i++;
    }
    n = i;
  }
  return first.slice(0, n).join("/");
}

function folderLabel(files: string[]): string {
  const common = commonDir(files);
  if (common !== "") {
    return common;
  }
  const tops = [...new Set(files.map(topFolder).filter((t) => t !== ""))];
  if (tops.length === 0) {
    return "root files";
  }
  if (tops.length === 1) {
    return `${tops[0]} and root files`;
  }
  if (tops.length === 2) {
    return `${tops[0]} and ${tops[1]}`;
  }
  return `${tops[0]} and ${tops.length - 1} more folders`;
}

function messageFor(group: Group): string {
  switch (group.category) {
    case "scaffold":
      return "chore: add project tooling";
    case "source":
      return `feat: add ${folderLabel(group.files)}`;
    case "other":
      return group.files.some((f) => CODE_EXT.test(f))
        ? `feat: add ${folderLabel(group.files)}`
        : `chore: add ${folderLabel(group.files)}`;
    case "tests": {
      const common = commonDir(group.files);
      const last = common.split("/").pop() ?? "";
      return common === "" || TEST_DIRS.has(last)
        ? "test: add tests"
        : `test: add tests for ${common}`;
    }
    case "docs": {
      const hasReadme = group.files.some((f) => /^readme(\..+)?$/i.test(f));
      const hasOther = group.files.some((f) => !/^readme(\..+)?$/i.test(f));
      if (hasReadme && hasOther) {
        return "docs: add README and docs";
      }
      return hasReadme ? "docs: add README" : "docs: add documentation";
    }
    default: {
      const _exhaustive: never = group.category;
      return _exhaustive;
    }
  }
}

function verificationFor(group: Group): VerificationKey {
  switch (group.category) {
    case "scaffold":
      return group.files.includes("package.json") ? "install" : "none";
    case "source":
    case "other":
      return group.files.some((f) => CODE_EXT.test(f)) ? "build" : "none";
    case "tests":
      return "test";
    case "docs":
      return "none";
    default: {
      const _exhaustive: never = group.category;
      return _exhaustive;
    }
  }
}

function withPartSuffixes(messages: string[]): string[] {
  const seen = new Map<string, number>();
  return messages.map((raw) => {
    const base = sanitizeCommitMessage(raw);
    const count = (seen.get(base) ?? 0) + 1;
    seen.set(base, count);
    if (count === 1) {
      return base;
    }
    const suffix = ` (part ${count})`;
    return `${base.slice(0, 72 - suffix.length)}${suffix}`;
  });
}

export function planGroups(paths: string[]): PlannedCommitGroup[] {
  if (paths.length === 0) {
    throw new Error("Nothing to plan: no publishable files");
  }
  const byCategory = new Map<Category, string[]>();
  for (const file of [...new Set(paths)].sort()) {
    const category = classify(file);
    byCategory.set(category, [...(byCategory.get(category) ?? []), file]);
  }

  const groups: Group[] = [];
  for (const category of CATEGORY_ORDER) {
    const files = byCategory.get(category);
    if (!files) {
      continue;
    }
    const folderGroups =
      category === "source" || category === "other" ? groupByFolder(category, files) : [files];
    for (const folderGroup of folderGroups) {
      for (const chunk of splitLarge(folderGroup)) {
        groups.push({ category, files: chunk });
      }
    }
  }

  const capped = capGroups(groups);
  const messages = withPartSuffixes(capped.map(messageFor));
  return capped.map((group, index) => ({
    index,
    message: messages[index]!,
    files: group.files,
    verification: verificationFor(group),
  }));
}

export function createHeuristicPlanner(): PlannerPort {
  return {
    async plan(input: PlannerInput): Promise<PlannerResult> {
      return { source: "heuristic", commitGroups: planGroups(input.files.map((f) => f.path)) };
    },
  };
}
