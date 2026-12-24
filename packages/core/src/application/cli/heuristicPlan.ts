import { readFile } from "node:fs/promises";
import path from "node:path";
import type { Plan } from "../../domain/planStateMachine.js";
import { createHeuristicPlanner } from "../planner/heuristicPlanner.js";
import { buildInventoryFromRepo } from "../planner/inventory.js";
import { detectRepoScripts } from "../planner/mapVerification.js";
import { plannerResultToPlan } from "../planner/toPlan.js";
import { AppError } from "./errors.js";

export async function buildHeuristicPlan(repoRoot: string, planId: string): Promise<Plan> {
  const inventory = await buildInventoryFromRepo(repoRoot);
  if (inventory.files.length === 0) {
    throw new AppError(
      "NOTHING_TO_PLAN",
      "No publishable files found (secrets, build output and generated files are skipped)",
      "add your project files to the repo folder, then run dripcommit plan again",
      2,
    );
  }
  const planner = createHeuristicPlanner();
  const result = await planner.plan({
    files: inventory.files,
    importEdges: inventory.importEdges,
    stackHints: inventory.stackHints,
  });

  let scripts = {};
  try {
    const pkg = JSON.parse(await readFile(path.join(repoRoot, "package.json"), "utf8")) as unknown;
    scripts = detectRepoScripts(pkg);
  } catch {
    // no package.json
  }

  return plannerResultToPlan(planId, result, scripts);
}
