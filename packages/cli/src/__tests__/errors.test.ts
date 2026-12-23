import { AppError } from "@dripcommit/core";
import { describe, expect, it } from "vitest";
import { printError } from "../output.js";

describe("CLI error formatting", () => {
  it("prints one-line cause and fix without stack by default", () => {
    let stderr = "";
    const real = process.stderr.write.bind(process.stderr);
    process.stderr.write = ((c: string | Uint8Array) => {
      stderr += String(c);
      return true;
    }) as typeof process.stderr.write;
    try {
      const err = new AppError("X", "boom happened", "try this", 2);
      err.stack = "Error: boom happened\n    at secret.ts:1";
      printError({ json: false, debug: false }, err);
      expect(stderr).toContain("error: boom happened");
      expect(stderr).toContain("fix: try this");
      expect(stderr).not.toContain("secret.ts");
    } finally {
      process.stderr.write = real;
    }
  });

  it("prints stack on stderr with --debug", () => {
    let stderr = "";
    const real = process.stderr.write.bind(process.stderr);
    process.stderr.write = ((c: string | Uint8Array) => {
      stderr += String(c);
      return true;
    }) as typeof process.stderr.write;
    try {
      const err = new AppError("X", "boom happened", "try this", 2);
      err.stack = "Error: boom happened\n    at secret.ts:1";
      printError({ json: false, debug: true }, err);
      expect(stderr).toContain("secret.ts");
    } finally {
      process.stderr.write = real;
    }
  });

  it("emits JSON errors without secrets on stdout", () => {
    let stdout = "";
    const real = process.stdout.write.bind(process.stdout);
    process.stdout.write = ((c: string | Uint8Array) => {
      stdout += String(c);
      return true;
    }) as typeof process.stdout.write;
    try {
      printError(
        { json: true },
        new AppError("SECRET_SCAN", "secret detected", "remove secrets", 3),
      );
      const payload = JSON.parse(stdout);
      expect(payload).toEqual({
        ok: false,
        code: "SECRET_SCAN",
        message: "secret detected",
        fix: "remove secrets",
      });
      expect(stdout).not.toContain("super-secret-token-value");
    } finally {
      process.stdout.write = real;
    }
  });
});
