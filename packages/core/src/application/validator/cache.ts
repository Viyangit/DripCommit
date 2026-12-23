import { createHash } from "node:crypto";
import type { PrefixCacheStore } from "./types.js";

export function createMemoryPrefixCache(): PrefixCacheStore {
  const map = new Map<string, { status: "pass" | "fail"; outputPreview: string }>();
  return {
    get(key) {
      return map.get(key);
    },
    set(key, value) {
      map.set(key, value);
    },
  };
}

export function prefixCacheKey(parts: {
  planId: string;
  upToIndex: number;
  command: string;
  /** Stable digest of cumulative file path+content. */
  contentDigest: string;
}): string {
  return createHash("sha256")
    .update(
      JSON.stringify({
        planId: parts.planId,
        upToIndex: parts.upToIndex,
        command: parts.command,
        contentDigest: parts.contentDigest,
      }),
    )
    .digest("hex");
}

export function digestFiles(files: Array<{ path: string; content: string }>): string {
  const hash = createHash("sha256");
  for (const file of [...files].sort((a, b) => a.path.localeCompare(b.path))) {
    hash.update(file.path);
    hash.update("\0");
    hash.update(file.content);
    hash.update("\0");
  }
  return hash.digest("hex");
}
