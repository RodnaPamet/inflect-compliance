/**
 * The catalogue of tools an EXTERNAL MCP server advertises, with its pin state.
 *
 * ## Why this is a separate usecase and not a branch of `listToolManifests`
 *
 * That one is driven by `allToolDefinitions()` — a build-time constant, free to
 * read, identical for every tenant. This one is driven by a NETWORK CALL to a
 * server the tenant configured, using the tenant's credential, and its answer
 * is true only at the moment it is asked. They share the verdict (via
 * `manifestStateOf`) and nothing else.
 *
 * ## The pin matters MORE here, not less
 *
 * A description is instruction text delivered straight to the model. For our
 * own tools that text changes only when we deploy. For an external server it
 * can change between two calls, with no deploy, entirely under the control of
 * whoever runs it — which is the exact scenario `McpToolManifestPin` exists
 * for. So an external tool is baselined on first sight and refused on drift
 * until a human accepts the new text, by the same rule and the same verdict as
 * a built-in.
 *
 * ## What this does NOT do
 *
 * It does not write pins, and it does not make anything callable. Listing is a
 * read; baselining is a write with an approver's name on it, and granting is a
 * separate deny-by-default act on the agent. Keeping them apart is what stops
 * "an admin opened the catalogue page" from becoming "the agent may now call
 * whatever that server advertises".
 *
 * Nothing here writes a description to an audit row, a log line or a
 * notification — the rule `mcp-tool-manifest.ts` states, for the same reason,
 * and more sharply because this text is not ours.
 */
import { z } from 'zod';

import { openTenantSecret, sealTenantSecret } from '@/lib/security/tenant-sealed';
import { runInTenantContext } from '@/lib/db-context';
import { ConflictError, badRequest, externalServiceError, notFound } from '@/lib/errors/types';
import { listTools, McpClientError } from '@/app-layer/integrations/mcp/client';
import { authorizationFor, McpTokenError } from '@/app-layer/integrations/mcp/token';
import { MCP_SERVER_PROVIDER_ID } from '@/app-layer/integrations/providers/mcp-server-provider';
import {
    isWorkIqServerUrl,
    workIqToolIsKnownWrite,
    workIqToolIsRead,
} from '@/app-layer/integrations/providers/microsoft-agent-365/work-iq-server';
import { readWorkIqToolList } from './agent-365-work-iq-tool-review';
import { workIqTokenForRun } from './agent-365-work-iq';
import type { McpToolDescriptor } from '@/lib/mcp/protocol';
import { declaresWrite } from '@/lib/mcp/tool-write-classification';
import { coerceStoredMode, type ExternalWriteMode } from '@/lib/integrations/external-write-ladder';
import { logger } from '@/lib/observability/logger';
import {
    externalToolName,
    EXTERNAL_TOOL_PREFIX,
    parseExternalToolName,
} from '@/lib/mcp/external-tool-name';
import { verifyToolManifest, type ApprovedToolManifest } from '@/lib/mcp/tool-manifest';

import { assertAgentGovernanceAdmin } from '../policies/agent-governance.policies';
import {
    manifestStateOf,
    writeToolManifestPin,
    type ApproveToolManifestResult,
    type ToolManifestState,
} from './mcp-tool-manifest';
import type { RequestContext } from '../types';
import { escapeLike } from '@/lib/db/like-text';

/**
 * How many advertised tools this will consider.
 *
 * The transport already bounds the RESPONSE in bytes, which stops a server
 * exhausting memory, but a server that advertises ten thousand small tools
 * would still produce ten thousand pin comparisons and a page nobody can read.
 * A catalogue longer than this is not a catalogue an operator can meaningfully
 * approve, so it is truncated and the caller is told.
 */
export const MAX_EXTERNAL_TOOLS = 250;

export interface ExternalToolCatalogue {
    connectionId: string;
    /** The tools, qualified and verdicted, in the order the server listed them. */
    tools: ExternalToolManifestState[];
    /** How many the server advertised, which may exceed what `tools` holds. */
    advertised: number;
    /** True when `advertised` exceeded the cap and `tools` is a prefix. */
    truncated: boolean;
    /**
     * `MAX_EXTERNAL_TOOLS`, sent rather than re-declared in the client.
     *
     * The catalogue page has to name this number when it reports a truncated
     * read, and the alternatives were both worse: importing it would pull this
     * usecase's whole graph into the browser bundle, and a second copy in a
     * client constants module is a number that goes stale silently the day
     * this one moves.
     */
    cap: number;
    /**
     * How many advertised tools were left out for an unusable name (#4238):
     * empty, not a string, or longer than `MCP_TOOL_NAME_MAX_LENGTH`. Counted
     * and never quoted, so an operator can see a tool is missing without
     * another party's text reaching the page. Not included in `advertised`.
     */
    refusedNames: number;
    /**
     * For a Work IQ server (Agent 365 Step 5b2): when the tool list shown was
     * read with a reviewer's Microsoft sign-in, and until when it may be
     * pinned from. Absent for every other server, whose list is read live.
     */
    workIqToolList?: { readAt: string; expiresAt: string };
}

export interface ExternalToolManifestState extends ToolManifestState {
    connectionId: string;
    /** The name the server used. `toolName` is the qualified name we key on. */
    advertisedName: string;
    /**
     * Whether the SERVER declares this tool as one that may write (#2861).
     *
     * Derived through `declaresWrite`, the one definition the dispatch and the
     * prior-state setter also use — three copies of this predicate would be three
     * chances to disagree about whether a given tool is a write, and the one that
     * mattered would be the quiet one.
     *
     * Surfaced on the catalogue because an operator choosing a prior-state read
     * has to see which tools are reads, and because a tool that writes is the
     * thing they most need to notice when approving a manifest.
     */
    declaresWrite: boolean;
}

/**
 * Read one external server's catalogue.
 *
 * ADMIN, deliberately stricter than the built-in equivalent's `assertCanRead`:
 * this reaches out of the deployment on request, using a stored credential, to
 * an address a tenant chose. That is an outbound action with a side effect on
 * somebody else's system (their logs, their rate limits), and it returns
 * instruction text from a third party. None of that is a plain read.
 */
/**
 * The catalogue read, with every failure of the far end NAMED (#5024).
 *
 * The read reaches another party's server, so it fails for reasons that are
 * not ours: an unreachable host, a refused credential, a protocol error. Each
 * used to escape as a bare `Error` and reach the operator as "An unexpected
 * internal server error occurred", which says the bug is here and hides the
 * reason they need. Each is now a 502 `EXTERNAL_SERVICE_ERROR` carrying the
 * sentence the connection's Test button already gives for the same failure
 * (`mcp-server-provider.validateConnection`), under the same rule:
 *
 *   - a token that cannot be minted is OUR side, and says so;
 *   - a protocol-level refusal is text the server authored about its own API,
 *     and passes through;
 *   - anything else (SSRF refusal, TLS, timeout) is described by us, never by
 *     an arbitrary remote string rendered as though this deployment vouched
 *     for it.
 *
 * A failure that is ours (a bug in this function) is not caught here.
 */
async function readCatalogueOrExplain<T>(read: () => Promise<T>, connectionId: string): Promise<T> {
    try {
        return await read();
    } catch (err) {
        if (err instanceof McpTokenError) {
            throw externalServiceError(`Could not obtain an access token for this connection: ${err.message}`);
        }
        if (err instanceof McpClientError) {
            throw externalServiceError(err.message);
        }
        logger.warn('mcp.external_catalogue_unreachable', {
            connectionId,
            error: err instanceof Error ? err.name : 'non-Error thrown',
        });
        throw externalServiceError(
            'Could not reach the tool server. It must be an HTTPS endpoint on a public address; ' +
                'private addresses and redirects are refused. The connection\'s Test button gives the same check.',
        );
    }
}

/**
 * Persist a refresh token Entra rotated during an exchange.
 *
 * ONE helper rather than a copy per call site. Entra may hand back a NEW
 * refresh token on any exchange, and dropping it strands the connection at the
 * next expiry — hours later, with nothing pointing back at the code that
 * dropped it. Both the catalogue and the runtime mint through
 * `authorizationFor`, so both owe this callback.
 */
function persistRotatedRefreshToken(
    ctx: RequestContext,
    connectionId: string,
    secrets: Record<string, unknown>,
): (rotated: string) => Promise<void> {
    return async (rotated) => {
        const sealed = await sealTenantSecret(
            ctx.tenantId,
            JSON.stringify({ ...secrets, refreshToken: rotated }),
        );
        await runInTenantContext(ctx, (db) =>
            db.integrationConnection.update({
                where: { id: connectionId },
                data: {
                    secretEncrypted: sealed,
                },
            }),
        );
    };
}

export async function listExternalMcpTools(
    ctx: RequestContext,
    connectionId: string,
): Promise<ExternalToolCatalogue> {
    assertAgentGovernanceAdmin(ctx, 'agent_registry');

    const connection = await runInTenantContext(ctx, (db) =>
        db.integrationConnection.findFirst({
            where: {
                id: connectionId,
                tenantId: ctx.tenantId,
                provider: MCP_SERVER_PROVIDER_ID,
                isEnabled: true,
            },
            select: { id: true, configJson: true, secretEncrypted: true },
        }),
    );
    if (!connection) throw notFound('MCP server connection not found');

    const config = (connection.configJson ?? {}) as { url?: unknown };
    const url = typeof config.url === 'string' ? config.url.trim() : '';
    if (!url) throw notFound('MCP server connection has no URL configured');

    // WORK IQ IS READ WITH THE REVIEWER'S OWN SIGN-IN (Agent 365 Step 5b2;
    // owner decisions of 2026-12-13). Work IQ answers only a person's token,
    // which this request does not hold, so the list shown, and pinned from by
    // `approveExternalToolManifest`, is the one a reviewer read in the last 15
    // minutes. None on hand is a named 409 the page answers with its sign-in
    // button, never an empty catalogue.
    let workIqToolList: ExternalToolCatalogue['workIqToolList'];
    let advertised: McpToolDescriptor[];
    let refusedNames: number;
    let catalogueTruncated: boolean;
    if (isWorkIqServerUrl(url)) {
        const kept = await readWorkIqToolList(ctx, connection.id);
        if (!kept) {
            throw new ConflictError(
                'Work IQ\'s tools are read with your own Microsoft sign-in, and none has been read in the last 15 minutes. Sign in with Microsoft to read them.',
                { reason: 'WORK_IQ_TOOLS_NOT_READ' },
            );
        }
        ({ tools: advertised, refusedNames, truncated: catalogueTruncated } = kept);
        workIqToolList = { readAt: kept.readAt.toISOString(), expiresAt: kept.expiresAt.toISOString() };
    } else {
        const secrets = connection.secretEncrypted
            ? (JSON.parse(await openTenantSecret(ctx.tenantId, connection.secretEncrypted)) as Record<string, unknown>)
            : {};
        // Through the SHARED resolver, exactly as the runtime does.
        //
        // Reading `secrets.authorization` directly here is what made this function
        // answer 401 against every Entra-backed connection, and it is precisely the
        // split `token.ts` warns about: "Two would be the shape where Test
        // connection succeeds and the agent fails." That field is the STATIC-header
        // credential; a connection using the refresh-token flow does not have one,
        // so this read produced `undefined` and the request went out with no
        // Authorization header at all. The Test button minted a token and passed;
        // the catalogue an operator needs in order to APPROVE anything did not.
        //
        // Measured 2026-09-26 against Microsoft's Entra MCP server: Test ok at
        // 11:51:25, this function 401 at 11:55:12, Test ok again at 11:59:46 —
        // same connection, same refresh token, the path as the only variable.
        ({ tools: advertised, refusedNames, truncated: catalogueTruncated } = await readCatalogueOrExplain(async () => {
            const authorization = await authorizationFor(
                connection.id,
                (connection.configJson ?? {}) as Record<string, unknown>,
                secrets,
                persistRotatedRefreshToken(ctx, connection.id, secrets),
            );
            return listTools({ url, authorization });
        }, connection.id));
    }
    const considered = advertised.slice(0, MAX_EXTERNAL_TOOLS);

    // One query for every pin this connection owns, rather than one per tool.
    // Scoped by the qualified PREFIX so another connection's pins — same tool
    // names, different server — cannot be read as this one's.
    const pins = await runInTenantContext(ctx, (db) =>
        db.mcpToolManifestPin.findMany({
            where: {
                tenantId: ctx.tenantId,
                toolName: { startsWith: escapeLike(`${EXTERNAL_TOOL_PREFIX}${connectionId}__`) },
            },
            take: MAX_EXTERNAL_TOOLS,
            select: {
                toolName: true,
                descriptionHash: true,
                annotationsHash: true,
                schemaHash: true,
                manifestHash: true,
                revision: true,
                approvedByUserId: true,
                approvalSource: true,
                approvedAt: true,
            },
        }),
    );
    const byName = new Map(pins.map((p) => [p.toolName, p]));

    const tools = considered.map((t) => {
        const qualified = externalToolName(connectionId, t.name);
        // Hashed under the name the SERVER used: the attestation is about what
        // the far end said, not about our naming scheme. Keyed, and therefore
        // pinned and granted, under the qualified name.
        const def = {
            name: t.name,
            description: t.description ?? '',
            inputSchema: (t.inputSchema ?? {}) as Record<string, unknown>,
            // Attested on its own axis. Absent stays absent rather than
            // becoming `{}`: a server that declares nothing and one that
            // declares an empty object are different statements, and the hash
            // should be able to tell them apart.
            annotations: t.annotations,
        };
        const pin = (byName.get(qualified) ?? null) as ApprovedToolManifest | null;
        return {
            ...manifestStateOf(def, pin, qualified),
            connectionId,
            advertisedName: t.name,
            // A Work IQ tool is a read only on Inflect's list (owner decision,
            // Step 5b3); every other server is judged by its own declaration.
            declaresWrite: isWorkIqServerUrl(url)
                ? !workIqToolIsRead(t.name, t.annotations as Record<string, unknown> | undefined)
                : declaresWrite(t.annotations),
        };
    });

    return {
        connectionId,
        tools,
        advertised: advertised.length,
        // EITHER cause: our own cap cut the list, or the server kept offering
        // pages past the client's bound and some of its tools were never read
        // (#5311). Both mean the same thing to an operator — what you see is a
        // prefix — and the one thing that must never happen is presenting a
        // partial catalogue as complete, because a tool nobody can see cannot
        // be granted.
        truncated: advertised.length > considered.length || catalogueTruncated,
        cap: MAX_EXTERNAL_TOOLS,
        refusedNames,
        ...(workIqToolList ? { workIqToolList } : {}),
    };
}

// ── Approve ─────────────────────────────────────────────────────────────────

export const ApproveExternalToolSchema = z
    .object({
        connectionId: z.string().min(1),
        /** The name the SERVER advertises, not the qualified one. */
        toolName: z.string().min(1),
        /**
         * The hash the operator reviewed. Required for the reason the built-in
         * path requires it: an endpoint taking only a name would approve
         * whatever the server says at the moment the request lands, including a
         * definition that changed between the operator reading it and clicking.
         *
         * The argument is STRONGER here. For a built-in, the window is a
         * deploy. For an external server, the text can change between the two
         * calls this request itself makes, at the choosing of whoever runs it.
         */
        expectedManifestHash: z.string().min(1),
    })
    .strict();

export type ApproveExternalToolInput = z.infer<typeof ApproveExternalToolSchema>;

/**
 * Accept an external tool's CURRENT definition — baseline, or re-approval after
 * drift.
 *
 * Re-reads the catalogue rather than trusting anything the caller sent beyond
 * the hash: the definition being pinned has to be one this deployment observed
 * itself, or the pin attests a description nobody here ever saw.
 *
 * The pin is written by `writeToolManifestPin`, the same function the built-in
 * path uses, under the QUALIFIED name. That is deliberate — a second write path
 * for external tools would be a second, quieter way to clear a refusal.
 */
export async function approveExternalToolManifest(
    ctx: RequestContext,
    input: unknown,
): Promise<ApproveToolManifestResult> {
    assertAgentGovernanceAdmin(ctx, 'agent_registry');

    const parsed = ApproveExternalToolSchema.safeParse(input);
    if (!parsed.success) {
        throw badRequest('Invalid external tool approval', parsed.error.flatten());
    }
    const { connectionId, toolName, expectedManifestHash } = parsed.data;

    // `userId` is what the accountability column exists for. Unreachable
    // through the route, checked anyway: the column's whole value is that it is
    // never null on an APPROVED row.
    if (!ctx.userId) {
        throw badRequest('An approving user is required');
    }

    const { tools, truncated } = await listExternalMcpTools(ctx, connectionId);
    const tool = tools.find((t) => t.advertisedName === toolName);
    if (!tool) {
        // Either the server stopped advertising it, or it sits past the cap. The
        // two are told apart because "approve something you cannot see" and
        // "approve something that is gone" call for different actions.
        throw notFound(
            truncated
                // Reworded for #5311: `truncated` now also means the server
                // paginated past the client's page bound, so the tool may be
                // within the first MAX_EXTERNAL_TOOLS and still unread. Naming
                // the cap would have sent an operator looking for a limit that
                // was not the one they hit. The distinction this message exists
                // to draw — "cannot see" versus "gone" — is unchanged.
                ? `"${toolName}" is not in the part of this server's catalogue we could read ` +
                  `(at most ${MAX_EXTERNAL_TOOLS} tools, and only the pages the server returned ` +
                  'within its cursor bound), so it cannot be reviewed or approved here.'
                : `The server no longer advertises a tool named "${toolName}"`,
        );
    }

    if (tool.liveManifestHash !== expectedManifestHash) {
        throw badRequest(
            'The tool definition changed since it was reviewed. Re-read the current ' +
                'definition and approve that hash.',
        );
    }

    return runInTenantContext(ctx, (db) =>
        writeToolManifestPin(
            db,
            ctx,
            tool.toolName,
            {
                descriptionHash: tool.liveDescriptionHash,
                schemaHash: tool.liveSchemaHash,
                manifestHash: tool.liveManifestHash,
                // From the SAME catalogue read the operator approved, like
                // every other hash here — not recomputed, which would attest a
                // definition nobody saw.
                annotationsHash: tool.liveAnnotationsHash,
            },
            ctx.userId as string,
            // From the same read as `liveAnnotationsHash`, which it is derived
            // from — so the stored declaration cannot disagree with the hash it
            // sits beside (#3672).
            tool.declaresWrite,
        ),
    );
}

// ── Runtime resolution ──────────────────────────────────────────────────────

/**
 * One external tool an agent may actually load: the definition the server is
 * serving RIGHT NOW, already checked against the pin a human approved, with the
 * transport to reach it.
 *
 * Definitions rather than tools, deliberately. The data access lives here
 * because `tests/guardrails/mcp-server-coverage.test.ts` holds the MCP surface
 * to one rule — a tool file goes through a usecase and never touches Prisma —
 * and that rule is the cross-tenant-leak lock, not a style preference. The
 * `McpReadTool` shape is assembled next door in `lib/mcp/tools/external-tools.ts`
 * from what this returns.
 */
export interface GrantedExternalTool {
    /** `mcp__<connectionId>__<toolName>` — our key for grants and pins. */
    qualified: string;
    /**
     * Exactly what the server advertised, under the name IT used.
     *
     * `annotations` was always populated here at runtime and merely absent from
     * this type, so it type-checked while being invisible to every consumer —
     * which is how the funnel came to hash `null` for the annotations axis.
     */
    def: {
        name: string;
        description: string;
        inputSchema: Record<string, unknown>;
        annotations?: Record<string, unknown>;
    };
    transport: { url: string; authorization?: string };
    /**
     * The connection's rung and identity, threaded through for the dispatch
     * (#2861). The rung decides whether a write is recorded, queued or sent; the
     * name and url are denormalised into the journal so a row stays readable
     * after the connection is deleted.
     */
    connection: { id: string; name: string; url: string; mode: ExternalWriteMode; reachesBusinessSystem: boolean | null };
    /**
     * Set when Inflect, not the server's annotation, classified this tool as a
     * read: a Work IQ read on Inflect's list (Step 5b3). The adapter then takes
     * the read path whatever `readOnlyHint` says or omits.
     */
    classifiedRead?: true;
    /**
     * Set for every tool of a Work IQ connection (Step 5b4). Its writes are
     * sent inside the run, on the run's own token, and never by the
     * background dispatch.
     */
    workIq?: true;
    /**
     * The tenant's APPROVED parameter sets for this tool, if any.
     *
     * Only what is in force — a pending edit is not here, because the agent
     * keeps dispatching what a human accepted until somebody accepts the
     * change. Empty means the tenant has saved nothing and the model supplies
     * arguments itself, which is every external tool until somebody saves one.
     *
     * `openFields` is the RAW stored value, deliberately not parsed here. The
     * tool boundary owns the parse because it owns the fail-closed decision:
     * a set whose bounds do not parse must become undispatchable, and that is a
     * statement about the advertised tool rather than about this query.
     *
     * `targetPopulation` travels BESIDE it, raw, for the same reason and one
     * more: the parse needs both halves at once (a target marker with no
     * population, or the reverse, is an incoherent row that must fail closed),
     * so splitting them across two reads would put the coherence decision
     * somewhere that can only see one of them.
     */
    parameterSets: ReadonlyArray<{
        label: string;
        parameters: Record<string, unknown>;
        openFields: unknown;
        targetPopulation: string | null;
    }>;
}

/** Upper bound on tools considered per connection, mirroring the catalogue's. */
const MAX_TOOLS_PER_CONNECTION = 250;

/**
 * Build the external read tools this invocation may load.
 *
 * Returns `[]` — with no query and no network — when the agent holds no
 * external grants, which is every invocation today and most of them after.
 */
export async function resolveGrantedExternalTools(
    ctx: RequestContext,
    grantedTools: ReadonlySet<string> | null,
    /**
     * The run this invocation is built for, when it is one. Only a Work IQ
     * connection reads it: its calls carry the run's member token exchanged
     * through the agent identity (Step 5b3), so with no run there is no token
     * and Work IQ contributes nothing.
     */
    options: { runId?: string } = {},
): Promise<GrantedExternalTool[]> {
    if (!grantedTools || grantedTools.size === 0) return [];

    const wanted = new Map<string, Set<string>>();
    for (const name of grantedTools) {
        const ref = parseExternalToolName(name);
        if (!ref) continue;
        const forConn = wanted.get(ref.connectionId) ?? new Set<string>();
        forConn.add(ref.toolName);
        wanted.set(ref.connectionId, forConn);
    }
    if (wanted.size === 0) return [];

    const connectionIds = [...wanted.keys()];
    const { connections, pins, parameterSets } = await runInTenantContext(ctx, async (db) => ({
        connections: (await db.integrationConnection.findMany({
            where: {
                id: { in: connectionIds },
                tenantId: ctx.tenantId,
                provider: MCP_SERVER_PROVIDER_ID,
                isEnabled: true,
            },
            // `reachesBusinessSystem` since #3872 (M5): the offered tool carries
            // it so the external-residency gate can refuse a run that would
            // hand an ERP's rows to an external model provider with no
            // acknowledgement. Selected HERE rather than re-read at the gate —
            // one snapshot per invocation, the same reason the policy-card
            // version is taken at build time and never re-read at dispatch.
            select: {
                id: true,
                name: true,
                configJson: true,
                secretEncrypted: true,
                externalWriteMode: true,
                reachesBusinessSystem: true,
            },
        })),
        // The approved sets for the granted tools — the values in force AND
        // the bounds in force. The `pending*` columns are deliberately NOT
        // selected, so a proposal (or a proposed bound) cannot reach a run even
        // by accident.
        parameterSets: await db.externalToolParameterSet.findMany({
            where: { tenantId: ctx.tenantId, toolName: { in: [...grantedTools] } },
            orderBy: { label: 'asc' },
            take: 500,
            select: {
                toolName: true,
                label: true,
                parameters: true,
                openFields: true,
                targetPopulation: true,
            },
        }),
        pins: await db.mcpToolManifestPin.findMany({
            where: { tenantId: ctx.tenantId, toolName: { in: [...grantedTools] } },
            select: {
                toolName: true,
                descriptionHash: true,
                annotationsHash: true,
                schemaHash: true,
                manifestHash: true,
                revision: true,
                approvedByUserId: true,
                approvalSource: true,
            },
        }),
    }));

    const pinByName = new Map(pins.map((p) => [p.toolName, p as ApprovedToolManifest]));
    const setsByTool = new Map<
        string,
        {
            label: string;
            parameters: Record<string, unknown>;
            openFields: unknown;
            targetPopulation: string | null;
        }[]
    >();
    for (const row of parameterSets) {
        const list = setsByTool.get(row.toolName) ?? [];
        list.push({
            label: row.label,
            parameters: (row.parameters ?? {}) as Record<string, unknown>,
            openFields: row.openFields ?? null,
            targetPopulation: row.targetPopulation ?? null,
        });
        setsByTool.set(row.toolName, list);
    }
    const out: GrantedExternalTool[] = [];

    for (const connection of connections) {
        // ── MAY AN AGENT CALL THIS CONNECTION AT ALL? (#2861) ────────────────
        //
        // The rung gates EVERY call, not only writes — owner decision,
        // 2026-09-27. The alternatives were "tools the server declares as
        // writes" and "tools a human marked as writes", both rejected for the
        // same reason: `readOnlyHint` is a hint the FAR END supplies, so pinning
        // it makes it stable rather than honest, and a server that declares
        // read-only and writes anyway passes either gate.
        //
        // So the rung means REACHABILITY here, not write semantics. `DISABLED`
        // permits no call; `DRY_RUN` and above permit a read, and the rung
        // governs writes above that. It cannot mean each rung's write behaviour
        // applies to reads — `DRY_RUN` would then record a read and send
        // nothing, `PROPOSE_ONLY` would queue one for approval, and reads would
        // work only at `AUTOMATIC`, putting #2859's proven read capability
        // behind the highest write authority.
        //
        // ── THE RUNTIME ONLY. THE CATALOGUE IS NOT GATED ────────────────────
        //
        // `listExternalMcpTools` runs the same connection query and is
        // deliberately left alone. That is an OPERATOR reading what a server
        // offers in order to approve it, and gating it would be circular: you
        // could not see which tools exist until you had widened the rung, and
        // widening it is the decision you need the tool list to make. This
        // function is what an AGENT gets, which is the thing the rung is about.
        //
        // ── WHY HERE, ABOVE THE CREDENTIAL AND THE SOCKET ───────────────────
        //
        // First statement in the loop, ahead of `authorizationFor` and
        // `listTools`. A connection the agent may not call should cost neither a
        // decrypted secret nor an outbound request: minting a token would
        // exercise a credential on behalf of an authority that was refused, and
        // `tools/list` would tell a third party an agent had tried.
        //
        // COERCED, never compared raw. `coerceStoredMode` fails closed to
        // `DISABLED` for a rung this build does not recognise — so an old
        // container meeting a rung introduced after it shipped refuses rather
        // than permits.
        const rung = coerceStoredMode(connection.externalWriteMode);
        if (rung === 'DISABLED') {
            // Same shape as the manifest refusal below: this connection
            // contributes nothing and the run continues. An agent left with no
            // tools at all is already handled — the engine records
            // `flue_no_tools_granted` rather than reporting a conclusion drawn
            // from nothing.
            logger.warn('mcp.external_connection_refused_on_rung', {
                connectionId: connection.id,
                connection: connection.name,
                rung,
            });
            continue;
        }

        const config = (connection.configJson ?? {}) as { url?: unknown };
        const url = typeof config.url === 'string' ? config.url.trim() : '';
        if (!url) continue;

        // WORK IQ IS CALLED AS THE RUN'S MEMBER (Agent 365 Step 5b3). Work IQ
        // answers only a person's token, so its connection sends no stored
        // credential (`authorizationFor` refuses it): the run's claimed
        // sign-in, exchanged on-behalf-of by the agent identity (5b1), is the
        // bearer. Minted once for this invocation (one run segment), held in
        // memory, never stored. No run, no claimed sign-in or a refused
        // exchange contributes nothing and is logged by name, like an
        // unreachable server.
        const workIq = isWorkIqServerUrl(url);
        let authorization: string | undefined;
        if (workIq) {
            if (!options.runId) {
                logger.info('mcp.external_work_iq_not_offered', { connectionId: connection.id, reason: 'NOT_A_RUN' });
                continue;
            }
            let exchanged: Awaited<ReturnType<typeof workIqTokenForRun>>;
            try {
                exchanged = await workIqTokenForRun(ctx, options.runId);
            } catch (err) {
                logger.warn('mcp.external_work_iq_not_offered', {
                    connectionId: connection.id,
                    reason: 'EXCHANGE_THREW',
                    error: err instanceof Error ? err.name : 'non-Error thrown',
                });
                continue;
            }
            if (!exchanged.ok) {
                logger.info('mcp.external_work_iq_not_offered', {
                    connectionId: connection.id,
                    reason: 'refusal' in exchanged ? exchanged.refusal : 'TRANSIENT',
                });
                continue;
            }
            authorization = `Bearer ${exchanged.token}`;
        } else {
            // A secret that will not decrypt (a key-rotation problem, a corrupted
            // row) or parse costs THIS connection and nothing else (#5317) — the
            // same isolation as an unusable credential or an unreachable server
            // below. Thrown out of the loop, it failed every invocation whose
            // grants named any external tool, internal-only work included.
            let secrets: Record<string, unknown>;
            try {
                secrets = connection.secretEncrypted
                    ? (JSON.parse(await openTenantSecret(ctx.tenantId, connection.secretEncrypted)) as Record<string, unknown>)
                    : {};
            } catch (err) {
                logger.warn('mcp.external_secret_unreadable', {
                    connectionId: connection.id,
                    error: err instanceof Error ? err.name : 'non-Error thrown',
                });
                continue;
            }

            // Minted through the SHARED resolver, so the runtime and the "Test
            // connection" button agree about what a credential means. A connection
            // configured for Entra gets a fresh access token; one carrying a static
            // header gets that header.
            try {
                authorization = await authorizationFor(
                    connection.id,
                    (connection.configJson ?? {}) as Record<string, unknown>,
                    secrets,
                    // Entra may hand back a NEW refresh token on any exchange.
                    // Dropping it strands the connection at the next expiry, hours
                    // later, with nothing pointing back here — so it is persisted
                    // before the token it came with is used.
                    persistRotatedRefreshToken(ctx, connection.id, secrets),
                );
            } catch (err) {
                // Same shape as an unreachable server: this connection contributes
                // nothing and the run continues. A credential problem must not stop
                // an agent's unrelated internal work.
                logger.warn('mcp.external_credentials_unusable', {
                    connectionId: connection.id,
                    error: err instanceof Error ? err.name : 'non-Error thrown',
                });
                continue;
            }
        }

        let advertised;
        try {
            const read = await listTools({ url, authorization });
            advertised = read.tools;
            if (read.refusedNames > 0) {
                // Counted, not quoted: the refused names are the text the bound
                // keeps out. A granted tool among them is unreachable from here
                // on, and this line is the trace of why.
                logger.warn('mcp.external_tool_names_refused', {
                    connectionId: connection.id,
                    refused: read.refusedNames,
                });
            }
        } catch (err) {
            // Named, never quoted: an error from somebody else's server is text
            // we did not write, and this line is read by operators.
            logger.warn('mcp.external_catalogue_unreachable', {
                connectionId: connection.id,
                error: err instanceof Error ? err.name : 'non-Error thrown',
            });
            continue;
        }

        const asked = wanted.get(connection.id) ?? new Set<string>();
        for (const descriptor of advertised.slice(0, MAX_TOOLS_PER_CONNECTION)) {
            if (!asked.has(descriptor.name)) continue;

            // AN UNCLASSIFIED WORK IQ TOOL IS WITHHELD (Steps 5b3, 5b4). A
            // Work IQ tool is offered only when it is one of Inflect's reads
            // (which the server may narrow and never widen) or one of the four
            // known writes; everything else, a tool Microsoft adds later
            // included, is held back here, before the pin is even consulted.
            const workIqRead = workIq
                && workIqToolIsRead(descriptor.name, descriptor.annotations as Record<string, unknown> | undefined);
            if (workIq && !workIqRead && !workIqToolIsKnownWrite(descriptor.name)) {
                logger.info('mcp.external_work_iq_tool_withheld', {
                    connectionId: connection.id,
                    tool: externalToolName(connection.id, descriptor.name),
                });
                continue;
            }

            const qualified = externalToolName(connection.id, descriptor.name);
            const def = {
                name: descriptor.name,
                description: descriptor.description ?? '',
                inputSchema: (descriptor.inputSchema ?? {}) as Record<string, unknown>,
                annotations: descriptor.annotations,
            };
            const verdict = verifyToolManifest(def, pinByName.get(qualified) ?? null);
            if (verdict.status !== 'APPROVED') {
                logger.warn('mcp.external_tool_refused_on_manifest', {
                    connectionId: connection.id,
                    tool: qualified,
                    status: verdict.status,
                });
                continue;
            }

            out.push({
                qualified,
                def,
                transport: { url, authorization },
                connection: {
                    id: connection.id,
                    name: connection.name,
                    url,
                    mode: rung,
                    // THREE states, kept as three: NULL is "nobody has said",
                    // which the gate treats as not-a-business-system because
                    // `false` is a REVIEWED claim and defaulting unreviewed
                    // rows to `true` would refuse every existing connection.
                    reachesBusinessSystem: connection.reachesBusinessSystem,
                },
                parameterSets: setsByTool.get(qualified) ?? [],
                ...(workIqRead ? { classifiedRead: true as const } : {}),
                ...(workIq ? { workIq: true as const } : {}),
            });
        }
    }

    return out;
}
