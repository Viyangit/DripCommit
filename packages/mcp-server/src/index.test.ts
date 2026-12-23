import { describe, expect, it } from "vitest";
import { packageName, TOOL_NAMES } from "./index.js";

describe("@dripcommit/mcp-server", () => {
  it("exports package name and the nine tools", () => {
    expect(packageName).toBe("@dripcommit/mcp-server");
    expect(TOOL_NAMES).toHaveLength(9);
  });
});
