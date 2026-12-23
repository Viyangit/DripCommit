import path from "node:path";
import {
  analyzeRepo,
  approvePlan,
  createDraftPlan,
  editPlan,
  flushPlan,
  getStatus,
  initRepo,
  pausePlan,
  readConfig,
  resumePlan,
  schedulePlan,
  validatePlanRepo,
  AppError,
} from "@dripcommit/core";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { errorToolResult, okToolResult } from "./errors.js";
import {
  AnalyzeRepoInputSchema,
  EditPlanInputSchema,
  FlushInputSchema,
  GeneratePlanInputSchema,
  PauseInputSchema,
  ResumeInputSchema,
  SchedulePlanInputSchema,
  StatusInputSchema,
  ValidatePlanInputSchema,
} from "./schemas.js";

async function ensureInit(repoPath: string): Promise<void> {
  const root = path.resolve(repoPath);
  const existing = await readConfig(root);
  if (!existing) {
    await initRepo(root);
  }
}

function summarizePlan(plan: {
  id: string;
  status: string;
  nextIndex: number;
  appliedIndexes: number[];
  commitGroups: Array<{ index: number; message: string; files: string[]; verificationCommand: string }>;
  schedule?: unknown;
}) {
  return {
    planId: plan.id,
    status: plan.status,
    nextIndex: plan.nextIndex,
    appliedIndexes: plan.appliedIndexes,
    schedule: plan.schedule,
    commits: plan.commitGroups.map((g) => ({
      index: g.index,
      message: g.message,
      files: g.files,
      verificationCommand: g.verificationCommand,
    })),
  };
}

/**
 * Build an MCP server that wraps DripCommit core use cases (same as CLI).
 */
export function createDripcommitMcpServer(): McpServer {
  const server = new McpServer({
    name: "dripcommit",
    version: "0.0.0",
  });

  server.registerTool(
    "analyze_repo",
    {
      title: "Analyze repository",
      description:
        "Inventory a git repo for DripCommit planning: file list (secrets excluded), import edges, stack hints, and suggested targetCommitCount. Call this before generate_plan when you need to understand the repo shape. Does not create or modify a plan.",
      inputSchema: AnalyzeRepoInputSchema,
    },
    async (args) => {
      try {
        const { repoPath } = AnalyzeRepoInputSchema.parse(args);
        const inventory = await analyzeRepo(repoPath);
        return okToolResult({
          fileCount: inventory.files.length,
          targetCommitCount: inventory.targetCommitCount,
          stackHints: inventory.stackHints,
          files: inventory.files.map((f) => ({
            path: f.path,
            kind: f.kind,
            bytes: f.bytes,
          })),
          importEdges: inventory.importEdges,
        });
      } catch (error) {
        return errorToolResult(error);
      }
    },
  );

  server.registerTool(
    "generate_plan",
    {
      title: "Generate draft plan",
      description:
        "Create or replace a DripCommit draft plan by partitioning the repo into ordered drip commits (heuristic planner). Initializes .drip config if missing. Use force=true to overwrite an edited draft or non-draft plan. Prefer analyze_repo first for context; use edit_plan to tweak afterward; use validate_plan before scheduling.",
      inputSchema: GeneratePlanInputSchema,
    },
    async (args) => {
      try {
        const { repoPath, force } = GeneratePlanInputSchema.parse(args);
        await ensureInit(repoPath);
        const plan = await createDraftPlan(repoPath, { force: Boolean(force) });
        return okToolResult(summarizePlan(plan));
      } catch (error) {
        return errorToolResult(error);
      }
    },
  );

  server.registerTool(
    "validate_plan",
    {
      title: "Validate plan",
      description:
        "For each commit in the current plan, build a cumulative worktree and run its verificationCommand. Reports pass/fail/timeout, prefix-cache hits, forward-dependency order issues, and a CLI-style table. Does not publish. Call after generate_plan or edit_plan and before schedule_plan.",
      inputSchema: ValidatePlanInputSchema,
    },
    async (args) => {
      try {
        const { repoPath, timeoutMs } = ValidatePlanInputSchema.parse(args);
        const { report, table } = await validatePlanRepo(
          repoPath,
          timeoutMs !== undefined ? { timeoutMs } : {},
        );
        return okToolResult({
          planId: report.planId,
          passed: report.ok,
          steps: report.steps,
          dependencyIssues: report.dependencyIssues,
          table,
        });
      } catch (error) {
        return errorToolResult(error);
      }
    },
  );

  server.registerTool(
    "edit_plan",
    {
      title: "Edit draft plan",
      description:
        "Modify a draft plan only. Pass either commitGroups (full replace) or updates (per-index patches for message/files/verificationCommand). Indexes must stay contiguous from 0. Use after generate_plan; re-run validate_plan after edits.",
      inputSchema: EditPlanInputSchema,
    },
    async (args) => {
      try {
        const parsed = EditPlanInputSchema.parse(args);
        const { repoPath, ...edit } = parsed;
        if (edit.commitGroups === undefined && edit.updates === undefined) {
          throw new AppError(
            "INVALID_INPUT",
            "Provide commitGroups or updates",
            "pass exactly one of commitGroups or updates",
            1,
          );
        }
        const plan = await editPlan(repoPath, {
          ...(edit.commitGroups !== undefined ? { commitGroups: edit.commitGroups } : {}),
          ...(edit.updates !== undefined ? { updates: edit.updates } : {}),
        });
        return okToolResult(summarizePlan(plan));
      } catch (error) {
        return errorToolResult(error);
      }
    },
  );

  server.registerTool(
    "schedule_plan",
    {
      title: "Schedule plan",
      description:
        "Preview or apply a publish schedule and write .github/workflows/drip.yml. Without confirm=true returns a preview only (no mutation). With confirm=true: approves a draft if needed, then schedules. Mutually exclusive with window-mode for MVP — pass cron + timezone. Use force=true to overwrite an existing workflow.",
      inputSchema: SchedulePlanInputSchema,
    },
    async (args) => {
      try {
        const { repoPath, cron, timezone, force, confirm } =
          SchedulePlanInputSchema.parse(args);
        const plan = await getStatus(repoPath);
        const scheduleInput = { mode: "cron" as const, cron, timezone };
        const preview = {
          planId: plan.id,
          currentStatus: plan.status,
          willApprove: plan.status === "draft",
          schedule: { cron, timezone },
          workflowPath: ".github/workflows/drip.yml",
          confirmRequired: true,
        };

        if (!confirm) {
          return okToolResult({
            preview: true,
            ...preview,
            message: "Pass confirm=true to approve (if draft) and schedule.",
          });
        }

        if (plan.status === "draft") {
          await approvePlan(repoPath);
        }

        const result = await schedulePlan(repoPath, scheduleInput, {
          force: Boolean(force),
          dryRun: false,
        });
        return okToolResult({
          preview: false,
          planId: result.plan.id,
          status: result.plan.status,
          schedule: result.schedule,
          workflowPath: result.workflowPath,
        });
      } catch (error) {
        return errorToolResult(error);
      }
    },
  );

  server.registerTool(
    "get_status",
    {
      title: "Get plan status",
      description:
        "Read the current DripCommit plan: status, nextIndex, appliedIndexes, schedule, and commit summary. Safe read-only. Call anytime to decide pause/resume/flush/validate.",
      inputSchema: StatusInputSchema,
    },
    async (args) => {
      try {
        const { repoPath } = StatusInputSchema.parse(args);
        const plan = await getStatus(repoPath);
        return okToolResult(summarizePlan(plan));
      } catch (error) {
        return errorToolResult(error);
      }
    },
  );

  server.registerTool(
    "pause",
    {
      title: "Pause plan",
      description:
        "Pause a scheduled or running plan so drip runs become no-ops until resume. Fails if the plan is not scheduled/running.",
      inputSchema: PauseInputSchema,
    },
    async (args) => {
      try {
        const { repoPath } = PauseInputSchema.parse(args);
        const plan = await pausePlan(repoPath);
        return okToolResult({ planId: plan.id, status: plan.status });
      } catch (error) {
        return errorToolResult(error);
      }
    },
  );

  server.registerTool(
    "resume",
    {
      title: "Resume plan",
      description:
        "Resume a paused plan back to its prior scheduled/running state. Fails if the plan is not paused.",
      inputSchema: ResumeInputSchema,
    },
    async (args) => {
      try {
        const { repoPath } = ResumeInputSchema.parse(args);
        const plan = await resumePlan(repoPath);
        return okToolResult({ planId: plan.id, status: plan.status });
      } catch (error) {
        return errorToolResult(error);
      }
    },
  );

  server.registerTool(
    "flush",
    {
      title: "Flush remaining commits",
      description:
        "Publish all remaining drip commits in order (stops on first failure). Without confirm=true returns a preview of indexes that would publish. With confirm=true performs the flush (pass dryRun=true to simulate). Prefer schedule_plan + daily run for normal dripping; use flush only when the user explicitly wants everything pushed now.",
      inputSchema: FlushInputSchema,
    },
    async (args) => {
      try {
        const { repoPath, confirm, dryRun } = FlushInputSchema.parse(args);
        const plan = await getStatus(repoPath);
        const remaining = plan.commitGroups
          .filter((g) => g.index >= plan.nextIndex)
          .map((g) => g.index);

        if (!confirm) {
          return okToolResult({
            preview: true,
            planId: plan.id,
            status: plan.status,
            wouldPublish: remaining,
            confirmRequired: true,
            message: "Pass confirm=true to flush remaining commits (optional dryRun=true).",
          });
        }

        const result = await flushPlan(repoPath, { dryRun: Boolean(dryRun) });
        if (result.error) {
          return errorToolResult(result.error);
        }
        return okToolResult({
          preview: false,
          planId: result.plan.id,
          status: result.plan.status,
          published: result.published,
          dryRun: result.dryRun,
        });
      } catch (error) {
        return errorToolResult(error);
      }
    },
  );

  return server;
}

export const TOOL_NAMES = [
  "analyze_repo",
  "generate_plan",
  "validate_plan",
  "edit_plan",
  "schedule_plan",
  "get_status",
  "pause",
  "resume",
  "flush",
] as const;
