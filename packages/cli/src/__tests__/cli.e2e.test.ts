import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { PlanJsonSchema } from "@dripcommit/core";
import { execa } from "execa";
import { afterEach, describe, expect, it } from "vitest";
import { buildProgram } from "../program.js";

async function git(cwd: string, args: string[]): Promise<void> {
  await execa("git", args, { cwd, shell: false });
}

async function runCli(
  repo: string,
  args: string[],
  json = true,
): Promise<{ code: number; stdout: string; stderr: string }> {
  const program = buildProgram();
  program.exitOverride();
  let stdout = "";
  let stderr = "";
  const realStdout = process.stdout.write.bind(process.stdout);
  const realStderr = process.stderr.write.bind(process.stderr);
  process.stdout.write = ((chunk: string | Uint8Array) => {
    stdout += String(chunk);
    return true;
  }) as typeof process.stdout.write;
  process.stderr.write = ((chunk: string | Uint8Array) => {
    stderr += String(chunk);
    return true;
  }) as typeof process.stderr.write;

  let code = 0;
  try {
    await program.parseAsync(["node", "dripcommit", ...(json ? ["--json"] : []), ...args, repo]);
    code = typeof process.exitCode === "number" ? process.exitCode : 0;
  } catch (error) {
    if (typeof process.exitCode === "number") {
      code = process.exitCode;
    } else if (error && typeof error === "object" && "exitCode" in error) {
      code = Number((error as { exitCode: number }).exitCode);
    } else {
      code = 1;
    }
  } finally {
    process.stdout.write = realStdout;
    process.stderr.write = realStderr;
    process.exitCode = undefined;
  }
  return { code, stdout, stderr };
}

const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

describe("CLI e2e", () => {
  it("init → plan → approve → schedule on a fixture repo", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "drip-cli-"));
    dirs.push(root);
    await git(root, ["init", "-b", "main"]);
    await git(root, ["config", "user.email", "t@example.com"]);
    await git(root, ["config", "user.name", "t"]);
    await writeFile(path.join(root, "README.md"), "# hi\n");
    await writeFile(path.join(root, "src.txt"), "x\n");
    await git(root, ["add", "."]);
    await git(root, ["commit", "-m", "init"]);

    const init = await runCli(root, ["init"]);
    expect(init.code).toBe(0);
    expect(JSON.parse(init.stdout)).toMatchObject({ ok: true });

    const plan = await runCli(root, ["plan"]);
    expect(plan.code).toBe(0);
    const planJson = JSON.parse(plan.stdout);
    expect(planJson.ok).toBe(true);
    expect(planJson.commits.length).toBeGreaterThan(0);

    const approve = await runCli(root, ["approve"]);
    expect(approve.code).toBe(0);

    const schedule = await runCli(root, ["schedule", "--cron", "0 9 * * 1-5", "--timezone", "UTC"]);
    expect(schedule.code).toBe(0);
    expect(JSON.parse(schedule.stdout)).toMatchObject({
      ok: true,
      status: "scheduled",
      schedule: { cron: "0 9 * * 1-5", timezone: "UTC" },
    });

    const status = await runCli(root, ["status"]);
    const statusJson = JSON.parse(status.stdout);
    expect(statusJson.ok).toBe(true);
    // validate shape loosely compatible with plan fields
    expect(statusJson.planId).toBeTruthy();
    expect(statusJson.status).toBe("scheduled");
  });

  it("status without plan exits 2 with init fix", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "drip-cli-missing-"));
    dirs.push(root);
    await git(root, ["init", "-b", "main"]);
    const result = await runCli(root, ["status"]);
    expect(result.code).toBe(2);
    expect(JSON.parse(result.stdout)).toMatchObject({
      ok: false,
      code: "PLAN_MISSING",
      fix: "run dripcommit init",
    });
  });

  it("run --dry-run says it would publish and reports plan status", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "drip-cli-dry-"));
    dirs.push(root);
    await git(root, ["init", "-b", "main"]);
    await git(root, ["config", "user.email", "t@example.com"]);
    await git(root, ["config", "user.name", "t"]);
    await writeFile(path.join(root, "a.txt"), "a\n");
    await git(root, ["add", "."]);
    await git(root, ["commit", "-m", "i"]);
    await runCli(root, ["init"]);
    await runCli(root, ["plan"]);
    await runCli(root, ["approve"]);
    await runCli(root, ["schedule", "--cron", "0 9 * * *", "--timezone", "UTC"]);

    const text = await runCli(root, ["run", "--dry-run"], false);
    expect(text.code).toBe(0);
    expect(text.stdout).toContain("Would publish commit 0");
    expect(text.stdout).not.toContain("Published");

    const json = await runCli(root, ["run", "--dry-run"]);
    expect(JSON.parse(json.stdout)).toMatchObject({
      ok: true,
      action: "published",
      dryRun: true,
      status: "scheduled",
    });
  });

  it("non-TTY flush without --yes exits 1", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "drip-cli-flush-"));
    dirs.push(root);
    await git(root, ["init", "-b", "main"]);
    await git(root, ["config", "user.email", "t@example.com"]);
    await git(root, ["config", "user.name", "t"]);
    await writeFile(path.join(root, "a.txt"), "a\n");
    await git(root, ["add", "."]);
    await git(root, ["commit", "-m", "i"]);
    await runCli(root, ["init"]);
    await runCli(root, ["plan"]);
    await runCli(root, ["approve"]);
    await runCli(root, ["schedule", "--cron", "0 9 * * *", "--timezone", "UTC"]);

    const result = await runCli(root, ["flush"]);
    expect(result.code).toBe(1);
    expect(JSON.parse(result.stdout)).toMatchObject({
      ok: false,
      fix: "pass --yes",
    });
  });
});

describe("CLI JSON schemas", () => {
  it("Zod-validates plan.json after plan command", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "drip-cli-zod-"));
    dirs.push(root);
    await git(root, ["init", "-b", "main"]);
    await writeFile(path.join(root, "f.txt"), "f\n");
    await git(root, ["config", "user.email", "t@example.com"]);
    await git(root, ["config", "user.name", "t"]);
    await git(root, ["add", "."]);
    await git(root, ["commit", "-m", "i"]);
    await runCli(root, ["init"]);
    await runCli(root, ["plan"]);
    const { readFile } = await import("node:fs/promises");
    const raw = JSON.parse(await readFile(path.join(root, ".drip", "plan.json"), "utf8"));
    expect(() => PlanJsonSchema.parse(raw)).not.toThrow();
  });
});
