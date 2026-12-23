const MAX_LINES = 50;

/** Return the first 50 lines of command output. */
export function firstFiftyLines(output: string): string {
  const normalized = output.replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  if (lines.length <= MAX_LINES) {
    return normalized.trimEnd();
  }
  return `${lines.slice(0, MAX_LINES).join("\n")}\n…`;
}
