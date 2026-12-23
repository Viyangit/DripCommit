#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createDripcommitMcpServer } from "./server.js";

async function main(): Promise<void> {
  const server = createDripcommitMcpServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`dripcommit-mcp failed: ${message}\n`);
  process.exit(1);
});
