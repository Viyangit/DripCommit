import { describe, expect, it } from "vitest";
import { renderDripWorkflow } from "./workflowTemplate.js";

describe("renderDripWorkflow", () => {
  it("includes cron, workflow_dispatch, concurrency, least-privilege, and completion disable", () => {
    const yaml = renderDripWorkflow({
      schedule: {
        cron: "0 3 * * 1-5",
        timezone: "Asia/Kolkata",
        days: "weekdays",
        window: "09:00-17:00",
        jitter: "45m",
      },
    });

    expect(yaml).toMatchSnapshot();
    expect(yaml).toContain("workflow_dispatch:");
    expect(yaml).toContain('cron: "0 3 * * 1-5"');
    expect(yaml).toContain("cancel-in-progress: false");
    expect(yaml).toContain("contents: write");
    expect(yaml).toContain("drip-state");
    expect(yaml).toContain("Disable workflow when plan completes");
    expect(yaml).toContain("Asia/Kolkata");
    expect(yaml).toContain("45m");
  });

  it("builds the CLI from the tool repo instead of npx", () => {
    const yaml = renderDripWorkflow({
      schedule: { cron: "0 9 * * *", timezone: "UTC" },
      tool: { repository: "acme/dripcommit", ref: "v1" },
    });
    expect(yaml).not.toContain("npx");
    expect(yaml).toContain('--branch "v1" "https://github.com/acme/dripcommit.git"');
    expect(yaml).toContain('node "$RUNNER_TEMP/dripcommit/packages/cli/dist/bin.js" run --json');
  });

  it("publishes from the drip-source branch and fails clearly without it", () => {
    const yaml = renderDripWorkflow({ schedule: { cron: "0 9 * * *", timezone: "UTC" } });
    expect(yaml).toContain("git fetch origin drip-source");
    expect(yaml).toContain('git archive FETCH_HEAD | tar -x -C "$RUNNER_TEMP/drip-source"');
    expect(yaml).toContain("Missing drip-source branch");
    expect(yaml).toContain('run --json --source "$RUNNER_TEMP/drip-source"');
    expect(yaml.indexOf("git fetch origin drip-source")).toBeLessThan(yaml.indexOf("--source"));
  });

  it("sets git identity before publishing", () => {
    const yaml = renderDripWorkflow({ schedule: { cron: "0 9 * * *", timezone: "UTC" } });
    const identity = yaml.indexOf('git config user.name "github-actions[bot]"');
    const publish = yaml.indexOf("bin.js\" run --json");
    expect(identity).toBeGreaterThan(-1);
    expect(identity).toBeLessThan(publish);
  });

  it("can disable itself: actions write permission and disable on the final publish", () => {
    const yaml = renderDripWorkflow({ schedule: { cron: "0 9 * * *", timezone: "UTC" } });
    expect(yaml).toContain("actions: write");
    expect(yaml).toContain("steps.publish.outputs.status == 'completed'");
  });
});
