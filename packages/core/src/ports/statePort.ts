import type { Plan } from "../domain/planStateMachine.js";

export interface StatePort {
  loadPlan(): Promise<Plan>;
  savePlan(plan: Plan): Promise<void>;
}
