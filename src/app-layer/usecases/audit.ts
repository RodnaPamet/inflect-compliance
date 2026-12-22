import { RequestContext } from '../types';
import { AuditRepository } from '../repositories/AuditRepository';
import { assertCanReadAudits, assertCanWriteAudits } from '../policies/audit.policies';
import { canReadFindings } from '../policies/finding.policies';
import { assertCanDoAuditFieldwork } from '../policies/audit-fieldwork.policies';
import { logEvent } from '../events/audit';
import { notFound, badRequest, ConflictError } from '@/lib/errors/types';
import { auditWriteRefusal, type AuditReadOnlyReason } from '@/lib/audit-lifecycle';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { sanitizePlainText } from '@/lib/security/sanitize';
import type { AuditStatus } from '@prisma/client';
import { z } from 'zod';
import { CreateAuditSchema, UpdateAuditSchema } from '@/lib/schemas';
import { createFinding } from './finding';
import { createChecklistFailureTask } from './task';
import { countChecklistItemThreads } from './comments';

// Epic D.2 — preserve the three-state contract on update paths.
function sanitizeOptional(v: string | null | undefined): string | null | undefined {
    if (v === undefined) return undefined;
    if (v === null) return null;
    return sanitizePlainText(v);
}

// feat/audit-cycle-unify — provenance tag so a FAIL-raised finding is
// idempotent: the (sourceKind, sourceRef=checklistItemId) pair lets a
// FAIL → PASS → FAIL toggle reconcile to a single finding instead of
// spawning a duplicate on every re-transition.
const CHECKLIST_FINDING_SOURCE = 'AUDIT_CHECKLIST';

/**
 * feat/audit-cycle-unify — cascade a checklist item transitioning to
 * FAIL into a real connected lifecycle: a `Finding` (via the canonical
 * `createFinding` usecase) plus a remediation `Task` (via `createChecklistFailureTask`).
 *
 * Idempotency is critical: a FAIL → PASS → FAIL toggle must NOT spawn a
 * second finding. We guard on the existing
 * (sourceKind='AUDIT_CHECKLIST', sourceRef=itemId) finding before
 * creating. `createFinding` / `createChecklistFailureTask` open their own nested tenant
 * transactions (same pattern as control/test-plans.ts's FAIL → task cascade);
 * `db` here is only used for the pre-flight idempotency read.
 */
async function cascadeChecklistFailure(
    db: PrismaTx,
    ctx: RequestContext,
    params: { auditId: string; checklistItemId: string; prompt: string; notes: string | null | undefined },
): Promise<void> {
    const existing = await db.finding.findFirst({
        where: {
            tenantId: ctx.tenantId,
            sourceKind: CHECKLIST_FINDING_SOURCE,
            sourceRef: params.checklistItemId,
            deletedAt: null,
        },
        select: { id: true },
    });
    // Already materialised for this checklist item — a re-FAIL is a no-op.
    if (existing) return;

    // Truncate the prompt sensibly for the finding/task title.
    const shortPrompt = params.prompt.length > 120 ? `${params.prompt.slice(0, 117)}…` : params.prompt;
    const description = (params.notes && params.notes.trim())
        ? params.notes
        : `Audit checklist item failed: ${params.prompt}`;

    const finding = await createFinding(ctx, {
        auditId: params.auditId,
        severity: 'MEDIUM',
        type: 'NONCONFORMITY',
        title: shortPrompt,
        description,
        sourceKind: CHECKLIST_FINDING_SOURCE,
        sourceRef: params.checklistItemId,
    });

    // Remediation task — mirrors the vulnerability / control-test FAIL →
    // task pattern. The finding id rides metadataJson (there is no
    // FINDING TaskLinkEntityType). type=AUDIT_FINDING per the lifecycle;
    // validateTypeRelevance defers the control-link requirement to a
    // later status transition, so creation is unblocked here.
    // #6035 — the task's own floor is audit fieldwork, not `tasks.create`: the
    // Auditor role records a Fail and opens this task, and no other.
    await createChecklistFailureTask(ctx, {
        title: `Remediate finding: ${shortPrompt}`,
        description,
        // TP-3 — first-class FK to the Finding (reconciliation closes
        // it when this task terminates). metadataJson.findingId is kept
        // for back-compat with any reader that still consumes it.
        findingId: finding.id,
        metadataJson: {
            findingId: finding.id,
            auditId: params.auditId,
            checklistItemId: params.checklistItemId,
        },
    });
}

export async function listAudits(
    ctx: RequestContext,
    options: { take?: number; auditCycleId?: string } = {},
) {
    assertCanReadAudits(ctx);
    return runInTenantContext(ctx, (db) =>
        AuditRepository.list(db, ctx, options)
    );
}

export async function getAudit(ctx: RequestContext, id: string) {
    assertCanReadAudits(ctx);
    return runInTenantContext(ctx, async (db) => {
        const audit = await AuditRepository.getById(db, ctx, id);
        if (!audit) throw notFound('Audit not found');
        // #6037 — how many discussion threads each checklist item has, for
        // its Comments button. Empty when the reader cannot read them.
        const threads = await countChecklistItemThreads(
            db,
            ctx,
            (audit.checklist ?? []).map((item) => item.id),
        );
        return {
            ...audit,
            // Left out, not empty: an empty list would say the audit found nothing.
            findings: canReadFindings(ctx) ? audit.findings : undefined,
            checklist: (audit.checklist ?? []).map((item) => ({ ...item, commentCount: threads.get(item.id) ?? 0 })),
        };
    });
}

/**
 * `z.infer<typeof CreateAuditSchema>`, not a hand-written twin.
 *
 * This used to re-declare all ten fields inline while `updateAudit` two
 * hundred lines below already derived its parameter from its schema. A
 * hand-written twin drifts from the schema silently and in one direction:
 * the route parses with the schema, so a field the schema accepts but the
 * twin omits becomes a compile error only if someone happens to pass it —
 * and a field the twin declares but the schema strips is simply never
 * populated at runtime, with the types insisting it will be. That four-layer
 * drift is the confirmed failure mode on Assets, Risk and Controls; the fix
 * was already present in this very file, applied to the other half of the pair.
 */
export async function createAudit(ctx: RequestContext, data: z.infer<typeof CreateAuditSchema>) {
    assertCanWriteAudits(ctx);

    return runInTenantContext(ctx, async (db) => {
        // feat/audit-cycle-unify — validate the cycle ref belongs to the
        // tenant (mirrors the finding/task ref-validation pattern). RLS
        // already blocks cross-tenant writes; this turns a silent no-op
        // into a clear 400 and stops an audit pointing at a foreign cycle.
        if (data.auditCycleId) {
            const cycle = await db.auditCycle.findFirst({
                where: { id: data.auditCycleId, tenantId: ctx.tenantId },
                select: { id: true },
            });
            if (!cycle) {
                throw badRequest('INVALID_AUDIT_CYCLE', 'Audit cycle not found or belongs to a different tenant');
            }
        }

        const audit = await AuditRepository.create(db, ctx, {
            auditCycleId: data.auditCycleId || null,
            // Epic D.2 — sanitise free-text before persistence.
            // `auditScope`, `criteria`, `auditors`, `auditees`,
            // `departments` are all encrypted in the manifest and
            // also surface in audit-log details + PDF exports.
            title: sanitizePlainText(data.title),
            auditScope: sanitizeOptional(data.scope),
            criteria: sanitizeOptional(data.criteria),
            schedule: data.schedule ? new Date(data.schedule) : null,
            auditors: sanitizeOptional(data.auditors),
            auditees: sanitizeOptional(data.auditees),
            departments: sanitizeOptional(data.departments),
            // B8 — frameworkKey is plain-text (the Framework.key
            // column itself is plain ASCII) — sanitise to strip any
            // injected HTML / control chars before persistence.
            frameworkKey: data.frameworkKey ? sanitizePlainText(data.frameworkKey) : null,
            status: 'PLANNED',
        });

        if (data.generateChecklist) {
            // The checklist must reflect the audit's SELECTED framework — an
            // OWASP audit gets OWASP clauses, an ISO 27001 audit gets ISO
            // clauses, etc. Derive the items from that framework's requirement
            // set (global catalogue, keyed by `Framework.key`). Only when the
            // audit has no framework (ad-hoc / multi-framework) do we fall
            // back to the tenant's controls so the checklist is never empty.
            let order = 0;

            if (audit.frameworkKey) {
                const framework = await db.framework.findFirst({
                    where: { key: audit.frameworkKey },
                    select: { id: true },
                });
                if (framework) {
                    const requirements = await db.frameworkRequirement.findMany({
                        where: { frameworkId: framework.id, deprecatedAt: null },
                        orderBy: { sortOrder: 'asc' },
                        take: 100,
                        select: { code: true, title: true },
                    });
                    for (const req of requirements) {
                        const label = req.title
                            ? `Verify ${req.code} — ${req.title}: confirm implementation and evidence`
                            : `Verify ${req.code}: confirm implementation and evidence`;
                        await AuditRepository.createChecklistItem(db, ctx, audit.id, label, order++);
                    }
                }
            }

            // Fallback: no framework selected, or the framework had no
            // requirements — seed from the tenant's controls instead.
            if (order === 0) {
                const controls = await db.control.findMany({
                    where: { OR: [{ tenantId: ctx.tenantId }, { tenantId: null }] },
                    take: 20,
                });
                for (const ctrl of controls.slice(0, 15)) {
                    const prompt = `Verify control "${ctrl.name}" (${ctrl.annexId || 'Custom'}): check implementation status and evidence`;
                    await AuditRepository.createChecklistItem(db, ctx, audit.id, prompt, order++);
                }
            }
        }

        await logEvent(db, ctx, {
            action: 'CREATE',
            entityType: 'Audit',
            entityId: audit.id,
            details: `Created audit: ${audit.title}`,
            detailsJson: {
                category: 'entity_lifecycle',
                entityName: 'Audit',
                operation: 'created',
                after: { title: audit.title, status: 'PLANNED', generateChecklist: !!data.generateChecklist },
                summary: `Created audit: ${audit.title}`,
            },
        });

        return audit;
    });
}

/** The sentence for each read-only refusal; the reason rides `details.reason`. */
const READ_ONLY_MESSAGE: Record<AuditReadOnlyReason, string> = {
    AUDIT_COMPLETED_READ_ONLY:
        'This audit is completed and can no longer be changed. Move it back to In Progress to change it.',
    AUDIT_CANCELLED_READ_ONLY: 'This audit is cancelled and can no longer be changed.',
};

/**
 * Whether an update carries anything beyond checklist fieldwork. A field left
 * `undefined` is not being changed; `null` is (it clears the field).
 */
function changesAuditFields(data: z.infer<typeof UpdateAuditSchema>): boolean {
    return Object.entries(data).some(([key, value]) => key !== 'checklistUpdates' && value !== undefined);
}

export async function updateAudit(ctx: RequestContext, id: string, data: z.infer<typeof UpdateAuditSchema>) {
    // #6035 — recording checklist results and notes is audit fieldwork, which
    // the Auditor role does through `audits.fieldwork`. Any other field (the
    // title, the status, the scope, the dates) is still the audit's own write.
    // Either way the audit has to be one the caller may see.
    assertCanReadAudits(ctx);
    if (changesAuditFields(data)) assertCanWriteAudits(ctx);
    else assertCanDoAuditFieldwork(ctx);

    return runInTenantContext(ctx, async (db) => {
        // A COMPLETED audit accepts only the move back to IN_PROGRESS, and a
        // CANCELLED one nothing (#4531, owner decision). Checked FIRST, under
        // a row lock, so no field, checklist result or FAIL cascade reaches a
        // closed audit — including through a concurrent cancel.
        const current = await AuditRepository.lockStatus(db, ctx, id);
        if (!current) throw notFound('Audit not found');
        const refusal = auditWriteRefusal(current.status, data);
        if (refusal) throw new ConflictError(READ_ONLY_MESSAGE[refusal], { reason: refusal });

        // Same tenant-scoping `createAudit` applies: an audit must never point
        // at a cycle it cannot see. `undefined` means "not being changed";
        // an explicit `null` detaches the audit from its cycle, which needs no
        // lookup.
        if (data.auditCycleId) {
            const cycle = await db.auditCycle.findFirst({
                where: { id: data.auditCycleId, tenantId: ctx.tenantId },
                select: { id: true },
            });
            if (!cycle) {
                throw badRequest('INVALID_AUDIT_CYCLE', 'Audit cycle not found or belongs to a different tenant');
            }
        }

        const audit = await AuditRepository.update(db, ctx, id, {
            // Epic D.2 — sanitise on update only when the field is
            // actually being written.
            title: sanitizeOptional(data.title) ?? undefined,
            auditScope: sanitizeOptional(data.scope),
            criteria: sanitizeOptional(data.criteria),

            status: data.status as AuditStatus | undefined,
            auditors: sanitizeOptional(data.auditors),
            auditees: sanitizeOptional(data.auditees),
            departments: sanitizeOptional(data.departments),
            // `schedule` is a DateTime column: '' / null both clear it,
            // undefined leaves it alone.
            schedule:
                data.schedule === undefined
                    ? undefined
                    : data.schedule
                        ? new Date(data.schedule)
                        : null,
            // Plain-text on both sides, but still sanitised — it reaches
            // audit-log details and PDF exports (mirrors createAudit).
            frameworkKey:
                data.frameworkKey === undefined
                    ? undefined
                    : data.frameworkKey
                        ? sanitizePlainText(data.frameworkKey)
                        : null,
            auditCycleId: data.auditCycleId === undefined ? undefined : data.auditCycleId || null,
        });

        if (!audit) throw notFound('Audit not found');

        if (data.checklistUpdates) {
            // feat/audit-cycle-unify — read the PRIOR result of every
            // item being touched so we can detect a genuine transition
            // INTO FAIL (was-not-FAIL → FAIL). A row already FAIL that is
            // re-saved must not re-cascade.
            const itemIds = data.checklistUpdates.map((u) => u.id);
            const priorItems = await db.auditChecklistItem.findMany({
                // Bound to THIS audit: its status is the one judged above, so
                // it says nothing about an item of another audit, which may
                // be closed.
                where: { id: { in: itemIds }, tenantId: ctx.tenantId, auditId: id },
                select: { id: true, prompt: true, result: true, auditId: true },
            });
            const priorMap = new Map(priorItems.map((p) => [p.id, p]));

            for (const item of data.checklistUpdates) {
                const prior = priorMap.get(item.id);
                // An id that is not an item of this audit (another audit's,
                // another tenant's, or none at all) is skipped, never written.
                if (!prior) continue;

                await AuditRepository.updateChecklistItem(db, ctx, item.id, prior.auditId, {
                    // `result` is enum-shaped; do NOT sanitise.
                    result: item.result,
                    // `notes` is encrypted on AuditChecklistItem.notes
                    // and free-text — sanitise per element.
                    notes: typeof item.notes === 'string'
                        ? sanitizePlainText(item.notes)
                        : item.notes,
                });

                // FAIL cascade: only on a real transition INTO FAIL. The
                // finding is stamped with the item's own auditId.
                if (
                    item.result === 'FAIL' &&
                    prior.result !== 'FAIL'
                ) {
                    await cascadeChecklistFailure(db, ctx, {
                        auditId: prior.auditId,
                        checklistItemId: item.id,
                        prompt: prior.prompt,
                        notes: typeof item.notes === 'string' ? sanitizePlainText(item.notes) : item.notes,
                    });
                }
            }
        }

        await logEvent(db, ctx, {
            action: 'UPDATE',
            entityType: 'Audit',
            entityId: id,
            details: JSON.stringify(data),
            detailsJson: {
                category: 'entity_lifecycle',
                entityName: 'Audit',
                operation: 'updated',
                changedFields: Object.keys(data).filter(k => data[k as keyof typeof data] !== undefined),
                summary: 'Audit updated',
            },
        });

        return audit;
    });
}
