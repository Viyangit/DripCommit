import path from "node:path";
import { describe, expect, it } from "vitest";
import { PathEscapesRepoError } from "../domain/errors.js";
import { assertWithinRepoRoot } from "./pathPolicy.js";

const root = path.resolve("/tmp/drip-repo");

describe("assertWithinRepoRoot", () => {
  it("resolves a safe relative path", () => {
    const resolved = assertWithinRepoRoot(root, "src/index.ts");
    expect(resolved).toBe(path.resolve(root, "src/index.ts"));
  });

  it("rejects parent traversal", () => {
    expect(() => assertWithinRepoRoot(root, "../secret")).toThrow(PathEscapesRepoError);
  });

  it("rejects nested traversal", () => {
    expect(() => assertWithinRepoRoot(root, "src/../../etc/passwd")).toThrow(PathEscapesRepoError);
  });

  it("rejects absolute paths", () => {
    expect(() => assertWithinRepoRoot(root, path.resolve("/etc/passwd"))).toThrow(
      PathEscapesRepoError,
    );
  });
});
