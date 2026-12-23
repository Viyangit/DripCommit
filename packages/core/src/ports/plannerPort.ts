export type VerificationKey = "install" | "build" | "test" | "none";

export type InventoryEntry =
  | {
      path: string;
      kind: "text";
      bytes: number;
      preview?: string;
    }
  | {
      path: string;
      kind: "binary" | "large" | "lock";
      bytes: number;
      signature: string;
    };

export interface ImportEdge {
  from: string;
  to: string;
}

export interface PlannerInput {
  files: InventoryEntry[];
  importEdges: ImportEdge[];
  stackHints?: string[];
  targetCommitCount: number;
}

export interface PlannedCommitGroup {
  index: number;
  message: string;
  files: string[];
  verification: VerificationKey;
}

export interface PlannerResult {
  commitGroups: PlannedCommitGroup[];
  source: "llm" | "heuristic";
}

export interface PlannerPort {
  plan(input: PlannerInput): Promise<PlannerResult>;
}
