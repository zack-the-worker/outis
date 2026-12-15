// Compatibility entry: MCP configs installed before the code moved to src/ run `node <root>/mcp.mjs`.
// New installs point at src/mcp/mcp.mjs directly (launchSpec in src/mcp/mcpinstall.mjs); keep this file so the old
// ones keep working.
import './src/mcp/mcp.mjs';
