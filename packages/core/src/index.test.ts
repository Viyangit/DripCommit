import { describe, expect, it } from "vitest";
import { packageName } from "./index.js";

describe("@dripcommit/core", () => {
  it("exports a placeholder package name", () => {
    expect(packageName).toBe("@dripcommit/core");
  });
});
