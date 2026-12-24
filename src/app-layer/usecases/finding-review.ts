/**
 * THE AUDIT TEAM'S REVIEW OF A FINDING (#6036, owner decisions 2026-11-30).
 *
 * One auditor prepares a finding raised in an audit; another reviews it,
 * approving it (REVIEWED) or returning it to its preparer (DRAFT) with notes.
 * The remediation `status` is untouched. The rules are the pure functions in
 * `src/lib/finding-review.ts`, which the finding's panel reads too.
 *
 * This file is the only writer of the review columns (`reviewState` after
 * creation, the prepare and review stamps, `reviewNotes`), held by
 * `tests/guards/finding-review-single-write-seam.test.ts`. Every write is a
 * compare-and-set on the row it read, so two reviewers acting at once cannot
 * both succeed, and a preparer or assignee who changed underneath the check
 * fails the write rather than slipping past the segregation rule.
 *
 * Who: the audit fieldwork floor (`canWrite || (canRead && audits.fieldwork)`).
 * The reviewer is never the preparer and never the assignee: each refusal is a
 * 403 with a hash-chained `AUTHZ_DENIED` row, and the CHECK
 * `Finding_reviewer_is_not_preparer` holds the first for every writer.
 */
import type { FindingSeverity, FindingType } from '@prisma/client';
import { z } from 'zod';

import { FindingTextSchema, ReviewFindingSchema } from '@/lib/schemas';

import { runInTenantContext } from '@/lib/db-context';
import { appendAuditEntry } from '@/lib/audit';
import { badRequest, ConflictError, forbidden, notFound } from '@/lib/errors/types';
import { sanitizePlainText } from '@/lib/security/sanitize';
import { holdsAuditFieldworkKey, mayDoAuditFieldwork } from '@/lib/audit-fieldwork';
import {
    FINDING_REVIEW_TRANSITIONS,
    findingReviewRefusal,
    findingTextRefusal,
    type FindingReviewAction,
    type FindingReviewRefusal,
} from '@/lib/finding-review';
import { assertCanReadFindings } from '../policies/finding.policies';
import { logEvent } from '../events/audit';
import type { RequestContext } from '../types';

const reviewSelect = {
    id: true,
    title: true,
    reviewState: true,
    preparedByUserId: true,
    assigneeUserId: true,
    raisedByUserId: true,
    deletedAt: true,
} as const;

/**
 * Record a refusal about WHO acts — a hash-chained `AUTHZ_DENIED` row — and
 * throw the refusal. Every error is built at its call site with its sentence
 * written out, so the error dictionary (`scripts/error-i18n/sources.ts`) sees
 * each one.
 */
async function deny(ctx: RequestContext, findingId: string, reason: string, error: Error): Promise<never> {
    await appendAuditEntry({
        tenantId: ctx.tenantId,
        userId: ctx.userId,
        actorType: ctx.actorType ?? 'USER',
        entity: 'Finding',
        entityId: findingId,
        action: 'AUTHZ_DENIED',
        requestId: ctx.requestId,
        detailsJson: { category: 'access', event: 'authz_denied', reason },
        metadataJson: { role: ctx.role, reason },
    }).catch(() => undefined);
    throw error;
}

async function refuseReview(ctx: RequestContext, findingId: string, refusal: FindingReviewRefusal): Promise<never> {
    const details = { reason: refusal };
    switch (refusal) {
        case 'NO_FIELDWORK':
            return deny(ctx, findingId, refusal, forbidden('You do not have permission to record audit fieldwork.', details));
        case 'REVIEWER_IS_PREPARER':
            return deny(ctx, findingId, refusal, forbidden('The person who prepared a finding cannot review it.', details));
        case 'REVIEWER_IS_ASSIGNEE':
            return deny(ctx, findingId, refusal, forbidden('The person a finding is assigned to cannot review it.', details));
        case 'NOT_ON_REVIEW_TRACK':
            throw new ConflictError('This finding was not raised in an audit, so it has no review to prepare or record.', details);
        case 'WRONG_REVIEW_STATE':
            throw new ConflictError('This finding is not in a state that allows this review step.', details);
    }
}

async function loadFinding(ctx: RequestContext, findingId: string) {
    assertCanReadFindings(ctx);
    const finding = await runInTenantContext(ctx, (db) =>
        db.finding.findFirst({ where: { id: findingId, tenantId: ctx.tenantId }, select: reviewSelect }),
    );
    if (!finding || finding.deletedAt) throw notFound('Finding not found');
    return finding;
}

async function takeReviewStep(
    ctx: RequestContext,
    findingId: string,
    action: FindingReviewAction,
    notes: string | null,
) {
    const finding = await loadFinding(ctx, findingId);
    const refusal = findingReviewRefusal(action, finding, { userId: ctx.userId, mayDoFieldwork: mayDoAuditFieldwork(ctx) });
    if (refusal) return refuseReview(ctx, findingId, refusal);

    const { from, to } = FINDING_REVIEW_TRANSITIONS[action];
    const now = new Date();
    const data =
        action === 'PREPARE'
            ? { reviewState: to, preparedByUserId: ctx.userId, preparedAt: now, reviewNotes: null }
            : action === 'APPROVE'
              ? { reviewState: to, reviewedByUserId: ctx.userId, reviewedAt: now, reviewNotes: notes }
              : { reviewState: to, preparedByUserId: null, preparedAt: null, reviewNotes: notes };

    return runInTenantContext(ctx, async (db) => {
        // Compare-and-set on what was read: the state, the preparer and the
        // assignee the refusal was asked about.
        const claimed = await db.finding.updateMany({
            where: {
                id: findingId,
                tenantId: ctx.tenantId,
                deletedAt: null,
                reviewState: from,
                preparedByUserId: finding.preparedByUserId,
                assigneeUserId: finding.assigneeUserId,
            },
            data,
        });
        if (claimed.count !== 1) {
            throw new ConflictError('This finding changed while you were reviewing it. Reload it and try again.', {
                reason: 'FINDING_REVIEW_CHANGED',
            });
        }
        await logEvent(db, ctx, {
            action: `FINDING_REVIEW_${action}`,
            entityType: 'Finding',
            entityId: findingId,
            details: `Finding review: ${from} → ${to}`,
            detailsJson: {
                category: 'status_change',
                entityName: 'Finding',
                fromStatus: from,
                toStatus: to,
                // Notes are encrypted on the row; the trail records only that
                // there were some.
                hasNotes: Boolean(notes),
            },
        });
        return { id: findingId, reviewState: to };
    });
}

/** DRAFT → PREPARED: the preparer submits the finding for review. */
export function prepareFinding(ctx: RequestContext, findingId: string) {
    return takeReviewStep(ctx, findingId, 'PREPARE', null);
}

/**
 * PREPARED → REVIEWED (approve) or PREPARED → DRAFT (return, with notes the
 * preparer sees). Never by the preparer, never by the assignee.
 */
export async function reviewFinding(ctx: RequestContext, findingId: string, input: z.infer<typeof ReviewFindingSchema>) {
    const notes = input.notes?.trim() ? sanitizePlainText(input.notes.trim()) : null;
    if (input.decision === 'RETURN' && !notes) {
        throw badRequest('A finding returned to its preparer needs review notes saying what to change.', {
            reason: 'RETURN_NEEDS_NOTES',
        });
    }
    return takeReviewStep(ctx, findingId, input.decision, notes);
}

/**
 * A finding's TEXT — title, description, type, severity — and nothing else.
 * A register editor (`canWrite` and `findings.edit`) changes any finding's
 * text; the Auditor, through its fieldwork key, only the text of findings it
 * raised. Neither once the finding is prepared or reviewed.
 */
export async function updateFindingText(ctx: RequestContext, findingId: string, input: z.infer<typeof FindingTextSchema>) {
    const finding = await loadFinding(ctx, findingId);
    const refusal = findingTextRefusal(finding, {
        userId: ctx.userId,
        editsFindings: Boolean(ctx.permissions.canWrite) && ctx.appPermissions?.findings?.edit !== false,
        holdsFieldworkKey: holdsAuditFieldworkKey(ctx),
    });
    if (refusal === 'NO_PERMISSION') {
        return deny(ctx, findingId, refusal, forbidden('You do not have permission to edit findings.', { reason: refusal }));
    }
    if (refusal === 'NOT_FINDING_RAISER') {
        return deny(ctx, findingId, refusal, forbidden('Only the person who raised this finding can change its text.', { reason: refusal }));
    }
    if (refusal === 'FINDING_TEXT_FROZEN') {
        throw new ConflictError(
            'This finding has been prepared for review, so its title, description, type and severity can no longer be changed.',
            { reason: refusal, fields: Object.keys(input) },
        );
    }

    const data = {
        title: input.title === undefined ? undefined : sanitizePlainText(input.title),
        description: input.description === undefined ? undefined : sanitizePlainText(input.description),
        type: input.type as FindingType | undefined,
        severity: input.severity as FindingSeverity | undefined,
    };
    return runInTenantContext(ctx, async (db) => {
        // The state the refusal read: a finding prepared in between is not edited.
        const changed = await db.finding.updateMany({
            where: { id: findingId, tenantId: ctx.tenantId, deletedAt: null, reviewState: finding.reviewState },
            data,
        });
        if (changed.count !== 1) {
            throw new ConflictError('This finding changed while you were editing it. Reload it and try again.', {
                reason: 'FINDING_REVIEW_CHANGED',
            });
        }
        await logEvent(db, ctx, {
            action: 'UPDATE',
            entityType: 'Finding',
            entityId: findingId,
            details: 'Finding text updated',
            detailsJson: {
                category: 'entity_lifecycle',
                entityName: 'Finding',
                operation: 'updated',
                changedFields: Object.keys(input).filter((k) => input[k as keyof typeof input] !== undefined),
                summary: 'Finding text updated',
            },
        });
        return { id: findingId };
    });
}
