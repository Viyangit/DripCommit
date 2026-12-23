import type { InventoryEntry, PlannedCommitGroup } from "../../ports/plannerPort.js";
import { VerificationKeySchema } from "./schema.js";

export function semanticValidatePlan(
  groups: PlannedCommitGroup[],
  inventory: InventoryEntry[],
): string[] {
  const errors: string[] = [];
  const inventoryPaths = new Set(inventory.map((f) => f.path));
  const seen = new Set<string>();

  if (groups.length === 0) {
    errors.push("commitGroups must be non-empty");
    return errors;
  }

  for (let i = 0; i < groups.length; i += 1) {
    const g = groups[i]!;
    if (g.index !== i) {
      errors.push(`indexes must be contiguous from 0; expected ${i}, got ${g.index}`);
    }
    if (g.files.length === 0) {
      errors.push(`group ${g.index} has empty files`);
    }
    const verification = VerificationKeySchema.safeParse(g.verification);
    if (!verification.success) {
      errors.push(`group ${g.index} has invalid verification key`);
    }
    if (g.message.includes("\n") || g.message.includes("\r")) {
      errors.push(`group ${g.index} message must be a single line`);
    }
    if (g.message.length > 72) {
      errors.push(`group ${g.index} message exceeds 72 characters`);
    }
    if (/^[A-Za-z0-9-]+:\s+\S+/m.test(g.message) && g.message.includes(": ")) {
      // trailer-only or embedded trailer style
      if (/\s[A-Za-z0-9-]+:\s+\S+/.test(g.message) || /^[A-Za-z0-9-]+:\s+\S+$/.test(g.message)) {
        // allow "feat: subject" conventional commits; reject "Key: value" trailers
        const conventional =
          /^(feat|fix|chore|docs|test|refactor|perf|ci|build|style)(\(.+\))?!?:\s+\S/.test(
            g.message,
          );
        if (!conventional && /^[A-Za-z0-9-]+:\s+\S+$/.test(g.message)) {
          errors.push(`group ${g.index} message looks like a git trailer`);
        }
      }
    }
    for (const file of g.files) {
      if (!inventoryPaths.has(file)) {
        errors.push(`unknown path not in inventory: ${file}`);
      }
      if (seen.has(file)) {
        errors.push(`path appears more than once: ${file}`);
      }
      seen.add(file);
    }
  }

  for (const path of inventoryPaths) {
    if (!seen.has(path)) {
      errors.push(`inventory path missing from plan: ${path}`);
    }
  }

  return errors;
}

export function formatValidationErrors(errors: string[]): string {
  return errors.map((e) => `- ${e}`).join("\n");
}
