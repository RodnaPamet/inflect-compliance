/**
 * An EXTERNAL MCP SERVER, as a connection.
 *
 * Slice two of #2859. #2863 landed the transport; this gives it somewhere to
 * get a URL and a credential from, and gives an administrator somewhere to put
 * them.
 *
 * ── WHY A PROVIDER RATHER THAN A NEW TABLE ──────────────────────────────────
 *
 * `IntegrationConnection` already holds a per-tenant config blob plus
 * separately-encrypted secrets, with an admin screen that creates, tests,
 * edits and disables one, and a rotation story nobody has to reinvent. An MCP
 * server needs exactly that and nothing more. A bespoke table would owe the
 * five governance registrations a new Prisma model owes — and would arrive
 * without the UI.
 *
 * ── IT IS NOT A `ScheduledCheckProvider`, AND `supportedChecks` IS EMPTY ────
 *
 * Every other provider here answers "run this compliance check on a
 * schedule". This one answers "hold the address and credential of a system an
 * AGENT may be granted tools on". Declaring a check it does not implement
 * would put it in the automation registry and route control automationKeys at
 * something that cannot serve them.
 *
 * The empty array is a statement, not an omission — see `liveValidation`
 * below for what this codebase thinks of defaults that arrive by silence.
 *
 * ── WHAT `validateConnection` DOES AND DELIBERATELY DOES NOT DO ─────────────
 *
 * It performs a REAL exchange — the protocol negotiation (`server/discover`
 * for a 2026-07-28 server, `initialize` for an older one) then `tools/list` — so
 * `liveValidation: true` is honest. A green test here means the endpoint
 * answered MCP over a connection `safeFetch` was willing to make, which is
 * the thing an administrator wants to know.
 *
 * It does NOT pin the catalogue, and it does NOT make anything callable. The
 * tools it reports are what that server chose to advertise at one moment; a
 * tool becomes reachable only by being pinned into the tenant's manifest and
 * GRANTED to an agent, both of which are human acts. A test-connection button
 * that quietly conferred reach would be the widening term this subsystem
 * forbids — the count below is information, not permission.
 */
import { listTools, McpClientError, negotiateProtocol } from '../mcp/client';
import { mintToken, resolveMcpCredentials, McpTokenError } from '../mcp/token';
import { isWorkIqServerUrl } from './microsoft-agent-365/work-iq-server';
import type {
    ConnectionConfigSchema,
    ConnectionValidationResult,
    IntegrationProvider,
} from '../types';

/**
 * The provider id, as one spelling. A usecase that looks up this kind of
 * connection has to filter on it, and a second literal would silently select
 * nothing the day either moved.
 */
export const MCP_SERVER_PROVIDER_ID = 'mcp-server';

export interface McpServerConfig {
    /** The endpoint. Validated by `safeFetch` at call time, never trusted here. */
    url?: string;
}

export interface McpServerSecrets {
    /** Sent verbatim as `Authorization`, e.g. `Bearer …`. */
    authorization?: string;
}


/**
 * The header to present during VALIDATION — a token minted fresh by whichever
 * grant this connection is configured for, or the static credential verbatim.
 *
 * Separate from `authorizationFor` only in that it bypasses the cache.
 *
 * ── IT NOW GENUINELY SHARES THE SHAPE CHECKS (#3467) ───────────────────────
 *
 * The sentence that stood here said "the shape checks are the same and live in
 * one place, so the two cannot disagree about what 'configured for OAuth'
 * means" — while this function held a SECOND COPY of them. They had already
 * drifted: one message said `OAuth`, this one said `Entra`, so an operator met
 * a different sentence depending on whether they pressed Test or ran an agent.
 * With two grants to tell apart, two copies would be two answers to "which
 * grant is this", and the Test button is exactly where that must not differ
 * from the runtime.
 *
 * So the resolution is `resolveMcpCredentials`, imported, and what remains here
 * is the one thing that is genuinely different: no cache.
 */
async function freshAuthorization(
    config: Record<string, unknown>,
    secrets: Record<string, unknown>,
): Promise<string | undefined> {
    const credentials = resolveMcpCredentials(config, secrets);
    if (credentials) {
        const minted = await mintToken(credentials);
        return `Bearer ${minted.accessToken}`;
    }
    const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
    return str(secrets.authorization) || undefined;
}

export class McpServerProvider implements IntegrationProvider {
    readonly id = MCP_SERVER_PROVIDER_ID;
    readonly displayName = 'MCP server (external)';
    readonly description =
        'An external Model Context Protocol server an agent can be granted tools on. '
        + 'Connecting one does not grant anything: its tools must be reviewed and pinned, '
        + 'then granted to a specific registered agent, before any run can call them.';

    /**
     * EMPTY, and that is the whole point — this provider runs no scheduled
     * compliance check. See the header.
     */
    readonly supportedChecks: string[] = [];

    /** A real negotiation + `tools/list` happens below, so this is true honestly. */
    readonly liveValidation = true;
    // #3431 — nothing in this repo records a live mapping run for this
    // provider. A claim about the record, not about the vendor.
    readonly mappingVerifiedBy =
        // Proving run 2026-10-13 — `validateConnection` against Microsoft's
        // Entra MCP gateway (https://mcp.svc.cloud.microsoft/enterprise), a
        // genuine third-party MCP server, through this product's own code
        // path. Returned `valid: true`: a real `initialize` + `tools/list`
        // over `safeFetch`, answered by `Microsoft.Entra.MCP` speaking
        // protocolVersion 2025-06-18 with capabilities {logging, tools}.
        //
        // Two things the run established that no fixture did. The gateway has
        // its OWN token audience: a `graph.microsoft.com/.default` token is
        // rejected `401 InvalidAuthenticationToken — Invalid audience`, and
        // `https://mcp.svc.cloud.microsoft/.default` is accepted. And it
        // accepts CLIENT CREDENTIALS.
        //
        // #3467 BUILT THE SECOND of those and made the first configurable: the
        // client-credentials grant exists now, and `scope` is a field rather
        // than a value only the code could supply. The run itself still went
        // through the static `secrets.authorization` branch — it had no other
        // option at the time — so THE MINTING PATH REMAINS UNPROVED AGAINST A
        // VENDOR, by either grant. That is a statement about the record, and
        // building the path did not change it: the next proving run is what
        // would.
        'proving run 2026-10-13 — validateConnection against Microsoft Entra MCP returned valid; static-authorization branch only';

    readonly setupGuide =
        'Enter the server\'s HTTPS endpoint, then choose how it authenticates. A server '
        + 'behind Microsoft Entra takes the tenant ID, client ID and client secret, plus '
        + 'EITHER a refresh token (delegated — every token carries a named person\'s '
        + 'privileges, so an agent can never see more than that person) OR a token scope '
        + '(app-only — no such ceiling, and the scope must name your server\'s own '
        + 'audience). Anything else takes a static Authorization header value, which works '
        + 'but expires with the token you paste. Testing the connection performs a real '
        + 'handshake with the tool server and reads its catalogue, so a green test means the '
        + 'server answered both calls. The tools themselves, and how many it advertises, are '
        + 'shown under Agents, External tools. Those tools are NOT '
        + 'usable yet: an administrator reviews and approves them, and they must then be '
        + 'granted to a registered agent. The server must be reachable on a public address '
        + 'over HTTPS — private and link-local addresses are refused, and redirects are '
        + 'not followed.';

    readonly configSchema: ConnectionConfigSchema = {
        configFields: [
            {
                key: 'url',
                label: 'Server URL',
                type: 'string',
                required: true,
                // Operator-facing: the product's word for the server, never the
                // transport acronym (`agentic-naming-vocabulary.test.ts`, #4581).
                description: 'HTTPS endpoint of the tool server, e.g. https://tools.example.com/rpc',
            },
            {
                key: 'tenantId',
                label: 'Entra tenant ID',
                type: 'string',
                required: false,
                description:
                    'For a server behind Microsoft Entra. Leave blank for a server that takes '
                    + 'a static credential.',
            },
            {
                key: 'clientId',
                label: 'Application (client) ID',
                type: 'string',
                required: false,
                description: 'The app registration authorized against this tool server.',
            },
            {
                key: 'scope',
                label: 'Token scope (audience)',
                type: 'string',
                required: false,
                // IT WAS ALREADY READ AND COULD NOT BE SET (#3467). `config.scope`
                // was consulted on the minting path from the day that path landed,
                // and there was no field for it — so the only reachable value was
                // the delegated default, and an operator whose server has its own
                // audience had no way to say so.
                //
                // That is the one thing the 2026-10-13 proving run showed matters:
                // the same gateway answers 200 to a token scoped
                // `https://mcp.svc.cloud.microsoft/.default` and
                // `401 InvalidAuthenticationToken — Invalid audience` to a
                // Graph-scoped one. An operator pasting the token they already had
                // for Graph gets exactly that, and nothing on the screen names the
                // audience as the cause.
                description:
                    'The resource this server\'s token is for, e.g. '
                    + 'https://tools.example.com/.default. REQUIRED for app-only access '
                    + '(client secret, no refresh token) — there is no safe default, '
                    + 'because a token minted for the wrong audience is refused as an '
                    + 'invalid token rather than as a bad secret. Optional for '
                    + 'delegated access, which defaults to the tool-server resource '
                    + 'Microsoft Entra provides.',
            },
        ],
        secretFields: [
            {
                key: 'authorization',
                label: 'Authorization header',
                type: 'string',
                required: false,
                description:
                    'Sent verbatim as the Authorization header, e.g. "Bearer …". Leave blank '
                    + 'for a server that needs no credential, or use the Entra fields below — '
                    + 'a pasted token expires and the connection stops working with it.',
            },
            {
                key: 'clientSecret',
                label: 'Client secret',
                type: 'string',
                required: false,
                description: 'The app registration\'s secret. Required with the Entra fields.',
            },
            {
                key: 'refreshToken',
                label: 'Refresh token',
                type: 'string',
                required: false,
                // ITS PRESENCE SELECTS THE GRANT (#3467), so the description says
                // what LEAVING IT BLANK means rather than only what filling it in
                // does. The difference is a governance one: a delegated token
                // carries a named person's privileges, so an agent reaching through
                // it can never see more than the human it acts for.
                description:
                    'Obtained once, interactively. Exchanged for a short-lived access token on '
                    + 'demand, so the connection keeps working — the access token is never '
                    + 'stored. Supplying it selects DELEGATED access, where every token '
                    + 'carries a named person\'s privileges and an agent can never see more '
                    + 'than that person. Leave it blank, with a scope set, for APP-ONLY '
                    + 'access, which has no such ceiling.',
            },
        ],
    };

    async validateConnection(
        config: Record<string, unknown>,
        secrets: Record<string, unknown>,
    ): Promise<ConnectionValidationResult> {
        const url = typeof config.url === 'string' ? config.url.trim() : '';
        if (!url) {
            return { valid: false, error: 'Server URL is required.' };
        }

        // WORK IQ IS READ WITH A PERSON'S SIGN-IN (Agent 365 Step 5b2). It
        // answers only a delegated token, and this button holds none, so it
        // contacts nothing and says where the server is read instead. A stored
        // credential is never sent to it (`authorizationFor` refuses one too).
        if (isWorkIqServerUrl(url)) {
            return {
                valid: false,
                error:
                    'Work IQ answers only a person\'s own Microsoft sign-in, so it cannot be tested '
                    + 'with a stored credential. Read its tools on Agents → External tools, where '
                    + 'you sign in with Microsoft.',
            };
        }

        // ── Two credentials, one of which would be silently discarded (#3340)
        //
        // `authorizationFor` takes the OAuth branch if ANY of its four fields
        // is set and never looks at `secrets.authorization` again. So a
        // connection carrying both is valid, saveable, and quietly ignores the
        // static value — and for the grant endpoint (#3323), which
        // authenticates by comparing the presented bearer against that stored
        // static secret, it means the two sides compare different credentials.
        // Every grant through such a connection fails permanently while both
        // halves behave correctly and neither can see why.
        //
        // Refused HERE rather than in the form because the API reaches this
        // and the form does not cover it. Note the fields are split across
        // config and secrets — two of the four live on `configJson`, which is
        // how an earlier version of this check missed the one real connection
        // that had them.
        const filled = (v: unknown): boolean => typeof v === 'string' && v.trim() !== '';
        // `scope` IS DELIBERATELY ABSENT FROM THIS LIST (#3467). It is a
        // property of the SERVER rather than of the grant, so a connection can
        // legitimately carry one while being authenticated by a static header —
        // and counting it here would turn "I told it my server's audience" into
        // "this connection has two credentials", refusing a save for a field
        // that is not a credential at all.
        const oauthFields = (
            [
                ['tenantId', config.tenantId],
                ['clientId', config.clientId],
                ['clientSecret', secrets.clientSecret],
                ['refreshToken', secrets.refreshToken],
            ] as const
        ).filter(([, v]) => filled(v));
        if (filled(secrets.authorization) && oauthFields.length > 0) {
            return {
                valid: false,
                error:
                    'This connection has both a static Authorization secret and an OAuth '
                    + `configuration (${oauthFields.map(([k]) => k).join(', ')}). Only the OAuth `
                    + 'credential would ever be sent and the static value would be ignored '
                    + 'silently, so remove whichever one this server does not use.',
            };
        }

        // Minted FRESH here, never from the token cache. Validation exists to
        // answer "do these credentials work", and a cached token would answer
        // "did they work earlier" — so an operator who replaces a bad secret
        // and retests would be told it is fine by a token the old secret
        // bought. The runtime path caches; this one must not.
        let authorization: string | undefined;
        try {
            authorization = await freshAuthorization(config, secrets);
        } catch (err) {
            // A credential that cannot mint a token is OUR side of the
            // connection, and saying so keeps an operator from going to look at
            // the server.
            return {
                valid: false,
                error: err instanceof McpTokenError ? err.message : 'Could not obtain an access token.',
            };
        }

        try {
            // BOTH calls, not just the negotiation. A server that answers
            // it and then refuses `tools/list` is a connection an
            // administrator would be told was fine and would then find empty,
            // and the catalogue read is the thing this connection exists for.
            await negotiateProtocol({ url, authorization });
            await listTools({ url, authorization });

            // `ConnectionValidationResult` is `{ valid, error? }` — it carries
            // no success channel, so the tool COUNT cannot be reported here.
            // Widening the contract would touch every provider, so this waited
            // for the catalogue-review surface, which has to render the tools
            // themselves anyway.
            //
            // THAT SURFACE EXISTS: Agents → External tools lists them and, since
            // #5573, states the advertised count and whether the read was
            // truncated. So the gap is closed where the information belongs, and
            // the contract is deliberately left alone (owner decision,
            // 2026-11-14): a bare count here would be a second, weaker copy of a
            // number that page shows in full, and it could not say which tools
            // or whether the list was a prefix.
            //
            // The setup guide used to promise the count on THIS button (#5311).
            // It now points at that page instead.
            return { valid: true };
        } catch (err) {
            // The server's own message is passed through ONLY for a protocol-level
            // refusal, which is text it authored about its own API. Anything else —
            // an SSRF refusal, a TLS failure, a timeout — is described by US, because
            // the alternative is rendering an arbitrary remote string into an admin
            // screen as though this deployment vouched for it.
            if (err instanceof McpClientError) {
                return { valid: false, error: err.message };
            }
            return {
                valid: false,
                error:
                    'Could not reach the server. It must be an HTTPS endpoint on a public '
                    + 'address; private addresses and redirects are refused.',
            };
        }
    }
}
