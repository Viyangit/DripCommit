import type { ValidateReport } from "./types.js";

function pad(value: string, width: number): string {
  if (value.length >= width) {
    return value.slice(0, width);
  }
  return value + " ".repeat(width - value.length);
}

/**
 * ASCII table suitable for CLI stdout.
 */
export function formatValidateReportTable(report: ValidateReport): string {
  const rows = report.steps.map((s) => ({
    idx: String(s.index),
    status: s.cacheHit ? `${s.status}` : s.status,
    cmd: s.command,
    ms: String(s.durationMs),
    msg: s.message,
  }));

  const headers = { idx: "#", status: "STATUS", cmd: "COMMAND", ms: "MS", msg: "MESSAGE" };
  const widths = {
    idx: Math.max(headers.idx.length, ...rows.map((r) => r.idx.length)),
    status: Math.max(headers.status.length, ...rows.map((r) => r.status.length)),
    cmd: Math.max(headers.cmd.length, ...rows.map((r) => r.cmd.length), 7),
    ms: Math.max(headers.ms.length, ...rows.map((r) => r.ms.length)),
    msg: Math.max(headers.msg.length, ...rows.map((r) => r.msg.length), 7),
  };

  const line = (r: typeof headers) =>
    `${pad(r.idx, widths.idx)}  ${pad(r.status, widths.status)}  ${pad(r.cmd, widths.cmd)}  ${pad(r.ms, widths.ms)}  ${pad(r.msg, widths.msg)}`;

  const sep = "-".repeat(line(headers).length);
  const out = [line(headers), sep, ...rows.map(line)];

  if (report.dependencyIssues.length > 0) {
    out.push("");
    out.push("Dependency order issues:");
    for (const issue of report.dependencyIssues) {
      out.push(
        `- commit ${issue.fromCommit} (${issue.importerPath}) imports ${issue.dependencyPath} from commit ${issue.dependsOnCommit}`,
      );
      out.push(`  fix: ${issue.suggestion}`);
    }
  }

  out.push("");
  out.push(report.ok ? "Result: PASS" : "Result: FAIL");
  return out.join("\n");
}
