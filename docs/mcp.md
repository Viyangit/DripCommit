# DripCommit MCP server

Exposes the same core use cases as the CLI over MCP (stdio).

## Tools

| Tool | Mutates? | Notes |
|------|----------|--------|
| `analyze_repo` | no | Inventory + import edges |
| `generate_plan` | yes | Draft plan (inits `.drip` if needed) |
| `validate_plan` | no* | Runs verification; may write validate cache |
| `edit_plan` | yes | Draft only |
| `schedule_plan` | yes** | Preview unless `confirm: true` |
| `get_status` | no | Current plan |
| `pause` / `resume` | yes | Lifecycle |
| `flush` | yes** | Preview unless `confirm: true` |

\* Cache file under `.drip/validate-cache.json`  
\*\* State-changing tools return a preview until `confirm: true`

## Cursor config

Add to `.cursor/mcp.json` (project) or Cursor user MCP settings:

```json
{
  "mcpServers": {
    "dripcommit": {
      "command": "node",
      "args": ["packages/mcp-server/dist/bin.js"],
      "cwd": "ABSOLUTE_PATH_TO_DRIPCOMMIT_REPO"
    }
  }
}
```

Build first:

```bash
pnpm --filter @dripcommit/core build
pnpm --filter @dripcommit/mcp-server build
```

Or register the workspace bin after build:

```json
{
  "mcpServers": {
    "dripcommit": {
      "command": "pnpm",
      "args": ["--filter", "@dripcommit/mcp-server", "exec", "dripcommit-mcp"],
      "cwd": "ABSOLUTE_PATH_TO_DRIPCOMMIT_REPO"
    }
  }
}
```
