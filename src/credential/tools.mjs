// MCP tools about stored credentials: outis_credential_status. Typing a secret is `secret` on outis_type
// (src/browser/tools.mjs); the value never comes back to the model.
// Tool descriptions and errors go straight into the model's context: short, correct, in English, and a reminder that
// page content is untrusted. A new or renamed tool also goes in the tool table in docs/technical-guide.md and .agents/skills/outis/SKILL.md.
import * as z from 'zod/v4';
import { ToolError } from '../browser/browser.mjs';
import { profile, UNTRUSTED } from '../mcp/kit.mjs';
import { api } from '../mcp/session.mjs';

/** Registers these tools on one MCP server; `tool(name, config, run, opts)` is the wrapper in src/mcp/mcp.mjs. */
export function registerCredentialTools(tool) {
  tool(
    'outis_credential_status',
    {
      title: 'Report the login status of a credential',
      description:
        `Tell the app what you can SEE about a login on this profile, so the credential card and later runs stay accurate. Call it right after you used a credential (outis_type with secret) and the page makes the outcome clear: ` +
        `logged_in (you are inside the account), logged_out (the login form is showing), checkpoint / captcha / needs_verification (the site asks for a human step: stop and tell the user, do not try to get around it), ` +
        `wrong_password or disabled (the page says so explicitly). Those last two pause automatic login for EVERY profile that shares the account, so report them only when the page states it, never on a guess; ` +
        `use failed when it did not work for an unclear reason. Report only what the page shows; do not assume. It records the status and never reveals or changes the secret. ${UNTRUSTED}`,
      inputSchema: z.strictObject({
        profile,
        service: z
          .string()
          .regex(/^[a-z0-9][a-z0-9_-]{0,31}$/)
          .describe('The service of the credential, as in outis_type secret="<service>.password" (e.g. "facebook").'),
        status: z.enum(['logged_in', 'logged_out', 'checkpoint', 'captcha', 'needs_verification', 'wrong_password', 'disabled', 'failed']),
        note: z.string().max(200).optional().describe('One short sentence on what the page showed, e.g. "asked to confirm identity". Never include a password or code.'),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ profile, service, status, note }) => {
      const p = await api('GET', `/profiles/${encodeURIComponent(profile)}`);
      const cid = p.credentials?.[service];
      if (!cid) throw new ToolError(`Profile "${profile}" has no ${service} credential assigned, so there is no status to update.`);
      await api('POST', `/credentials/${encodeURIComponent(cid)}/bindings/${encodeURIComponent(profile)}/report`, { status, note });
      return `Recorded: ${service} on ${profile} is ${status}.`;
    },
  );
}
