import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { execa } from "execa";
import { afterEach, describe, expect, it } from "vitest";
import { createDripcommitMcpServer, TOOL_NAMES } from "./server.js";

async function git(cwd: string, args: string[]): Promise<void> {
  await execa("git", args, { cwd, shell: false });
}

function parsePayload(result: unknown): Record<string, unknown> {
  const r = result as {
    content?: Array<{ type: string; text?: string }>;
    isError?: boolean;
  };
  const text = r.content?.find((c) => c.type === "text")?.text;
  expect(text).toBeTruthy();
  return JSON.parse(text!) as Record<string, unknown>;
}

const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

describe("MCP server e2e", () => {
  it("drives analyze → generate → edit → validate → schedule preview/confirm → pause/resume → flush preview", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "drip-mcp-"));
    dirs.push(root);
    await git(root, ["init", "-b", "main"]);
    await git(root, ["config", "user.email", "t@example.com"]);
    await git(root, ["config", "user.name", "t"]);
    const { mkdir } = await import("node:fs/promises");
    await mkdir(path.join(root, "src"), { recursive: true });
    await writeFile(path.join(root, "README.md"), "# drip\n");
    await writeFile(path.join(root, "src", "a.ts"), "export const a = 1;\n");
    await writeFile(path.join(root, "src", "b.ts"), "export const b = 2;\n");
    await git(root, ["add", "."]);
    await git(root, ["commit", "-m", "init"]);

    const server = createDripcommitMcpServer();
    const client = new Client({ name: "drip-mcp-test", version: "0.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);

    const listed = await client.listTools();
    expect(listed.tools.map((t) => t.name).sort()).toEqual([...TOOL_NAMES].sort());

    const analyze = parsePayload(
      await client.callTool({ name: "analyze_repo", arguments: { repoPath: root } }),
    );
    expect(analyze.ok).toBe(true);
    expect(Number(analyze.fileCount)).toBeGreaterThan(0);

    const generated = parsePayload(
      await client.callTool({ name: "generate_plan", arguments: { repoPath: root } }),
    );
    expect(generated.ok).toBe(true);
    expect(generated.status).toBe("draft");
    const commits = generated.commits as Array<{ index: number; message: string }>;
    expect(commits.length).toBeGreaterThan(0);

    const edited = parsePayload(
      await client.callTool({
        name: "edit_plan",
        arguments: {
          repoPath: root,
          updates: [{ index: 0, message: "chore: bootstrap inventory" }],
        },
      }),
    );
    expect(edited.ok).toBe(true);
    const editedCommits = edited.commits as Array<{ index: number; message: string }>;
    expect(editedCommits[0]!.message).toBe("chore: bootstrap inventory");

    const validated = parsePayload(
      await client.callTool({
        name: "validate_plan",
        arguments: { repoPath: root, timeoutMs: 30_000 },
      }),
    );
    expect(validated.ok).toBe(true);
    expect(typeof validated.table).toBe("string");

    const schedulePreview = parsePayload(
      await client.callTool({
        name: "schedule_plan",
        arguments: { repoPath: root, cron: "0 9 * * 1-5", timezone: "UTC" },
      }),
    );
    expect(schedulePreview.ok).toBe(true);
    expect(schedulePreview.preview).toBe(true);
    expect(schedulePreview.confirmRequired).toBe(true);

    const statusBefore = parsePayload(
      await client.callTool({ name: "get_status", arguments: { repoPath: root } }),
    );
    expect(statusBefore.status).toBe("draft");

    const scheduled = parsePayload(
      await client.callTool({
        name: "schedule_plan",
        arguments: {
          repoPath: root,
          cron: "0 9 * * 1-5",
          timezone: "UTC",
          confirm: true,
          force: true,
        },
      }),
    );
    expect(scheduled.ok).toBe(true);
    expect(scheduled.preview).toBe(false);
    expect(scheduled.status).toBe("scheduled");

    const paused = parsePayload(
      await client.callTool({ name: "pause", arguments: { repoPath: root } }),
    );
    expect(paused.ok).toBe(true);
    expect(paused.status).toBe("paused");

    const resumed = parsePayload(
      await client.callTool({ name: "resume", arguments: { repoPath: root } }),
    );
    expect(resumed.ok).toBe(true);
    expect(resumed.status).toBe("scheduled");

    const flushPreview = parsePayload(
      await client.callTool({ name: "flush", arguments: { repoPath: root } }),
    );
    expect(flushPreview.ok).toBe(true);
    expect(flushPreview.preview).toBe(true);
    expect(Array.isArray(flushPreview.wouldPublish)).toBe(true);

    const bad = parsePayload(
      await client.callTool({ name: "pause", arguments: { repoPath: path.join(root, "missing") } }),
    );
    expect(bad.ok).toBe(false);
    expect(bad.code).toBeTruthy();
    expect(bad.fix).toBeTruthy();

    await client.close();
    await server.close();
  });
});
