/**
 * A Client's scope over evidence requests (Infleqt Audit 2b, #6232): which
 * requests it reads, and whether it may link, submit, comment or add
 * colleagues. The rules are the pure functions in
 * `src/lib/client/scope-rules.ts`; this module throws on them and reads the
 * same visibility rule into a query.
 *
 * Reads ONLY `ctx.client`, which `getClientCtx` loads fresh on every request,
 * and the request's own facts. The role holds no permission key, so this
 * module is the whole of its reach: a context without `ctx.client` reads and
 * does nothing.
 *
 *   `assertClientMay(ctx, requestId, facts, action)` throws when the Client
 *   may not. A request it does not see reads as missing (404), never as
 *   forbidden, so a Client cannot learn that a draft or another person's
 *   request exists. A refusal about WHO acts writes one hash-chained
 *   `AUTHZ_DENIED` row; a refusal about WHEN (status, read-only audit) does
 *   not, because the person may act once the request moves.
 *
 *   `assertClientMayAddColleagues(…)` is the manager's reassignment: the act
 *   check, then the people it adds (only adds; ACTIVE Clients of this
 *   workspace; at most five answer a request).
 *
 *   `clientEvidenceRequestWhere(ctx)` returns the requests the Client sees.
 *   It never returns "everything": without `ctx.client` it matches nothing.
 */
import type { Prisma } from '@prisma/client';
import { appendAuditEntryOrQueue } from '@/lib/audit';
import { ConflictError, badRequest, forbidden, notFound } from '@/lib/errors/types';
import {
    CLIENT_REASSIGN_REFUSAL,
    CLIENT_REFUSAL,
    CLIENT_VISIBLE_STATUSES,
    CLIENT_WHO_REFUSALS,
    clientReassignRefusal,
    clientRefusal,
    type ClientAction,
    type ClientRefusal,
    type ClientRequestFacts,
    type ClientViewer,
} from '@/lib/client/scope-rules';
import type { RequestContext } from '../types';

async function recordDenial(ctx: RequestContext, requestId: string, action: ClientAction, reason: string): Promise<void> {
    await appendAuditEntryOrQueue({
        tenantId: ctx.tenantId,
        userId: ctx.userId,
        actorType: ctx.actorType ?? 'USER',
        entity: 'AuditEvidenceRequest',
        entityId: requestId,
        action: 'AUTHZ_DENIED',
        requestId: ctx.requestId,
        detailsJson: { category: 'access', event: 'authz_denied', gate: 'client_scope', clientAction: action, reason },
        metadataJson: { role: ctx.membershipRole ?? ctx.role, reason },
    }).catch(() => undefined);
}

/** The Client this context speaks for, or null: no `ctx.client` is nobody. */
export function clientViewerOf(ctx: RequestContext): ClientViewer | null {
    return ctx.client ? { userId: ctx.userId, level: ctx.client.level } : null;
}

async function throwClientRefusal(
    ctx: RequestContext,
    requestId: string,
    action: ClientAction,
    refusal: ClientRefusal,
): Promise<never> {
    if (CLIENT_WHO_REFUSALS.includes(refusal)) await recordDenial(ctx, requestId, action, refusal);
    switch (refusal) {
        case CLIENT_REFUSAL.NOT_VISIBLE:
            throw notFound('Evidence request not found');
        case CLIENT_REFUSAL.NOT_ASKED:
            throw forbidden('Only someone this evidence request was sent to can do that. Add yourself to it first.', {
                reason: refusal,
            });
        case CLIENT_REFUSAL.NOT_A_MANAGER:
            throw forbidden('Only a client manager can add people to an evidence request.', { reason: refusal });
        case CLIENT_REFUSAL.WRONG_STATUS:
            throw new ConflictError('This evidence request is not in a state that allows that.', { reason: refusal });
        case CLIENT_REFUSAL.AUDIT_READ_ONLY:
            throw new ConflictError('This audit is completed or cancelled, so its evidence requests can no longer change.', {
                reason: refusal,
            });
    }
    // Every refusal is handled above; `tsc` fails here if one is added and not.
    const unhandled: never = refusal;
    return unhandled;
}

/** Throws unless this Client may take `action` on the request. */
export async function assertClientMay(
    ctx: RequestContext,
    requestId: string,
    facts: ClientRequestFacts,
    action: ClientAction,
): Promise<void> {
    const viewer = clientViewerOf(ctx);
    const refusal = viewer ? clientRefusal(viewer, facts, action) : CLIENT_REFUSAL.NOT_VISIBLE;
    if (refusal) await throwClientRefusal(ctx, requestId, action, refusal);
}

/**
 * Throws unless this Client may add `addIds` to the request. `activeClientIds`
 * are the workspace's ACTIVE Client memberships, read by the caller in its
 * transaction. Returns the ids actually added (those not already on it).
 */
export async function assertClientMayAddColleagues(
    ctx: RequestContext,
    requestId: string,
    facts: ClientRequestFacts,
    addIds: readonly string[],
    activeClientIds: ReadonlySet<string>,
): Promise<string[]> {
    await assertClientMay(ctx, requestId, facts, 'REASSIGN');
    const refusal = clientReassignRefusal(facts.requesteeIds, addIds, activeClientIds);
    switch (refusal) {
        case null:
            break;
        case CLIENT_REASSIGN_REFUSAL.NOTHING_ADDED:
            throw badRequest('Everyone you chose is already on this evidence request.', { reason: refusal });
        case CLIENT_REASSIGN_REFUSAL.NOT_A_COLLEAGUE:
            throw badRequest('You can only add active people from your company to an evidence request.', { reason: refusal });
        case CLIENT_REASSIGN_REFUSAL.TOO_MANY:
            throw badRequest('An evidence request can be sent to at most five people.', { reason: refusal });
        default: {
            const unhandled: never = refusal;
            return unhandled;
        }
    }
    const current = new Set(facts.requesteeIds);
    return [...new Set(addIds)].filter((id) => !current.has(id));
}

/**
 * The evidence requests this Client sees, for a query. Fail-closed: no
 * `ctx.client` matches nothing. A manager sees the company's requests that
 * are out with it; a contributor, those of them asked of it.
 */
export function clientEvidenceRequestWhere(ctx: RequestContext): Prisma.AuditEvidenceRequestWhereInput {
    const viewer = clientViewerOf(ctx);
    if (!viewer) return { id: { in: [] } };
    const base: Prisma.AuditEvidenceRequestWhereInput = {
        tenantId: ctx.tenantId,
        audit: { deletedAt: null },
        status: { in: [...CLIENT_VISIBLE_STATUSES] },
    };
    switch (viewer.level) {
        case 'MANAGER':
            return base;
        case 'CONTRIBUTOR':
            return { ...base, requestees: { some: { userId: viewer.userId } } };
    }
    // An unknown level reads nothing.
    return { id: { in: [] } };
}
