/**
 * Reading a Work IQ server's tools with the reviewer's own Microsoft sign-in
 * (Agent 365 Step 5b2, docs/microsoft-agent-365-integration-design.md; owner
 * decisions of 2026-12-13).
 *
 * Work IQ answers only a person's delegated token, so its tool list cannot be
 * read with a stored credential the way other tool servers are. The reviewer
 * signs in through the customer's own sign-in app (the one a member's run
 * sign-in uses), asking Entra for Work IQ's scope directly. The callback reads
 * `tools/list` once with that token and keeps ONLY the definitions, encrypted,
 * for 15 minutes; the token is not kept anywhere. Pinning reads that list
 * (`listExternalMcpTools` → `approveExternalToolManifest`), and every run
 * still checks the live definitions against the pin.
 *
 * The rules of the member's sign-in apply: a person, never a key, an agent or
 * a job; the account must be the reviewer's own (their account in the
 * blueprint tenant's Entra directory sync, exact email, one account).
 *
 * The ONLY writer of `Agent365WorkIqToolCatalogue`
 * (`tests/guards/agent-365-work-iq-tool-catalogue-single-write-seam.test.ts`).
 *
 * @module app-layer/usecases/agent-365-work-iq-tool-review
 */
import type { RequestContext } from '../types';
import { runInGlobalContext, runInTenantContext } from '@/lib/db-context';
import { badRequest, forbidden, notFound } from '@/lib/errors/types';
import { logger } from '@/lib/observability/logger';
import { assertAgentGovernanceAdmin } from '../policies/agent-governance.policies';
import { logEvent } from '../events/audit';
import { listTools } from '../integrations/mcp/client';
import type { McpToolDescriptor } from '@/lib/mcp/protocol';
import { MCP_SERVER_PROVIDER_ID } from '../integrations/providers/mcp-server-provider';
import {
    buildWorkIqAuthorizeUrl,
    exchangeWorkIqCode,
} from '../integrations/providers/microsoft-agent-365/work-iq-consent';
import {
    WORK_IQ_AUDIENCES,
    WORK_IQ_SCOPE,
    isWorkIqServerUrl,
} from '../integrations/providers/microsoft-agent-365/work-iq-server';
import { resolveOwnerSponsor } from './agent-entra-identity';
import { EXCHANGE_OUTCOME, SPONSOR_OUTCOME, isPerson, readWorkIqClient, tenantDb } from './agent-365-work-iq';

/** How long a read tool list may be pinned from (owner decision, 2026-12-13). */
export const WORK_IQ_TOOL_LIST_TTL_MS = 15 * 60 * 1000;

/** At most this many definitions are kept, the catalogue's own cap. */
const MAX_KEPT_TOOLS = 250;

/** Every way a review sign-in can end, as `?workiqtools=` on the External tools page. */
export const WORK_IQ_TOOL_REVIEW_OUTCOMES = [
    'tools_read',
    'flow_invalid',
    'declined',
    'not_available',
    'not_a_work_iq_server',
    'consent_required',
    'exchange_failed',
    'not_your_account',
    'no_directory_match',
    'server_unreachable',
] as const;
export type WorkIqToolReviewOutcome = (typeof WORK_IQ_TOOL_REVIEW_OUTCOMES)[number];

/** A kept tool list, as the catalogue reads it. */
export interface WorkIqToolList {
    tools: McpToolDescriptor[];
    advertised: number;
    truncated: boolean;
    refusedNames: number;
    readAt: Date;
    expiresAt: Date;
}

function assertReviewer(ctx: RequestContext): void {
    if (!isPerson(ctx)) {
        throw forbidden(
            'Reading Work IQ\'s tools is a person\'s act; an API key, an agent or a job cannot perform it.',
            { reason: 'WORK_IQ_NOT_A_PERSON' },
        );
    }
    // The catalogue's own gate: whoever may review and pin external tools.
    assertAgentGovernanceAdmin(ctx, 'agent_registry');
}

/** The enabled `mcp-server` connection on Work IQ's host, or null. */
async function readWorkIqServer(ctx: RequestContext, connectionId: string): Promise<{ id: string; url: string } | null> {
    const row = await runInTenantContext(ctx, (db) =>
        db.integrationConnection.findFirst({
            where: { id: connectionId, tenantId: ctx.tenantId, provider: MCP_SERVER_PROVIDER_ID, isEnabled: true },
            select: { id: true, configJson: true },
        }),
    );
    if (!row) return null;
    const url = (row.configJson as { url?: unknown } | null)?.url;
    return typeof url === 'string' && isWorkIqServerUrl(url) ? { id: row.id, url: url.trim() } : null;
}

/** The Microsoft sign-in URL for reading this Work IQ server's tools. */
export async function startWorkIqToolReview(
    ctx: RequestContext,
    input: { connectionId: string; redirectUri: string; state: string; codeChallenge: string },
): Promise<{ authorizeUrl: string }> {
    assertReviewer(ctx);
    const server = await readWorkIqServer(ctx, input.connectionId);
    if (!server) throw notFound('Work IQ server connection not found', { reason: 'NOT_A_WORK_IQ_SERVER' });
    const client = await readWorkIqClient(tenantDb(ctx), ctx.tenantId);
    if (!client.ok) {
        throw badRequest('Work IQ is not set up on this workspace\'s Microsoft Agent 365 connection.', {
            reason: 'WORK_IQ_NOT_AVAILABLE',
            availability: client.availability,
        });
    }
    return {
        authorizeUrl: buildWorkIqAuthorizeUrl({
            entraTenantId: client.client.entraTenantId,
            clientId: client.client.clientId,
            redirectUri: input.redirectUri,
            scope: WORK_IQ_SCOPE,
            state: input.state,
            codeChallenge: input.codeChallenge,
        }),
    };
}

/**
 * The callback's work: exchange the code for a Work IQ token, hold it to the
 * reviewer's own account, read `tools/list` once, keep the definitions and
 * drop the token. Every failure is audited by code and keeps nothing.
 */
export async function completeWorkIqToolReview(
    ctx: RequestContext,
    input: { connectionId: string; code: string; codeVerifier: string; redirectUri: string; now?: () => number },
): Promise<WorkIqToolReviewOutcome> {
    assertReviewer(ctx);
    const now = input.now ?? Date.now;
    const server = await readWorkIqServer(ctx, input.connectionId);
    if (!server) return recordFailure(ctx, input.connectionId, 'not_a_work_iq_server', 'NOT_A_WORK_IQ_SERVER');
    const client = await readWorkIqClient(tenantDb(ctx), ctx.tenantId);
    if (!client.ok) return recordFailure(ctx, server.id, 'not_available', client.availability);

    const exchanged = await exchangeWorkIqCode({
        entraTenantId: client.client.entraTenantId,
        clientId: client.client.clientId,
        clientSecret: client.client.clientSecret,
        code: input.code,
        redirectUri: input.redirectUri,
        codeVerifier: input.codeVerifier,
        scope: WORK_IQ_SCOPE,
        audiences: WORK_IQ_AUDIENCES,
        now,
    });
    if (!exchanged.ok) return recordFailure(ctx, server.id, EXCHANGE_OUTCOME[exchanged.refusal], exchanged.refusal);

    const own = await resolveOwnerSponsor(tenantDb(ctx), ctx.tenantId, ctx.userId, client.client.entraTenantId);
    if (!own.ok) return recordFailure(ctx, server.id, SPONSOR_OUTCOME[own.reason], own.reason);
    if (own.sponsorObjectId.toLowerCase() !== exchanged.objectId) {
        return recordFailure(ctx, server.id, 'not_your_account', 'ACCOUNT_IS_NOT_THE_REVIEWERS');
    }

    let read;
    try {
        read = await listTools({ url: server.url, authorization: `Bearer ${exchanged.accessToken}` });
    } catch (err) {
        // Named, never quoted: Microsoft's text is not ours to show or log.
        return recordFailure(ctx, server.id, 'server_unreachable', err instanceof Error ? err.name : 'non-Error thrown');
    }

    const readAt = new Date(now());
    const expiresAt = new Date(readAt.getTime() + WORK_IQ_TOOL_LIST_TTL_MS);
    const kept = read.tools.slice(0, MAX_KEPT_TOOLS);
    const truncated = read.truncated || read.tools.length > kept.length;
    await runInTenantContext(ctx, async (db) => {
        const data = {
            readByUserId: ctx.userId,
            toolsJson: JSON.stringify(kept),
            advertised: read.tools.length,
            truncated,
            refusedNames: read.refusedNames,
            readAt,
            expiresAt,
        };
        const row = await db.agent365WorkIqToolCatalogue.upsert({
            where: { tenantId_connectionId: { tenantId: ctx.tenantId, connectionId: server.id } },
            create: { tenantId: ctx.tenantId, connectionId: server.id, ...data },
            update: data,
            select: { id: true },
        });
        await logEvent(db, ctx, {
            action: 'AGENT365_WORK_IQ_TOOLS_READ',
            entityType: 'Agent365WorkIqToolCatalogue',
            entityId: row.id,
            details: 'Read Work IQ\'s tools with a Microsoft sign-in, to review them',
            detailsJson: {
                category: 'custom',
                entityName: 'Agent365WorkIqToolCatalogue',
                operation: 'work_iq_tools_read',
                after: {
                    connectionId: server.id,
                    advertised: read.tools.length,
                    truncated,
                    refusedNames: read.refusedNames,
                    expiresAt: expiresAt.toISOString(),
                },
            },
        });
    });
    return 'tools_read';
}

async function recordFailure(
    ctx: RequestContext,
    connectionId: string,
    outcome: WorkIqToolReviewOutcome,
    code: string,
): Promise<WorkIqToolReviewOutcome> {
    // Both values are closed codes or error class names of ours; nothing
    // Microsoft wrote and no token reaches the row.
    await runInTenantContext(ctx, (db) =>
        logEvent(db, ctx, {
            action: 'AGENT365_WORK_IQ_TOOLS_READ_FAILED',
            entityType: 'IntegrationConnection',
            entityId: connectionId,
            details: 'Reading Work IQ\'s tools with a Microsoft sign-in failed',
            detailsJson: {
                category: 'custom',
                entityName: 'IntegrationConnection',
                operation: 'work_iq_tools_read_failed',
                after: { outcome, code },
            },
        }),
    );
    return outcome;
}

/**
 * The tool list a reviewer read for this Work IQ server, while it may still
 * be pinned from; null when there is none or it has expired. An entry whose
 * stored list does not parse reads as none.
 */
export async function readWorkIqToolList(
    ctx: RequestContext,
    connectionId: string,
    now: Date = new Date(),
): Promise<WorkIqToolList | null> {
    const row = await runInTenantContext(ctx, (db) =>
        db.agent365WorkIqToolCatalogue.findFirst({
            where: { tenantId: ctx.tenantId, connectionId, expiresAt: { gt: now } },
            select: { toolsJson: true, advertised: true, truncated: true, refusedNames: true, readAt: true, expiresAt: true },
        }),
    );
    if (!row) return null;
    let tools: unknown;
    try {
        tools = JSON.parse(row.toolsJson);
    } catch {
        logger.warn('work iq tool list unreadable', { component: 'work-iq-tool-review', connectionId });
        return null;
    }
    if (!Array.isArray(tools)) return null;
    return {
        tools: tools as McpToolDescriptor[],
        advertised: row.advertised,
        truncated: row.truncated,
        refusedNames: row.refusedNames,
        readAt: row.readAt,
        expiresAt: row.expiresAt,
    };
}

/** The `data-lifecycle` sweep: every expired kept list, in every tenant. */
export async function deleteExpiredWorkIqToolLists(now: Date = new Date()): Promise<number> {
    const { count } = await runInGlobalContext((db) =>
        db.agent365WorkIqToolCatalogue.deleteMany({ where: { expiresAt: { lte: now } } }),
    );
    return count;
}
