import { createHash } from "node:crypto";
import { readFile, readdir, stat } from "node:fs/promises";
import path from "node:path";
import type { ImportEdge, InventoryEntry } from "../../ports/plannerPort.js";
import { TINY_REPO_THRESHOLD_FILES } from "./prompt.js";
import { contentMatchesSecret, isSecretPath } from "./secrets.js";

const IGNORE_DIR_NAMES = new Set([
  ".git",
  ".drip",
  "node_modules",
  "dist",
  "build",
  "coverage",
  ".next",
  "out",
]);

const GENERATED_PATTERNS = [/\.min\.(js|css)$/i, /\.map$/i, /^pnpm-lock\.yaml$/];

/** Keep lockfiles — they travel with manifests; still included in inventory. */
const LOCKFILE_NAMES = new Set([
  "package-lock.json",
  "yarn.lock",
  "pnpm-lock.yaml",
  "bun.lockb",
  "Cargo.lock",
  "poetry.lock",
  "composer.lock",
]);

const PREVIEW_MAX_CHARS = 400;
const LARGE_FILE_BYTES = 8_192;
const MAX_INVENTORY_ENTRIES = 2_000;

export function defaultTargetCommitCount(fileCount: number): number {
  if (fileCount < TINY_REPO_THRESHOLD_FILES) {
    return Math.max(1, Math.min(5, fileCount || 1));
  }
  return Math.min(30, Math.max(5, Math.round(fileCount / 4)));
}

async function walk(root: string, rel = ""): Promise<string[]> {
  const dir = path.join(root, rel);
  const entries = await readdir(dir, { withFileTypes: true });
  const out: string[] = [];
  for (const entry of entries) {
    if (IGNORE_DIR_NAMES.has(entry.name)) {
      continue;
    }
    const child = rel ? `${rel}/${entry.name}` : entry.name;
    const normalized = child.replaceAll("\\", "/");
    if (entry.isDirectory()) {
      out.push(...(await walk(root, normalized)));
    } else {
      out.push(normalized);
    }
  }
  return out;
}

function isGenerated(filePath: string): boolean {
  const base = path.posix.basename(filePath);
  if (LOCKFILE_NAMES.has(base)) {
    return false;
  }
  return GENERATED_PATTERNS.some((re) => re.test(base) || re.test(filePath));
}

function signatureFor(content: Buffer, filePath: string): string {
  const hash = createHash("sha256").update(content).digest("hex").slice(0, 16);
  return `${path.posix.extname(filePath) || "bin"}:${content.byteLength}:${hash}`;
}

function extractImportEdges(filePath: string, content: string): ImportEdge[] {
  if (!/\.(m?[jt]sx?|cjs|mjs)$/i.test(filePath)) {
    return [];
  }
  const edges: ImportEdge[] = [];
  const re =
    /(?:import\s+(?:[\s\S]*?)\s+from\s+|require\s*\(\s*|import\s*\(\s*)['"](\.[^'"]+)['"]/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(content)) !== null) {
    const spec = match[1]!;
    const resolved = path.posix.normalize(
      path.posix.join(path.posix.dirname(filePath), spec).replace(/\.tsx?$/, ""),
    );
    edges.push({ from: filePath, to: resolved });
  }
  return edges;
}

export interface BuiltInventory {
  files: InventoryEntry[];
  importEdges: ImportEdge[];
  stackHints: string[];
  targetCommitCount: number;
}

export async function buildInventoryFromRepo(repoRoot: string): Promise<BuiltInventory> {
  const root = path.resolve(repoRoot);
  const allPaths = (await walk(root)).sort();
  const files: InventoryEntry[] = [];
  const importEdges: ImportEdge[] = [];
  let hasPackageJson = false;

  for (const rel of allPaths) {
    if (files.length >= MAX_INVENTORY_ENTRIES) {
      break;
    }
    if (isSecretPath(rel) || isGenerated(rel)) {
      continue;
    }

    const abs = path.join(root, rel);
    const info = await stat(abs);
    const bytes = info.size;
    const base = path.posix.basename(rel);
    const buf = await readFile(abs);

    if (base === "package.json") {
      hasPackageJson = true;
    }

    if (LOCKFILE_NAMES.has(base)) {
      files.push({
        path: rel,
        kind: "lock",
        bytes,
        signature: signatureFor(buf, rel),
      });
      continue;
    }

    const text = buf.toString("utf8");
    if (contentMatchesSecret(text)) {
      continue;
    }

    if (bytes > LARGE_FILE_BYTES) {
      files.push({
        path: rel,
        kind: "large",
        bytes,
        signature: signatureFor(buf, rel),
      });
      continue;
    }

    // crude binary check
    if (buf.includes(0)) {
      files.push({
        path: rel,
        kind: "binary",
        bytes,
        signature: signatureFor(buf, rel),
      });
      continue;
    }

    importEdges.push(...extractImportEdges(rel, text));
    files.push({
      path: rel,
      kind: "text",
      bytes,
      preview: text.slice(0, PREVIEW_MAX_CHARS),
    });
  }

  const stackHints: string[] = [];
  if (hasPackageJson) {
    stackHints.push("node");
  }

  return {
    files,
    importEdges,
    stackHints,
    targetCommitCount: defaultTargetCommitCount(files.length),
  };
}
