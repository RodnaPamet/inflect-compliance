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
    CLIENT_ITEM_REFUSAL,
    CLIENT_REASSIGN_REFUSAL,
    CLIENT_REFUSAL,
    CLIENT_VISIBLE_STATUSES,
    CLIENT_WHO_REFUSALS,
    clientItemDownloadRefusal,
    clientItemRemovalRefusal,
    clientReassignRefusal,
    clientRefusal,
    type ClientAction,
    type ClientItemFacts,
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

/**
 * The error a refusal throws, after recording a refusal about WHO. Returned,
 * not thrown, so each assert reads `ctx.client` and throws in its own body:
 * that is the shape `route-authorization-graph` recognises as a decision.
 */
async function clientRefusalError(
    ctx: RequestContext,
    requestId: string,
    action: ClientAction,
    refusal: ClientRefusal,
): Promise<Error> {
    if (CLIENT_WHO_REFUSALS.includes(refusal)) await recordDenial(ctx, requestId, action, refusal);
    switch (refusal) {
        case CLIENT_REFUSAL.NOT_VISIBLE:
            return notFound('Evidence request not found');
        case CLIENT_REFUSAL.NOT_ASKED:
            return forbidden('Only someone this evidence request was sent to can do that. Add yourself to it first.', {
                reason: refusal,
            });
        case CLIENT_REFUSAL.NOT_A_MANAGER:
            return forbidden('Only a client manager can add people to an evidence request.', { reason: refusal });
        case CLIENT_REFUSAL.COLLEAGUES_LOCKED:
            return forbidden('The audit firm decides who this evidence request is sent to.', { reason: refusal });
        case CLIENT_REFUSAL.WRONG_STATUS:
            if (action === 'LINK') {
                return new ConflictError('This evidence request takes files and links only while it is open or returned to you.', {
                    reason: refusal,
                });
            }
            return new ConflictError('This evidence request is not in a state that allows that.', { reason: refusal });
        case CLIENT_REFUSAL.AUDIT_READ_ONLY:
            return new ConflictError('This audit is completed or cancelled, so its evidence requests can no longer change.', {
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
    if (!ctx.client) throw await clientRefusalError(ctx, requestId, action, CLIENT_REFUSAL.NOT_VISIBLE);
    const refusal = clientRefusal({ userId: ctx.userId, level: ctx.client.level }, facts, action);
    if (refusal) throw await clientRefusalError(ctx, requestId, action, refusal);
}

/**
 * Throws unless this Client may remove `item` from the request (3b, decision
 * 64): the request's own rule for adding first, then the item's. Removing
 * somebody else's item is a refusal about WHO, and is recorded; an item in the
 * register is a refusal about WHEN, and is not.
 *
 * Changing an item's description (`act: 'DESCRIBE'`, 4Um, decision 153) is
 * held to the same rule: its adder, while the item could still be removed.
 */
export async function assertClientMayRemoveItem(
    ctx: RequestContext,
    requestId: string,
    facts: ClientRequestFacts,
    item: ClientItemFacts,
    act: 'REMOVE' | 'DESCRIBE' = 'REMOVE',
): Promise<void> {
    if (!ctx.client) throw await clientRefusalError(ctx, requestId, 'LINK', CLIENT_REFUSAL.NOT_VISIBLE);
    const refusal = clientItemRemovalRefusal({ userId: ctx.userId, level: ctx.client.level }, facts, item);
    switch (refusal) {
        case null:
            return;
        case CLIENT_ITEM_REFUSAL.NOT_YOURS:
            await recordDenial(ctx, requestId, 'LINK', refusal);
            if (act === 'DESCRIBE') {
                throw forbidden('Only the person who added an item can change its description.', { reason: refusal });
            }
            throw forbidden('Only the person who added an item can remove it.', { reason: refusal });
        case CLIENT_ITEM_REFUSAL.PROMOTED:
            if (act === 'DESCRIBE') {
                throw new ConflictError('This item was accepted into the evidence register and its description can no longer be changed.', {
                    reason: refusal,
                });
            }
            throw new ConflictError('This item was accepted into the evidence register and can no longer be removed.', {
                reason: refusal,
            });
        case CLIENT_ITEM_REFUSAL.DOWNLOAD_RESTRICTED:
            // A download's refusal; a removal never answers it.
            throw notFound('Item not found');
        default:
            throw await clientRefusalError(ctx, requestId, 'LINK', refusal);
    }
}

/**
 * Throws unless this Client may download the file of `item` on the request
 * (4Ul, decision 149): it reads the request, and the firm has not kept the
 * request's files to their uploaders while the item is somebody else's. That
 * refusal is about WHO, and is recorded.
 */
export async function assertClientMayDownloadItem(
    ctx: RequestContext,
    requestId: string,
    facts: ClientRequestFacts,
    item: Pick<ClientItemFacts, 'addedByUserId'>,
): Promise<void> {
    if (!ctx.client) throw await clientRefusalError(ctx, requestId, 'READ', CLIENT_REFUSAL.NOT_VISIBLE);
    const refusal = clientItemDownloadRefusal({ userId: ctx.userId, level: ctx.client.level }, facts, item);
    switch (refusal) {
        case null:
            return;
        case CLIENT_ITEM_REFUSAL.DOWNLOAD_RESTRICTED:
            await recordDenial(ctx, requestId, 'READ', refusal);
            throw forbidden('On this evidence request you can download only the files you added.', { reason: refusal });
        case CLIENT_ITEM_REFUSAL.NOT_YOURS:
        case CLIENT_ITEM_REFUSAL.PROMOTED:
            // Removal's refusals; a download never answers them.
            throw notFound('File not found');
        default:
            throw await clientRefusalError(ctx, requestId, 'READ', refusal);
    }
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
 * are out with it, except those the firm kept to the people asked (4Ul,
 * decision 148) and not asked of the manager; a contributor, those of them
 * asked of it.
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
            return {
                ...base,
                OR: [{ restrictClientVisibility: false }, { requestees: { some: { userId: viewer.userId } } }],
            };
        case 'CONTRIBUTOR':
            return { ...base, requestees: { some: { userId: viewer.userId } } };
    }
    // An unknown level reads nothing.
    return { id: { in: [] } };
}
