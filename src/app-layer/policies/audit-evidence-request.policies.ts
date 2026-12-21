/**
 * The evidence-request policies (auditor step 9, #6038). The rules are the
 * pure functions in `src/lib/audit-evidence-requests/rules.ts`, which a page
 * reads too; these throw on them.
 *
 * A refusal about WHO acts writes a hash-chained `AUTHZ_DENIED` row before it
 * throws; a refusal about WHEN (status, read-only audit) does not, because the
 * person may act once the request moves. Each error is built where it is
 * thrown, with its sentence written out, so the error dictionary sees every one.
 */
import { appendAuditEntry } from '@/lib/audit';
import { ConflictError, badRequest, forbidden } from '@/lib/errors/types';
import { mayDoAuditFieldwork } from '@/lib/audit-fieldwork';
import {
    editRefusal,
    linkRefusal,
    restrictionRefusal,
    transitionRefusal,
    type EvidenceRequestFacts,
    type EvidenceRequestRefusal,
    type EvidenceRequestTransition,
} from '@/lib/audit-evidence-requests/rules';
import type { RequestContext } from '../types';

async function recordDenial(ctx: RequestContext, entityId: string, reason: string): Promise<void> {
    await appendAuditEntry({
        tenantId: ctx.tenantId,
        userId: ctx.userId,
        actorType: ctx.actorType ?? 'USER',
        entity: 'AuditEvidenceRequest',
        entityId,
        action: 'AUTHZ_DENIED',
        requestId: ctx.requestId,
        detailsJson: { category: 'access', event: 'authz_denied', reason },
        metadataJson: { role: ctx.role, reason },
    }).catch(() => undefined);
}

/** Reading any request takes `audits.view`. */
export function assertCanReadEvidenceRequests(ctx: RequestContext): void {
    if (ctx.appPermissions?.audits?.view !== true) {
        throw forbidden('You do not have permission to view audits.', { reason: 'NO_AUDIT_VIEW' });
    }
}

/** Creating a request, or importing them, is fieldwork. */
export async function assertCanCreateEvidenceRequest(ctx: RequestContext, auditId: string): Promise<void> {
    assertCanReadEvidenceRequests(ctx);
    if (!mayDoAuditFieldwork(ctx)) {
        await recordDenial(ctx, auditId, 'NOT_FIELDWORK');
        throw forbidden('Only someone doing fieldwork on audits can request evidence.', { reason: 'NOT_FIELDWORK' });
    }
}

/**
 * The firm's notes on a request (Infleqt Audit 4Ue, decisions 116-119) are
 * read and written by someone doing audit fieldwork who may see audits; a
 * Client, an External auditor and a member without fieldwork never reach
 * them. A refusal of somebody who may see audits is recorded.
 */
export async function assertCanUseRequestNotes(ctx: RequestContext, requestId: string): Promise<void> {
    assertCanReadEvidenceRequests(ctx);
    if (!mayDoAuditFieldwork(ctx)) {
        await recordDenial(ctx, requestId, 'NOT_FIELDWORK');
        throw forbidden('Only someone doing fieldwork on audits can see the firm’s notes.', { reason: 'NOT_FIELDWORK' });
    }
}

/**
 * The firm's tags on a request (Infleqt Audit 4Uh, decision 130): put on and
 * taken off by anybody doing audit fieldwork, at any status of the request.
 */
export async function assertCanTagEvidenceRequests(ctx: RequestContext, requestId: string): Promise<void> {
    assertCanReadEvidenceRequests(ctx);
    if (!mayDoAuditFieldwork(ctx)) {
        await recordDenial(ctx, requestId, 'NOT_FIELDWORK');
        throw forbidden('Only someone doing fieldwork on audits can tag evidence requests.', { reason: 'NOT_FIELDWORK' });
    }
}

/** Only a note's author changes or deletes it. */
export async function assertNoteAuthor(ctx: RequestContext, requestId: string, authorUserId: string): Promise<void> {
    if (!ctx.userId || ctx.userId !== authorUserId) {
        await recordDenial(ctx, requestId, 'NOT_NOTE_AUTHOR');
        throw forbidden('Only the person who wrote a note can change or delete it.', { reason: 'NOT_NOTE_AUTHOR' });
    }
}

async function throwRefusal(ctx: RequestContext, requestId: string, refusal: EvidenceRequestRefusal): Promise<never> {
    switch (refusal) {
        case 'AUDIT_READ_ONLY':
            throw new ConflictError('This audit is completed or cancelled, so its evidence requests can no longer change.', { reason: refusal });
        case 'WRONG_STATUS':
            throw new ConflictError('This evidence request is not in a state that allows that.', { reason: refusal });
        case 'REASON_REQUIRED':
            throw badRequest('Give a reason when returning or reopening an evidence request.', { reason: refusal });
        case 'NOT_A_REQUESTER':
            await recordDenial(ctx, requestId, refusal);
            throw forbidden('Only a requester on this evidence request can do that.', { reason: refusal });
        case 'NOT_A_REQUESTEE':
            await recordDenial(ctx, requestId, refusal);
            throw forbidden('Only someone this evidence request was sent to can do that.', { reason: refusal });
        case 'ACCEPTOR_IS_SUBMITTER':
            await recordDenial(ctx, requestId, refusal);
            throw forbidden('A response cannot be accepted by the person who submitted it.', { reason: refusal });
    }
    // Every refusal is handled above; `tsc` fails here if one is added and not.
    const unhandled: never = refusal;
    return unhandled;
}

function viewerOf(ctx: RequestContext) {
    return { userId: ctx.userId, permissions: ctx.permissions, appPermissions: ctx.appPermissions };
}

export async function assertCanTransitionEvidenceRequest(
    ctx: RequestContext,
    requestId: string,
    facts: EvidenceRequestFacts,
    transition: EvidenceRequestTransition,
    reason?: string | null,
): Promise<void> {
    const refusal = transitionRefusal(viewerOf(ctx), facts, transition, reason);
    if (refusal) await throwRefusal(ctx, requestId, refusal);
}

export async function assertCanEditEvidenceRequest(ctx: RequestContext, requestId: string, facts: EvidenceRequestFacts): Promise<void> {
    const refusal = editRefusal(viewerOf(ctx), facts);
    if (refusal) await throwRefusal(ctx, requestId, refusal);
}

/**
 * The firm's restrictions on the client (Infleqt Audit 4Ul, decision 151):
 * whoever may edit the request, at any status before it is accepted.
 */
export async function assertCanSetEvidenceRequestRestrictions(
    ctx: RequestContext,
    requestId: string,
    facts: EvidenceRequestFacts,
): Promise<void> {
    const refusal = restrictionRefusal(viewerOf(ctx), facts);
    if (refusal) await throwRefusal(ctx, requestId, refusal);
}

export async function assertCanLinkEvidence(ctx: RequestContext, requestId: string, facts: EvidenceRequestFacts): Promise<void> {
    const refusal = linkRefusal(viewerOf(ctx), facts);
    if (refusal) await throwRefusal(ctx, requestId, refusal);
}

/**
 * Linking related requests (Infleqt Audit 4Uo, decisions 160-163): anybody
 * doing audit fieldwork, at any status of either request. A refusal of
 * somebody who may see audits is recorded.
 */
export function mayRelateEvidenceRequests(ctx: RequestContext): boolean {
    return ctx.appPermissions?.audits?.view === true && mayDoAuditFieldwork(ctx);
}

export async function assertCanRelateEvidenceRequests(ctx: RequestContext, requestId: string): Promise<void> {
    assertCanReadEvidenceRequests(ctx);
    if (!mayDoAuditFieldwork(ctx)) {
        await recordDenial(ctx, requestId, 'NOT_FIELDWORK');
        throw forbidden('Only someone doing fieldwork on audits can link related evidence requests.', { reason: 'NOT_FIELDWORK' });
    }
}
