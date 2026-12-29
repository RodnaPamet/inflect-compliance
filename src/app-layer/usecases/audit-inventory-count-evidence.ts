/**
 * THE EVIDENCE OF A TEST COUNT (Infleqt Audit 7b-2): the signed sheet, a photo, a
 * holder's confirmation, attached to the count or to one number of it.
 *
 *   - It is an ordinary Evidence record, added by the evidence upload and under its
 *     own keys. Here it is attached, and taken off again; it is never deleted here.
 *   - The same evidence is attached to the same thing once, so sending it again
 *     changes nothing and needs no key of its own.
 *   - It is no part of what a conclusion stands on: a signed sheet scanned a week later
 *     changes no number.
 *
 * Fieldwork, while the audit is planned or in progress. Audit edition only.
 */
import { runInTenantContext } from '@/lib/db-context';
import { ConflictError, forbidden, notFound } from '@/lib/errors/types';
import { NOT_IN_EDITION } from '@/lib/edition/edition';
import { readTenantEdition } from '@/lib/edition/tenant-edition';
import { ATTACHMENTS_PER_COUNT } from '@/lib/audit-inventory/results';
import { assertCanRecordInventory } from '../policies/audit-inventory.policies';
import { assertCanReadEvidence } from '../policies/evidence.policies';
import { AuditInventoryCountRepository } from '../repositories/AuditInventoryCountRepository';
import { AuditInventoryJudgementRepository } from '../repositories/AuditInventoryJudgementRepository';
import { logEvent } from '../events/audit';
import { readResults, type CountResultsView } from '../services/audit-inventory-count-results';
import { holdCount } from '../services/audit-inventory-hold';
import type { AttachInventoryEvidenceInput } from '../schemas/audit-inventory.schemas';
import type { RequestContext } from '../types';

async function assertInEdition(ctx: RequestContext): Promise<void> {
    if ((await readTenantEdition({ tenantId: ctx.tenantId })) !== 'AUDIT') {
        throw forbidden(NOT_IN_EDITION, { reason: NOT_IN_EDITION });
    }
}

export async function attachInventoryEvidence(ctx: RequestContext, countId: string, input: AttachInventoryEvidenceInput): Promise<CountResultsView> {
    assertCanRecordInventory(ctx);
    await assertInEdition(ctx);
    assertCanReadEvidence(ctx);
    const { evidenceId, entryId } = input;
    return runInTenantContext(ctx, async (db) => {
        const { count, assertOpen } = await holdCount(db, ctx, countId);
        await AuditInventoryCountRepository.waitTurn(db, ctx, `evidence:${count.id}`);
        if (await AuditInventoryJudgementRepository.attachmentOf(db, ctx, count.id, entryId, evidenceId)) return readResults(db, ctx, count);
        assertOpen();
        const evidence = await db.evidence.findFirst({ where: { id: evidenceId, tenantId: ctx.tenantId, deletedAt: null }, select: { id: true } });
        if (!evidence) throw notFound('Evidence not found');
        if (entryId !== null && !(await AuditInventoryCountRepository.hasEntry(db, ctx, count.id, entryId))) throw notFound('The number to attach this to was not found');
        if ((await AuditInventoryJudgementRepository.howManyAttachments(db, ctx, count.id)) >= ATTACHMENTS_PER_COUNT) {
            throw new ConflictError(`A count holds up to ${ATTACHMENTS_PER_COUNT} pieces of evidence.`, { reason: 'ATTACHMENTS_MAX', max: ATTACHMENTS_PER_COUNT });
        }
        await AuditInventoryJudgementRepository.attach(db, ctx, { auditId: count.auditId, countId: count.id, entryId, evidenceId });
        await logEvent(db, ctx, {
            action: 'INVENTORY_EVIDENCE_ATTACHED',
            entityType: 'AuditInventoryCount',
            entityId: count.id,
            detailsJson: { category: 'custom', event: 'inventory_evidence_attached', auditId: count.auditId, evidenceId, entryId },
        });
        return readResults(db, ctx, count);
    });
}

/** Take evidence off a count. The evidence itself stays. */
export async function detachInventoryEvidence(ctx: RequestContext, countId: string, attachmentId: string): Promise<CountResultsView> {
    assertCanRecordInventory(ctx);
    await assertInEdition(ctx);
    return runInTenantContext(ctx, async (db) => {
        const { count, assertOpen } = await holdCount(db, ctx, countId);
        assertOpen();
        const taken = await AuditInventoryJudgementRepository.detach(db, ctx, count.id, attachmentId);
        if (!taken) throw notFound('This evidence is not attached to the count');
        await logEvent(db, ctx, {
            action: 'INVENTORY_EVIDENCE_DETACHED',
            entityType: 'AuditInventoryCount',
            entityId: count.id,
            detailsJson: { category: 'custom', event: 'inventory_evidence_detached', auditId: count.auditId, ...taken },
        });
        return readResults(db, ctx, count);
    });
}
