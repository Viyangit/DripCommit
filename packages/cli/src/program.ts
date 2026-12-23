import {
  abortPlan,
  approvePlan,
  createDraftPlan,
  flushPlan,
  getStatus,
  initRepo,
  pausePlan,
  resumePlan,
  retryPlan,
  runOnce,
  schedulePlan,
  validatePlanRepo,
  AppError,
} from "@dripcommit/core";
import { Command } from "commander";
import { printError, printSuccess, requireYes, type GlobalOpts } from "./output.js";

function globals(cmd: Command): GlobalOpts & { yes?: boolean; dryRun?: boolean; force?: boolean } {
  let current: Command | null = cmd;
  const opts: Record<string, unknown> = {};
  while (current) {
    Object.assign(opts, current.opts());
    current = current.parent;
  }
  return opts as GlobalOpts & { yes?: boolean; dryRun?: boolean; force?: boolean };
}

async function runCommand(cmd: Command, fn: () => Promise<void>): Promise<void> {
  const opts = globals(cmd);
  try {
    await fn();
  } catch (error) {
    const code = printError(opts, error);
    process.exitCode = code;
  }
}

export function buildProgram(): Command {
  const program = new Command();
  program
    .name("dripcommit")
    .description("Split a finished project into verified commits and publish them on a schedule")
    .version("0.0.0")
    .option("--json", "Machine-readable JSON on stdout", false)
    .option("--debug", "Print stack traces on stderr", false);

  program
    .command("init")
    .description("Create DripCommit config only")
    .argument("[path]", "repository path", ".")
    .action(async (repoPath: string, _opts, cmd: Command) => {
      await runCommand(cmd, async () => {
        const opts = globals(cmd);
        const result = await initRepo(repoPath);
        printSuccess(opts, result, `Initialized config at ${result.configPath}`);
      });
    });

  program
    .command("plan")
    .description("Create or replace a draft plan")
    .argument("[path]", "repository path", ".")
    .option("--force", "Overwrite an edited or existing plan", false)
    .action(async (repoPath: string, _opts, cmd: Command) => {
      await runCommand(cmd, async () => {
        const opts = globals(cmd);
        const plan = await createDraftPlan(repoPath, { force: Boolean(opts.force) });
        printSuccess(
          opts,
          {
            planId: plan.id,
            status: plan.status,
            commits: plan.commitGroups.map((g) => ({
              index: g.index,
              message: g.message,
              files: g.files,
            })),
          },
          `Draft plan ${plan.id} with ${plan.commitGroups.length} commits`,
        );
      });
    });

  program
    .command("approve")
    .description("Approve the draft plan")
    .argument("[path]", "repository path", ".")
    .action(async (repoPath: string, _opts, cmd: Command) => {
      await runCommand(cmd, async () => {
        const opts = globals(cmd);
        const plan = await approvePlan(repoPath);
        printSuccess(opts, { planId: plan.id, status: plan.status }, `Approved plan ${plan.id}`);
      });
    });

  program
    .command("schedule")
    .description("Schedule publishing and write the GitHub Actions workflow")
    .argument("[path]", "repository path", ".")
    .option("--cron <expr>", "Cron expression")
    .option("--timezone <tz>", "IANA timezone", "UTC")
    .option("--days <days>", "Days window mode (e.g. weekdays)")
    .option("--window <window>", "Time window (e.g. 09:00-17:00)")
    .option("--jitter <jitter>", "Jitter duration (e.g. 30m)")
    .option("--force", "Overwrite existing workflow", false)
    .option("--dry-run", "Preview without writing", false)
    .action(async (repoPath: string, _opts, cmd: Command) => {
      await runCommand(cmd, async () => {
        const opts = globals(cmd);
        const cron = cmd.getOptionValue("cron") as string | undefined;
        const days = cmd.getOptionValue("days") as string | undefined;
        const window = cmd.getOptionValue("window") as string | undefined;
        const jitter = cmd.getOptionValue("jitter") as string | undefined;
        const timezone = String(cmd.getOptionValue("timezone") ?? "UTC");

        const hasCron = Boolean(cron);
        const hasWindow = Boolean(days || window || jitter);
        if (hasCron && hasWindow) {
          throw new AppError(
            "INVALID_SCHEDULE",
            "Use either --cron or --days/--window/--jitter, not both",
            "remove one schedule mode",
            1,
          );
        }
        if (!hasCron && !hasWindow) {
          throw new AppError(
            "INVALID_SCHEDULE",
            "Missing schedule mode",
            "pass --cron or --days/--window/--jitter",
            1,
          );
        }
        if (hasWindow && !(days && window && jitter)) {
          throw new AppError(
            "INVALID_SCHEDULE",
            "Window mode requires --days, --window, and --jitter",
            "pass all three options",
            1,
          );
        }

        const input = hasCron
          ? { mode: "cron" as const, cron: cron!, timezone }
          : {
              mode: "window" as const,
              days: days!,
              window: window!,
              jitter: jitter!,
              timezone,
            };

        const result = await schedulePlan(repoPath, input, {
          force: Boolean(opts.force),
          dryRun: Boolean(opts.dryRun),
        });
        printSuccess(
          opts,
          {
            planId: result.plan.id,
            status: result.dryRun ? result.plan.status : "scheduled",
            schedule: result.schedule,
            workflowPath: result.workflowPath,
            dryRun: result.dryRun,
          },
          result.dryRun
            ? `Dry-run schedule ${result.schedule.cron} (${result.schedule.timezone})`
            : `Scheduled plan ${result.plan.id}`,
        );
      });
    });

  program
    .command("status")
    .description("Show plan status")
    .argument("[path]", "repository path", ".")
    .action(async (repoPath: string, _opts, cmd: Command) => {
      await runCommand(cmd, async () => {
        const opts = globals(cmd);
        const plan = await getStatus(repoPath);
        printSuccess(
          opts,
          {
            planId: plan.id,
            status: plan.status,
            nextIndex: plan.nextIndex,
            appliedIndexes: plan.appliedIndexes,
            schedule: plan.schedule,
          },
          `Plan ${plan.id}: ${plan.status} (next=${plan.nextIndex})`,
        );
      });
    });

  program
    .command("validate")
    .description("Validate each commit's cumulative tree with its verification command")
    .argument("[path]", "repository path", ".")
    .option("--timeout <ms>", "Per-command timeout in milliseconds", "120000")
    .action(async (repoPath: string, _opts, cmd: Command) => {
      await runCommand(cmd, async () => {
        const opts = globals(cmd);
        const timeoutRaw = String(cmd.getOptionValue("timeout") ?? "120000");
        const timeoutMs = Number.parseInt(timeoutRaw, 10);
        if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
          throw new AppError(
            "INVALID_TIMEOUT",
            "Invalid --timeout value",
            "pass a positive integer milliseconds value",
            1,
          );
        }
        const { report, table } = await validatePlanRepo(repoPath, { timeoutMs });
        if (opts.json) {
          process.stdout.write(
            `${JSON.stringify({
              ok: report.ok,
              planId: report.planId,
              steps: report.steps,
              dependencyIssues: report.dependencyIssues,
            })}\n`,
          );
        } else {
          process.stdout.write(`${table}\n`);
        }
        if (!report.ok) {
          process.exitCode = 2;
        }
      });
    });

  program
    .command("pause")
    .description("Pause a scheduled or running plan")
    .argument("[path]", "repository path", ".")
    .action(async (repoPath: string, _opts, cmd: Command) => {
      await runCommand(cmd, async () => {
        const opts = globals(cmd);
        const plan = await pausePlan(repoPath);
        printSuccess(opts, { planId: plan.id, status: plan.status }, `Paused ${plan.id}`);
      });
    });

  program
    .command("resume")
    .description("Resume a paused plan")
    .argument("[path]", "repository path", ".")
    .action(async (repoPath: string, _opts, cmd: Command) => {
      await runCommand(cmd, async () => {
        const opts = globals(cmd);
        const plan = await resumePlan(repoPath);
        printSuccess(
          opts,
          { planId: plan.id, status: plan.status },
          `Resumed ${plan.id} → ${plan.status}`,
        );
      });
    });

  program
    .command("run")
    .description("Publish at most one commit (GitHub Action entrypoint)")
    .argument("[path]", "repository path", ".")
    .option("--dry-run", "Do not mutate git or plan state", false)
    .option("--source <dir>", "Folder with the finished project (default: repository path)")
    .action(async (repoPath: string, _opts, cmd: Command) => {
      await runCommand(cmd, async () => {
        const opts = globals(cmd);
        const source = cmd.getOptionValue("source") as string | undefined;
        const result = await runOnce(repoPath, {
          dryRun: Boolean(opts.dryRun),
          ...(source ? { sourceRoot: source } : {}),
        });
        const messages: Record<string, string> = {
          published: result.dryRun
            ? `Would publish commit ${result.index} (dry run; nothing pushed)`
            : `Published commit ${result.index}`,
          paused: "Plan is paused; nothing published",
          completed: "Plan already completed; nothing pending",
          noop: "Nothing to publish",
        };
        printSuccess(
          opts,
          {
            action: result.action,
            planId: result.plan.id,
            status: result.plan.status,
            index: result.index,
            dryRun: result.dryRun,
          },
          messages[result.action] ?? result.action,
        );
      });
    });

  program
    .command("flush")
    .description("Publish all remaining commits (stops on first failure)")
    .argument("[path]", "repository path", ".")
    .option("--yes", "Confirm destructive flush", false)
    .option("--dry-run", "Do not mutate git or plan state", false)
    .option("--source <dir>", "Folder with the finished project (default: repository path)")
    .action(async (repoPath: string, _opts, cmd: Command) => {
      await runCommand(cmd, async () => {
        const opts = globals(cmd);
        requireYes(opts, "flush");
        const source = cmd.getOptionValue("source") as string | undefined;
        const result = await flushPlan(repoPath, {
          dryRun: Boolean(opts.dryRun),
          ...(source ? { sourceRoot: source } : {}),
        });
        if (result.error) {
          if (opts.json) {
            process.stdout.write(
              `${JSON.stringify({
                ok: false,
                code: result.error.code,
                message: result.error.message,
                fix: result.error.fix,
                published: result.published,
                failedAt: result.failedAt,
                status: result.plan.status,
                dryRun: result.dryRun,
              })}\n`,
            );
          } else {
            process.stderr.write(
              `error: ${result.error.message}\nfix: ${result.error.fix}\npublished: [${result.published.join(", ")}]\n`,
            );
          }
          process.exitCode = result.error.exitCode;
          return;
        }
        printSuccess(
          opts,
          {
            planId: result.plan.id,
            published: result.published,
            status: result.plan.status,
            dryRun: result.dryRun,
          },
          `Flushed commits [${result.published.join(", ")}] → ${result.plan.status}`,
        );
      });
    });

  program
    .command("retry")
    .description("Move a failed plan back to scheduled")
    .argument("[path]", "repository path", ".")
    .action(async (repoPath: string, _opts, cmd: Command) => {
      await runCommand(cmd, async () => {
        const opts = globals(cmd);
        const plan = await retryPlan(repoPath);
        printSuccess(
          opts,
          { planId: plan.id, status: plan.status, nextIndex: plan.nextIndex },
          `Retrying ${plan.id} from index ${plan.nextIndex}`,
        );
      });
    });

  program
    .command("abort")
    .description("Abort the plan (terminal failure)")
    .argument("[path]", "repository path", ".")
    .option("--yes", "Confirm abort", false)
    .action(async (repoPath: string, _opts, cmd: Command) => {
      await runCommand(cmd, async () => {
        const opts = globals(cmd);
        requireYes(opts, "abort");
        const plan = await abortPlan(repoPath);
        printSuccess(opts, { planId: plan.id, status: plan.status }, `Aborted ${plan.id}`);
      });
    });

  return program;
}
