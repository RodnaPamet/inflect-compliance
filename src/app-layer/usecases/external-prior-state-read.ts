/**
 * Which READ tells us what a WRITE is about to replace (#2861).
 *
 * Owner decision, 2026-09-28. MCP has no generic "read the thing this write will
 * change", so decision 2 — read prior state first, refuse the write if it cannot
 * be read — needs somebody to say which read corresponds to which write. An OWNER
 * nominates one of the same server's read tools; it is called with the write's own
 * arguments immediately before the write goes out, and its result becomes
 * `ExternalWriteJournal.priorStateJson`.
 *
 * A write with no pairing is REFUSED. That refusal is the deliverable, not a gap:
 * it names something an operator can fix, rather than dispatching blind.
 *
 * ## Where the authorization lives
 *
 * OWNER-only, at the ROUTE, via `requirePermission('admin.tenant_lifecycle')` —
 * the same key as the rung itself, because deciding what gets called against a
 * customer's system immediately before it is changed is authority of that class.
 * Not repeated here as an `assertCanAdmin`: a second, weaker gate inside the
 * usecase is how a route ends up looking protected while granting more than it
 * said.
 *
 * `getPriorStateRead` is the exception and deliberately ungated — it is read by
 * the DISPATCH, which runs as an agent and holds no admin permission. It returns
 * one row of tenant-scoped configuration and nothing else.
 */
import { badRequest, notFound } from '@/lib/errors/types';
import { runInTenantContext } from '@/lib/db-context';
import { logger } from '@/lib/observability/logger';
import { parseExternalToolName } from '@/lib/mcp/external-tool-name';

import type { RequestContext } from '../types';
import { logEvent } from '../events/audit';
import { listExternalMcpTools } from './external-mcp-tools';
import { escapeLike } from '@/lib/db/like-text';

export interface PriorStateReadPairing {
    readonly writeToolName: string;
    readonly readToolName: string;
}

/**
 * The pairing for one write tool, or null.
 *
 * UNGATED, because the dispatch calls it as the agent. A missing row is a refusal
 * at the call site, not here — this function answers "is there a pairing", and
 * conflating that with "may this run" would put the refusal in two places.
 */
export async function getPriorStateRead(
    ctx: RequestContext,
    writeToolName: string,
): Promise<PriorStateReadPairing | null> {
    const row = await runInTenantContext(ctx, (db) =>
        db.externalToolPriorStateRead.findFirst({
            where: { tenantId: ctx.tenantId, writeToolName },
            select: { writeToolName: true, readToolName: true },
        }),
    );
    return row ?? null;
}

/** Every pairing on one connection, for the operator surface. */
export async function listPriorStateReads(
    ctx: RequestContext,
    connectionId: string,
): Promise<PriorStateReadPairing[]> {
    return runInTenantContext(ctx, (db) =>
        db.externalToolPriorStateRead.findMany({
            where: { tenantId: ctx.tenantId, writeToolName: { startsWith: escapeLike(`mcp__${connectionId}__`) } },
            orderBy: { writeToolName: 'asc' },
            select: { writeToolName: true, readToolName: true },
        }),
    );
}

/**
 * Refuse a tool name that is not on the connection the caller is acting on
 * (#5303). The operator surface is per connection — its URL names one — and a
 * request on connection A's URL that names connection B's tool would set or
 * remove B's pairing through A's page.
 */
function assertOnConnection(connectionId: string | undefined, ...toolNames: string[]): void {
    if (connectionId === undefined) return;
    for (const name of toolNames) {
        if (parseExternalToolName(name)?.connectionId !== connectionId) {
            throw badRequest(`"${name}" is not a tool of this connection`);
        }
    }
}

/**
 * Nominate the read that runs before a write.
 *
 * Four things are checked, and none of them is expressible as a database
 * constraint — which is why they are here rather than in the migration.
 * `connectionId`, when given (the route always gives the one in its URL),
 * must be the connection both tools are on.
 */
export async function setPriorStateRead(
    ctx: RequestContext,
    input: PriorStateReadPairing,
    connectionId?: string,
): Promise<PriorStateReadPairing> {
    const write = parseExternalToolName(input.writeToolName);
    const read = parseExternalToolName(input.readToolName);

    // 1. Both must be EXTERNAL tools. A built-in has no connection and no far end,
    //    so pairing one here would configure a call that cannot be made.
    if (!write || !read) {
        throw badRequest('Both tools must be external MCP tools (mcp__<connectionId>__<tool>)');
    }
    assertOnConnection(connectionId, input.writeToolName, input.readToolName);

    // 2. The SAME connection. A read on a different server tells us the prior
    //    state of a different system — which is not merely useless, it is a
    //    plausible-looking record of the wrong thing, and the journal presents it
    //    as authoritative.
    if (write.connectionId !== read.connectionId) {
        throw badRequest(
            'The prior-state read must be on the same connection as the write it precedes',
        );
    }

    // 3 and 4 need what the SERVER declares, which only the catalogue has. This
    // is a network call inside a setter, and it is the right trade: the same
    // round trip the "Test connection" button makes, spent once at configuration
    // time so the dispatch never has to wonder.
    //
    // `listExternalMcpTools` carries its own `assertCanAdmin`, which is a NARROWER
    // gate than the route's `admin.tenant_lifecycle` rather than a duplicate of
    // it — an ADMIN reaching this line has already been refused upstream.
    const catalogue = await listExternalMcpTools(ctx, write.connectionId);
    const byName = new Map(catalogue.tools.map((t) => [t.toolName, t]));
    const writeTool = byName.get(input.writeToolName);
    const readTool = byName.get(input.readToolName);

    if (!writeTool || !readTool) {
        throw notFound('The server does not advertise both of those tools');
    }

    // 3. The write must actually be a write. Pairing a prior-state read to a tool
    //    that never writes is harmless at dispatch and misleading on the surface:
    //    it implies a governed write path where there is none.
    if (!writeTool.declaresWrite) {
        throw badRequest(
            `"${writeTool.advertisedName}" is declared read-only, so it has no prior state to capture`,
        );
    }

    // 4. The read must actually be a read. This is the one that matters: pairing
    //    a WRITE as the prior-state read would send TWO writes per dispatch, the
    //    first of them unjournalled and unasked-for.
    if (readTool.declaresWrite) {
        throw badRequest(
            `"${readTool.advertisedName}" is not declared read-only. The prior-state read runs `
                + 'before every write to this tool, so nominating something that writes would send '
                + 'two changes per call — the first of them unrecorded.',
        );
    }

    await runInTenantContext(ctx, async (db) => {
        await db.externalToolPriorStateRead.upsert({
            where: {
                tenantId_writeToolName: {
                    tenantId: ctx.tenantId,
                    writeToolName: input.writeToolName,
                },
            },
            create: {
                tenantId: ctx.tenantId,
                writeToolName: input.writeToolName,
                readToolName: input.readToolName,
                approvedByUserId: ctx.userId ?? null,
            },
            update: { readToolName: input.readToolName, approvedByUserId: ctx.userId ?? null },
        });
        await logEvent(db, ctx, {
            action: 'EXTERNAL_PRIOR_STATE_READ_SET',
            entityType: 'IntegrationConnection',
            entityId: write.connectionId,
            details: `Prior-state read for "${writeTool.advertisedName}": ${readTool.advertisedName}`,
            detailsJson: {
                // `access`, not `configuration`: this decides what is called
                // against a customer's system immediately before it is changed.
                category: 'access',
                operation: 'grant',
                summary: `Prior-state read set for ${writeTool.advertisedName}`,
            },
            metadata: { writeToolName: input.writeToolName, readToolName: input.readToolName },
        });
    });

    logger.info('external prior-state read set', {
        component: 'external-prior-state-read',
        tenantId: ctx.tenantId,
        connectionId: write.connectionId,
        writeTool: writeTool.advertisedName,
        readTool: readTool.advertisedName,
    });

    return { writeToolName: input.writeToolName, readToolName: input.readToolName };
}

/**
 * Remove a pairing, and say how many rows went (0 or 1).
 *
 * Which makes the write undispatchable again — a narrowing, so it is never gated
 * on anything the setter has to satisfy. An operator withdrawing an authority
 * must not be told to wait or to prove something first. The count is returned
 * so the caller can tell the operator when nothing was removed (#5303), rather
 * than report a withdrawal that did not happen. `connectionId`, when given, must
 * be the write's connection.
 */
export async function clearPriorStateRead(
    ctx: RequestContext,
    writeToolName: string,
    connectionId?: string,
): Promise<number> {
    assertOnConnection(connectionId, writeToolName);
    const res = await runInTenantContext(ctx, async (db) => {
        const removed = await db.externalToolPriorStateRead.deleteMany({
            where: { tenantId: ctx.tenantId, writeToolName },
        });
        // AUDITED, like the set (#3672). This wrote no row, so a removed pairing
        // had no entry to cite: the integration passport's PAIRING_REMOVED
        // finding could say only that nothing recorded the change, and "each
        // change is audited" was true of half of them. Only when a row went —
        // a clear that removed nothing changed nothing.
        if (removed.count > 0) {
            await logEvent(db, ctx, {
                action: 'EXTERNAL_PRIOR_STATE_READ_CLEARED',
                entityType: 'IntegrationConnection',
                // The connection, as the set records it, so one entity's
                // history holds both halves.
                entityId: parseExternalToolName(writeToolName)?.connectionId ?? writeToolName,
                details: `Prior-state read cleared for "${writeToolName}"`,
                detailsJson: {
                    category: 'access',
                    operation: 'revoke',
                    summary: `Prior-state read cleared for ${writeToolName}`,
                },
                metadata: { writeToolName },
            });
        }
        return removed;
    });
    if (res.count === 0) {
        // Counted, not assumed: an RLS-filtered delete removes zero rows and
        // SUCCEEDS, so a caller that trusted the call would believe it had
        // withdrawn something that is still there.
        logger.warn('external prior-state read: nothing to clear', {
            component: 'external-prior-state-read',
            tenantId: ctx.tenantId,
            writeToolName,
        });
    }
    return res.count;
}
