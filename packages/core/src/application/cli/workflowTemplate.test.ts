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
});
