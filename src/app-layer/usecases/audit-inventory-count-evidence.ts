/**
 * THE EVIDENCE OF A TEST COUNT (Infleqt Audit 7b-2): the signed sheet, a photo, a
 * holder's confirmation, attached to the count or to one number of it.
 *
 *   - It is an ordinary Evidence record, added by the evidence upload and under its
 *     own keys. Here it is attached, and taken off again; it is never deleted here.
 *   - What was taken off stays to be seen, with who and when: a confirmation that was
 *     there when somebody reviewed does not go without a trace.
 *   - The same evidence is attached to the same thing once, so sending it again
 *     changes nothing and needs no key of its own.
 *   - It is no part of what a conclusion stands on: a signed sheet scanned a week later
 *     changes no number.
 *
 * A file too large for one request comes in pieces (`INVENTORY_COUNT_EVIDENCE`) and is
 * attached in the transaction that records it, by the same rules.
 *
 * Fieldwork, while the audit is planned or in progress. Audit edition only.
 */
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { ConflictError, forbidden, notFound } from '@/lib/errors/types';
import { NOT_IN_EDITION } from '@/lib/edition/edition';
import { readTenantEdition } from '@/lib/edition/tenant-edition';
import { ATTACHMENTS_PER_COUNT } from '@/lib/audit-inventory/results';
import { isAllowedMime } from '@/lib/storage';
import { assertCanRecordInventory } from '../policies/audit-inventory.policies';
import { assertCanReadEvidence } from '../policies/evidence.policies';
import { AuditInventoryCountRepository } from '../repositories/AuditInventoryCountRepository';
import { AuditInventoryJudgementRepository } from '../repositories/AuditInventoryJudgementRepository';
import { logEvent } from '../events/audit';
import { readResults, type CountResultsView } from '../services/audit-inventory-count-results';
import { afterEvidenceRecorded } from '../services/evidence-file-recorded';
import { holdCount } from '../services/audit-inventory-hold';
import { detailsOf, targetOf, type UploadPurposeRules, type UploadSubject } from '../services/stored-upload-rules';
import { assertMayUploadEvidence, recordEvidenceFileInTx } from './evidence';
import type { AttachInventoryEvidenceInput } from '../schemas/audit-inventory.schemas';
import { InventoryCountEvidenceDetailsSchema } from '../schemas/stored-upload.schemas';
import type { RequestContext } from '../types';

async function assertInEdition(ctx: RequestContext): Promise<void> {
    if ((await readTenantEdition({ tenantId: ctx.tenantId })) !== 'AUDIT') {
        throw forbidden(NOT_IN_EDITION, { reason: NOT_IN_EDITION });
    }
}

type Held = Awaited<ReturnType<typeof holdCount>>;

/** The count takes one more, for all of it or for this number of it. The caller has the turn of its evidence. */
async function assertTakesOneMore(db: PrismaTx, ctx: RequestContext, { count, assertOpen }: Held, entryId: string | null): Promise<void> {
    assertOpen();
    if (entryId !== null && !(await AuditInventoryCountRepository.hasEntry(db, ctx, count.id, entryId))) throw notFound('The number to attach this to was not found');
    if ((await AuditInventoryJudgementRepository.howManyAttachments(db, ctx, count.id)) >= ATTACHMENTS_PER_COUNT) {
        throw new ConflictError(`A count holds up to ${ATTACHMENTS_PER_COUNT} pieces of evidence, those taken off included.`, { reason: 'ATTACHMENTS_MAX', max: ATTACHMENTS_PER_COUNT });
    }
}

async function attachAndLog(db: PrismaTx, ctx: RequestContext, { count }: Held, entryId: string | null, evidenceId: string): Promise<void> {
    await AuditInventoryJudgementRepository.attach(db, ctx, { auditId: count.auditId, countId: count.id, entryId, evidenceId });
    await logEvent(db, ctx, {
        action: 'INVENTORY_EVIDENCE_ATTACHED',
        entityType: 'AuditInventoryCount',
        entityId: count.id,
        detailsJson: { category: 'custom', event: 'inventory_evidence_attached', auditId: count.auditId, evidenceId, entryId },
    });
}

async function holdItsEvidence(db: PrismaTx, ctx: RequestContext, countId: string): Promise<Held> {
    const held = await holdCount(db, ctx, countId);
    await AuditInventoryCountRepository.waitTurn(db, ctx, `evidence:${held.count.id}`);
    return held;
}

export async function attachInventoryEvidence(ctx: RequestContext, countId: string, input: AttachInventoryEvidenceInput): Promise<CountResultsView> {
    assertCanRecordInventory(ctx);
    await assertInEdition(ctx);
    assertCanReadEvidence(ctx);
    const { evidenceId, entryId } = input;
    return runInTenantContext(ctx, async (db) => {
        const held = await holdItsEvidence(db, ctx, countId);
        const { count, assertOpen } = held;
        if (await AuditInventoryJudgementRepository.attachmentOf(db, ctx, count.id, entryId, evidenceId)) return readResults(db, ctx, count);
        assertOpen();
        const evidence = await db.evidence.findFirst({ where: { id: evidenceId, tenantId: ctx.tenantId, deletedAt: null }, select: { id: true } });
        if (!evidence) throw notFound('Evidence not found');
        await assertTakesOneMore(db, ctx, held, entryId);
        await attachAndLog(db, ctx, held, entryId, evidenceId);
        return readResults(db, ctx, count);
    });
}

const entryOf = (subject: UploadSubject) => detailsOf(InventoryCountEvidenceDetailsSchema, subject).entryId ?? null;

/** A file sent in pieces: what adding it as evidence asks for, and what attaching it does. */
export const INVENTORY_COUNT_UPLOAD: UploadPurposeRules = {
    accepts: (file) => isAllowedMime(file.type),
    authorize: async (ctx, subject, surface) => {
        assertCanRecordInventory(ctx);
        await assertInEdition(ctx);
        await assertMayUploadEvidence(ctx, {}, surface);
        await runInTenantContext(ctx, async (db) => assertTakesOneMore(db, ctx, await holdCount(db, ctx, targetOf(subject)), entryOf(subject)));
    },
    record: async (db, ctx, subject, stored) => {
        const held = await holdItsEvidence(db, ctx, targetOf(subject));
        await assertTakesOneMore(db, ctx, held, entryOf(subject));
        const evidence = await recordEvidenceFileInTx(db, ctx, stored, {});
        await attachAndLog(db, ctx, held, entryOf(subject), evidence.id);
        return { recordId: evidence.id, kind: 'CREATED', bytesRedundant: evidence.fileRecord.deduplicated };
    },
    after: (ctx, _subject, { recordId }) => afterEvidenceRecorded(ctx, recordId, false),
};

/** Take evidence off a count. The evidence itself stays. */
export async function detachInventoryEvidence(ctx: RequestContext, countId: string, attachmentId: string): Promise<CountResultsView> {
    assertCanRecordInventory(ctx);
    await assertInEdition(ctx);
    return runInTenantContext(ctx, async (db) => {
        const { count, assertOpen } = await holdCount(db, ctx, countId);
        assertOpen();
        const taken = await AuditInventoryJudgementRepository.takeOff(db, ctx, count.id, attachmentId);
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
