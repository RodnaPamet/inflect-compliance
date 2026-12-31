import { RequestContext } from '../types';
import { FindingRepository } from '../repositories/FindingRepository';
import { canReadEvidence } from '../policies/evidence.policies';
import {
    assertCanCreateFinding,
    assertCanUpdateFinding,
    assertFieldworkFindingLeavesClientFields,
    assertCanReadFindings,
} from '../policies/finding.policies';
import { logEvent } from '../events/audit';
import { notFound, badRequest, ConflictError } from '@/lib/errors/types';
import {
    isAuditReadOnly,
    AUDIT_CANCELLED_READ_ONLY,
    AUDIT_COMPLETED_READ_ONLY,
    type AuditReadOnlyReason,
} from '@/lib/audit-lifecycle';
import { runInTenantContext, PrismaTx } from '@/lib/db-context';
import { sanitizePlainText } from '@/lib/security/sanitize';
import type { FindingSeverity, FindingType, FindingStatus } from '@prisma/client';
import { z } from 'zod';
import { UpdateFindingSchema, type CreateFindingInput } from '@/lib/schemas';
import { FINDING_TEXT_FIELDS, isFindingTextFrozen, type FindingTextField } from '@/lib/finding-review';

/**
 * Validate that every referenced entity (assignee, control, compensating
 * control, risks) belongs to the caller's tenant. Throws `badRequest` on
 * any miss — RLS already prevents cross-tenant WRITES, but this turns a
 * silent no-op into a clear 400 and stops a finding pointing at a
 * foreign id. Returns the validated risk-id list (deduped).
 */
async function validateFindingRefs(
    db: PrismaTx,
    ctx: RequestContext,
    refs: {
        assigneeUserId?: string | null;
        controlId?: string | null;
        compensatingControlId?: string | null;
        riskIds?: string[] | undefined;
    },
): Promise<string[]> {
    const { assigneeUserId, controlId, compensatingControlId, riskIds } = refs;

    if (assigneeUserId) {
        const member = await db.tenantMembership.findFirst({
            where: { userId: assigneeUserId, tenantId: ctx.tenantId, status: 'ACTIVE' },
            select: { id: true },
        });
        if (!member) throw badRequest('INVALID_ASSIGNEE', 'Assignee is not an active member of this tenant');
    }

    // Validate both control refs in a single query (no N+1).
    const controlIds = [controlId, compensatingControlId].filter(
        (x): x is string => Boolean(x),
    );
    if (controlIds.length > 0) {
        const found = await db.control.findMany({
            where: { id: { in: [...new Set(controlIds)] }, tenantId: ctx.tenantId },
            select: { id: true },
        });
        const foundIds = new Set(found.map((c) => c.id));
        if (controlId && !foundIds.has(controlId)) {
            throw badRequest('INVALID_CONTROL', 'Linked control not found or belongs to a different tenant');
        }
        if (compensatingControlId && !foundIds.has(compensatingControlId)) {
            throw badRequest(
                'INVALID_COMPENSATING_CONTROL',
                'Compensating control not found or belongs to a different tenant',
            );
        }
    }

    const uniqueRiskIds = riskIds ? [...new Set(riskIds)] : [];
    if (uniqueRiskIds.length > 0) {
        const found = await db.risk.findMany({
            where: { id: { in: uniqueRiskIds }, tenantId: ctx.tenantId },
            select: { id: true },
        });
        if (found.length !== uniqueRiskIds.length) {
            throw badRequest('INVALID_RISK', 'One or more risks not found or belong to a different tenant');
        }
    }
    return uniqueRiskIds;
}

// Epic D.2 — sanitise optional free-text on UPDATE without disturbing
// the three-state contract: undefined → don't touch, null → SET NULL,
// string → sanitise + SET. The shared `sanitizePlainText` helper
// returns '' for null/undefined inputs, which would silently turn an
// "untouched" column into an empty-string write — hence this guard.
function sanitizeOptional(v: string | null | undefined): string | null | undefined {
    if (v === undefined) return undefined;
    if (v === null) return null;
    return sanitizePlainText(v);
}

export async function listFindings(
    ctx: RequestContext,
    options: { take?: number } = {},
    filters: { status?: string } = {},
) {
    assertCanReadFindings(ctx);
    return runInTenantContext(ctx, (db) =>
        FindingRepository.list(db, ctx, { ...options, status: filters.status })
    );
}

export async function getFinding(ctx: RequestContext, id: string) {
    assertCanReadFindings(ctx);
    return runInTenantContext(ctx, async (db) => {
        const finding = await FindingRepository.getById(db, ctx, id);
        if (!finding) throw notFound('Finding not found');
        // #6036 — the review track names people by plain id; the panel shows
        // their names. One bounded read, and a departed person reads as null.
        const personIds = [finding.raisedByUserId, finding.preparedByUserId, finding.reviewedByUserId].filter(
            (v): v is string => typeof v === 'string' && v.length > 0,
        );
        const people = personIds.length
            ? await db.user.findMany({
                  where: { id: { in: [...new Set(personIds)] } },
                  select: { id: true, name: true, email: true },
                  take: 3,
              })
            : [];
        const person = (userId: string | null) => people.find((p) => p.id === userId) ?? null;
        return {
            ...finding,
            evidenceLinks: canReadEvidence(ctx) ? finding.evidenceLinks : [],
            reviewPeople: {
                raisedBy: person(finding.raisedByUserId),
                preparedBy: person(finding.preparedByUserId),
                reviewedBy: person(finding.reviewedByUserId),
            },
        };
    });
}

export async function createFinding(ctx: RequestContext, data: CreateFindingInput) {
    assertCanCreateFinding(ctx);
    assertFieldworkFindingLeavesClientFields(ctx, data);
    return runInTenantContext(ctx, (db) => createFindingInTx(db, ctx, data));
}

/**
 * Inside the caller's transaction: what `createFinding` writes, its references
 * checked, its text sanitised and its audit row. The caller asks the permission
 * (`assertCanCreateFinding`, `assertFieldworkFindingLeavesClientFields`) first;
 * the inventory follow-ups (Infleqt Audit 7f) write their links in the same
 * transaction, so a refused link leaves no finding.
 */
export async function createFindingInTx(db: PrismaTx, ctx: RequestContext, data: CreateFindingInput) {
    const riskIds = await validateFindingRefs(db, ctx, {
        assigneeUserId: data.assigneeUserId,
        controlId: data.controlId,
        compensatingControlId: data.compensatingControlId,
        riskIds: data.riskIds,
    });

    const finding = await FindingRepository.create(db, ctx, {
        auditId: data.auditId || null,
        severity: data.severity as FindingSeverity,
        type: data.type as FindingType,
        // Epic D.2 — sanitise free-text before persistence. Encryption
        // protects confidentiality at rest; sanitisation protects
        // every downstream renderer (UI, PDF, audit-pack, SDK) that
        // reads the row verbatim.
        title: sanitizePlainText(data.title),
        description: data.description ? sanitizePlainText(data.description) : '',
        rootCause: data.rootCause ? sanitizePlainText(data.rootCause) : data.rootCause,
        correctiveAction: data.correctiveAction
            ? sanitizePlainText(data.correctiveAction)
            : data.correctiveAction,
        analysis: data.analysis ? sanitizePlainText(data.analysis) : data.analysis,
        owner: data.owner ? sanitizePlainText(data.owner) : data.owner,
        assigneeUserId: data.assigneeUserId || null,
        controlId: data.controlId || null,
        compensatingControlId: data.compensatingControlId || null,
        dueDate: data.dueDate ? new Date(data.dueDate) : null,
        status: 'OPEN',
        sourceKind: data.sourceKind ?? null,
        sourceRef: data.sourceRef ?? null,
        // #6036 — who raised it, and, for a finding raised in an audit,
        // the audit team's review track, which starts at DRAFT.
        raisedByUserId: ctx.userId,
        reviewState: data.auditId ? 'DRAFT' : null,
    });

    if (riskIds.length > 0) {
        await db.findingRisk.createMany({
            data: riskIds.map((riskId) => ({
                findingId: finding.id,
                riskId,
                tenantId: ctx.tenantId,
            })),
        });
    }

    await logEvent(db, ctx, {
        action: 'CREATE',
        entityType: 'Finding',
        entityId: finding.id,
        details: `Created finding: ${finding.title}`,
        detailsJson: {
            category: 'entity_lifecycle',
            entityName: 'Finding',
            operation: 'created',
            after: { title: finding.title, severity: data.severity, type: data.type },
            summary: `Created finding: ${finding.title}`,
        },
    });

    return finding;
}

const CLOSED_AUDIT_FINDING_MESSAGE: Record<AuditReadOnlyReason, string> = {
    AUDIT_COMPLETED_READ_ONLY:
        'This audit is completed, so a finding cannot be added to it. Move it back to In Progress first.',
    AUDIT_CANCELLED_READ_ONLY: 'This audit is cancelled, so a finding cannot be added to it.',
};

/**
 * `POST /findings`: a person raising a finding directly. Refuses one that names
 * a COMPLETED or CANCELLED audit (#5313 item 29, owner decision 2026-11-15),
 * with a 409 carrying the audit's read-only reason, the rule the audits page
 * already holds (`isAuditReadOnly`).
 *
 * The rule is HERE, not in `createFinding`, on purpose. Other paths raise
 * findings against an audit and must keep working: a shared audit pack's
 * reviewer comment materialised into a finding (`audit-readiness/sharing.ts`),
 * and the checklist-FAIL cascade, which calls `createFinding` from inside
 * `updateAudit`.
 *
 * A plain read, not `AuditRepository.lockStatus`: nothing here writes the
 * audit, and a lock taken in its own transaction would be released before the
 * finding is written anyway. A concurrent close can still land between the
 * read and the insert; the window is the same one the page has.
 */
export async function createFindingFromRequest(ctx: RequestContext, data: CreateFindingInput) {
    assertCanCreateFinding(ctx);
    const auditId = data.auditId || null;
    if (auditId) {
        const audit = await runInTenantContext(ctx, (db) =>
            db.audit.findFirst({ where: { id: auditId, tenantId: ctx.tenantId }, select: { status: true } }),
        );
        if (audit && isAuditReadOnly(audit.status)) {
            const reason: AuditReadOnlyReason = audit.status === 'CANCELLED'
                ? AUDIT_CANCELLED_READ_ONLY
                : AUDIT_COMPLETED_READ_ONLY;
            throw new ConflictError(CLOSED_AUDIT_FINDING_MESSAGE[reason], { reason });
        }
    }
    return createFinding(ctx, data);
}

/**
 * A prepared finding is reviewed as written, and a reviewed one is its cycle's
 * record (#6036): changing its text (title, description, type, severity) is a
 * 409, `FINDING_TEXT_FROZEN`, naming the fields, for every caller. Its
 * remediation fields stay editable.
 */
export function assertTextNotFrozen(
    reviewState: string | null | undefined,
    data: Partial<Record<FindingTextField, unknown>>,
): void {
    if (!isFindingTextFrozen(reviewState)) return;
    const fields = FINDING_TEXT_FIELDS.filter((f) => data[f] !== undefined);
    if (fields.length > 0) {
        throw new ConflictError(
            'This finding has been prepared for review, so its title, description, type and severity can no longer be changed.',
            { reason: 'FINDING_TEXT_FROZEN', fields },
        );
    }
}

export async function updateFinding(ctx: RequestContext, id: string, data: z.infer<typeof UpdateFindingSchema>) {
    assertCanUpdateFinding(ctx);

    return runInTenantContext(ctx, async (db) => {
        const oldFinding = await FindingRepository.getById(db, ctx, id);
        if (!oldFinding) throw notFound('Finding not found');
        assertTextNotFrozen(oldFinding.reviewState, data);

        const riskIds = await validateFindingRefs(db, ctx, {
            assigneeUserId: data.assigneeUserId,
            controlId: data.controlId,
            compensatingControlId: data.compensatingControlId,
            riskIds: data.riskIds,
        });

        const finding = await FindingRepository.update(db, ctx, id, {
            severity: data.severity as FindingSeverity | undefined,
            type: data.type as FindingType | undefined,
            // Epic D.2 — sanitise on update only when the field is
            // actually being written (preserves "don't touch" semantics).
            title: sanitizeOptional(data.title) ?? undefined,
            description: sanitizeOptional(data.description) ?? undefined,
            rootCause: sanitizeOptional(data.rootCause) ?? undefined,
            correctiveAction: sanitizeOptional(data.correctiveAction) ?? undefined,
            // Three-state like the FKs below: `null` CLEARS the analysis. It
            // used to collapse to "untouched", so the register's edit form
            // could not empty a nullable column it had set.
            analysis: sanitizeOptional(data.analysis),
            owner: sanitizeOptional(data.owner) ?? undefined,
            // Three-state for the relation FKs: undefined → don't touch,
            // null → clear, string → set.
            assigneeUserId: data.assigneeUserId === undefined ? undefined : data.assigneeUserId,
            controlId: data.controlId === undefined ? undefined : data.controlId,
            compensatingControlId:
                data.compensatingControlId === undefined ? undefined : data.compensatingControlId,
            // undefined → don't touch, null or '' → clear, string → set. A
            // null used to be dropped, so a due date, once set, could never
            // be removed.
            dueDate:
                data.dueDate === undefined ? undefined : data.dueDate ? new Date(data.dueDate) : null,
            status: data.status as FindingStatus | undefined,
            verificationNotes: sanitizeOptional(data.verificationNotes) ?? undefined,
            verifiedBy: data.status === 'CLOSED' ? ctx.userId : undefined,
            verifiedAt: data.status === 'CLOSED' ? new Date() : undefined,
        });

        if (!finding) throw notFound('Finding not found');

        // Risk links are a full replace when `riskIds` is supplied
        // (undefined = leave untouched).
        if (data.riskIds !== undefined) {
            await db.findingRisk.deleteMany({ where: { findingId: id, tenantId: ctx.tenantId } });
            if (riskIds.length > 0) {
                await db.findingRisk.createMany({
                    data: riskIds.map((riskId) => ({ findingId: id, riskId, tenantId: ctx.tenantId })),
                });
            }
        }

        if (data.status && data.status !== oldFinding.status) {
            await logEvent(db, ctx, {
                action: 'STATUS_CHANGE',
                entityType: 'Finding',
                entityId: id,
                details: `${oldFinding.status} → ${data.status}`,
                detailsJson: {
                    category: 'status_change',
                    entityName: 'Finding',
                    fromStatus: oldFinding.status,
                    toStatus: data.status,
                    reason: data.verificationNotes || undefined,
                },
            });
        } else {
            await logEvent(db, ctx, {
                action: 'UPDATE',
                entityType: 'Finding',
                entityId: id,
                details: `Finding updated`,
                detailsJson: {
                    category: 'entity_lifecycle',
                    entityName: 'Finding',
                    operation: 'updated',
                    changedFields: Object.keys(data).filter(k => data[k as keyof typeof data] !== undefined),
                    after: { title: data.title, severity: data.severity, owner: data.owner },
                    summary: 'Finding updated',
                },
            });
        }

        return finding;
    });
}
