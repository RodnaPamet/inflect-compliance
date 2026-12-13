/**
 * Work IQ, Microsoft 365 Copilot's MCP server (Agent 365 Step 5b2,
 * docs/microsoft-agent-365-integration-design.md).
 *
 * A Work IQ server is an ordinary `mcp-server` connection whose address is on
 * Work IQ's host. That is how it is recognised, and it changes how the
 * connection is authenticated: Work IQ answers only a person's delegated
 * token, so such a connection never sends a stored secret. Its tools are read
 * with the reviewer's own Microsoft sign-in (5b2), and a run calls them with
 * the member's token exchanged through the agent identity (5b3).
 *
 * @module app-layer/integrations/providers/microsoft-agent-365/work-iq-server
 */

/** The host every Work IQ endpoint is served from. */
export const WORK_IQ_SERVER_HOST = 'workiq.svc.cloud.microsoft';

/** The unified Work IQ MCP endpoint. */
export const WORK_IQ_MCP_URL = `https://${WORK_IQ_SERVER_HOST}/mcp`;

/** Work IQ's Application ID URI: the prefix of every Work IQ permission scope. */
export const WORK_IQ_RESOURCE = 'api://workiq.svc.cloud.microsoft';

/** Work IQ's resource application id (Microsoft Learn, Work IQ permissions). */
export const WORK_IQ_APP_ID = 'fdcc1f02-fc51-4226-8753-f668596af7f7';

/** Every Work IQ scope the tenant consented to, for a token Inflect asks for. */
export const WORK_IQ_SCOPE = `${WORK_IQ_RESOURCE}/.default`;

/**
 * The audiences a Work IQ token may carry: the URI, or the bare application id
 * Entra writes in v2 tokens. No source says which one Entra uses, so either.
 */
export const WORK_IQ_AUDIENCES: ReadonlySet<string> = new Set([WORK_IQ_RESOURCE, WORK_IQ_APP_ID]);

/**
 * Whether a configured server address is Work IQ's. Decided by the parsed
 * host alone, so neither a path, a port nor letter case moves a Work IQ
 * address out of the rule; an unparseable address is not Work IQ's.
 */
export function isWorkIqServerUrl(url: unknown): boolean {
    if (typeof url !== 'string' || !url.trim()) return false;
    try {
        return new URL(url.trim()).hostname.toLowerCase() === WORK_IQ_SERVER_HOST;
    } catch {
        return false;
    }
}

/**
 * The Work IQ tools Inflect counts as reads: the eight Microsoft's tool
 * reference describes as reads (owner decision 2026-12-13, Step 5b3). Every
 * other name is a write, so a tool Microsoft adds later is withheld until
 * somebody classifies it. Exact names, compared as sent.
 */
export const WORK_IQ_READ_TOOLS: ReadonlySet<string> = new Set([
    'fetch',
    'fetch_blob',
    'call_function',
    'ask',
    'retrieve',
    'list_agents',
    'get_schema',
    'search_paths',
]);

/**
 * Whether a Work IQ tool is a read. It must be on Inflect's list, and the
 * server may narrow that list by declaring `readOnlyHint: false`, never widen
 * it: Work IQ's annotations are unobserved, so an absent hint does not make a
 * listed tool a write, but no hint makes an unlisted tool a read.
 */
export function workIqToolIsRead(name: string, annotations?: Record<string, unknown> | null): boolean {
    if (!WORK_IQ_READ_TOOLS.has(name)) return false;
    return !(annotations && typeof annotations === 'object' && annotations.readOnlyHint === false);
}
