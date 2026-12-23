import { createPlan, type Plan } from "../../domain/planStateMachine.js";
import type { PlannerResult } from "../../ports/plannerPort.js";
import { mapVerification, type RepoScripts } from "./mapVerification.js";

export function plannerResultToPlan(
  planId: string,
  result: PlannerResult,
  scripts: RepoScripts = {},
): Plan {
  const plan = createPlan({
    id: planId,
    commitGroups: result.commitGroups.map((g) => ({
      index: g.index,
      message: g.message,
      files: g.files,
      verificationCommand: mapVerification(g.verification, scripts),
    })),
  });
  plan.source = result.source;
  return plan;
}
