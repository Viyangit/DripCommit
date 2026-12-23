import { createHash } from "node:crypto";
import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Plan } from "../../domain/planStateMachine.js";
import { parsePlanJson, type PlanJson } from "../../schemas/plan.js";
import { AppError } from "./errors.js";
import { configPath, dripDir, planPath, workflowPath } from "./dripPaths.js";

export interface DripConfig {
  repoRoot: string;
  planFingerprint?: string;
}

export function fingerprintPlan(plan: Plan | PlanJson): string {
  return createHash("sha256").update(JSON.stringify(plan)).digest("hex");
}

async function exists(file: string): Promise<boolean> {
  try {
    await access(file);
    return true;
  } catch {
    return false;
  }
}

export async function readConfig(repoRoot: string): Promise<DripConfig | undefined> {
  const file = configPath(repoRoot);
  if (!(await exists(file))) {
    return undefined;
  }
  return JSON.parse(await readFile(file, "utf8")) as DripConfig;
}

export async function writeConfig(repoRoot: string, config: DripConfig): Promise<void> {
  await mkdir(dripDir(repoRoot), { recursive: true });
  await writeFile(configPath(repoRoot), `${JSON.stringify(config, null, 2)}\n`, "utf8");
}

export async function readPlan(repoRoot: string): Promise<Plan> {
  const file = planPath(repoRoot);
  if (!(await exists(file))) {
    throw new AppError("PLAN_MISSING", "No plan found", "run dripcommit init", 2);
  }
  try {
    const raw = JSON.parse(await readFile(file, "utf8")) as unknown;
    return parsePlanJson(raw) as Plan;
  } catch (error) {
    if (error instanceof AppError) {
      throw error;
    }
    throw new AppError("PLAN_INVALID", "Plan file is invalid", "run dripcommit plan --force", 2);
  }
}

export async function writePlan(repoRoot: string, plan: Plan): Promise<void> {
  await mkdir(dripDir(repoRoot), { recursive: true });
  await writeFile(planPath(repoRoot), `${JSON.stringify(plan, null, 2)}\n`, "utf8");
}

export async function planFileExists(repoRoot: string): Promise<boolean> {
  return exists(planPath(repoRoot));
}

export async function workflowFileExists(repoRoot: string): Promise<boolean> {
  return exists(workflowPath(repoRoot));
}

export async function writeWorkflowFile(repoRoot: string, contents: string): Promise<string> {
  const target = workflowPath(repoRoot);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, contents, "utf8");
  return target;
}
