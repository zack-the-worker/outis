// Local API routes of the "MCP & Skill" installer: /mcp-clients. src/api/api.mjs mounts them.
// The table of every route is the header comment of src/api/api.mjs; keep the lines for these routes in step with
// the code below.
import { existsSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { McpInstallError, createMcpInstaller, launchSpec, skillSource } from './mcpinstall.mjs';
import { HttpError } from '../api/http.mjs';

/**
 * `mcpInstaller` is injected by tests (pointing at a temp home); otherwise one is built for the real home, writing a
 * command that runs `appRoot`/src/mcp/mcp.mjs on the data directory `dataRoot`.
 */
export function createMcpRoutes({ mcpInstaller = null, dataRoot, appRoot }) {
  mcpInstaller ??= createMcpInstaller({
    home: homedir(),
    spec: launchSpec({ node: process.execPath, root: appRoot, dataDir: dataRoot, forwarderBin: process.env.FORWARDER_BIN }),
    skillSrc: skillSource(appRoot),
  });
  // An app set up by hand, or from the prompt, has no config file Outis can read; its first call is the proof that it
  // works. On disk, because the desktop app is a new server on a new port at every launch.
  const seenFile = join(dataRoot, '.mcp-seen');
  let seen = existsSync(seenFile);
  function markSeen() {
    if (seen) return;
    seen = true;
    try {
      writeFileSync(seenFile, '');
    } catch {} // only a reminder depends on it: never fail the call that brought it here
  }
  const mcpGuard = (fn) => {
    try {
      return fn();
    } catch (e) {
      if (e instanceof McpInstallError) throw new HttpError(e.code === 'not_found' ? 404 : 409, e.code, e.message);
      if (e?.code === 'EACCES' || e?.code === 'EPERM') throw new HttpError(409, 'permission', `No permission to write ${e.path ?? 'the file'}`);
      throw e;
    }
  };

  async function handle(req, { key, top, id, action }) {
    if (top === 'mcp-clients') {
      if (key === 'GET 1') return [200, { server: 'outis', spec: mcpInstaller.spec, seen, clients: mcpInstaller.list() }];
      if (key === 'POST 3' && action === 'install') return [200, mcpGuard(() => mcpInstaller.install(id))];
      if (key === 'POST 3' && action === 'skill') return [200, mcpGuard(() => mcpInstaller.installSkill(id))];
      if (key === 'GET 3' && action === 'skill-zip') {
        return [200, { name: 'outis.zip', base64: mcpGuard(() => mcpInstaller.skillZip(id)).toString('base64') }];
      }
      if (key === 'DELETE 2') return [200, mcpGuard(() => mcpInstaller.uninstall(id))];
    }
  }

  return { handle, markSeen, mcpInstaller };
}
