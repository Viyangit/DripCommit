/** Single line, ≤72 chars, no trailers. */
export function sanitizeCommitMessage(message: string): string {
  let line = message.replace(/\r?\n/g, " ").replace(/\s+/g, " ").trim();
  // Drop trailing trailer-looking segments: "Subject  Key: value"
  line = line.replace(/\s+[A-Za-z0-9-]+:\s+\S.*$/u, "").trim();
  if (line.length > 72) {
    line = `${line.slice(0, 71).trimEnd()}…`;
  }
  return line.length > 0 ? line : "chore: update project files";
}
