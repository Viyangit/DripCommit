import { describe, expect, it } from "vitest";
import { buildProgram } from "../program.js";

describe("CLI help snapshots", () => {
  it("root help", () => {
    const program = buildProgram();
    expect(program.helpInformation()).toMatchSnapshot();
  });

  it.each([
    "init",
    "plan",
    "approve",
    "schedule",
    "status",
    "validate",
    "pause",
    "resume",
    "run",
    "flush",
    "retry",
    "abort",
  ] as const)("help for %s", (name) => {
    const program = buildProgram();
    const command = program.commands.find((c) => c.name() === name);
    expect(command?.helpInformation()).toMatchSnapshot();
  });
});
