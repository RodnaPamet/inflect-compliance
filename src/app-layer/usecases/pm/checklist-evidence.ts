/**
 * Evidence of a check result (Islestone module A32d; Islestone's
 * `checklist-evidence.ts` and the evidence half of its `attachment.ts`, sub-phase
 * 4.5b, same licensor; its owner decisions 477 and 539, ADRs 0017 and 0018).
 *
 *   - Whoever reads checklists and sees the record's project reads a result's
 *     files; whoever records results (`pm_checklists.record`), a person, attaches
 *     and removes them.
 *   - Only while the record is Started, its project live and not archived, the
 *     result live and its section open and not signed: asked here under the
 *     record's lock, and held for every writer by the trigger
 *     `check_result_attachment_frozen`. An upload that finishes after that ends as
 *     its parent being gone.
 *   - A check takes files once it has a result; at most
 *     {@link EVIDENCE_PER_CHECK_RESULT} each.
 *   - Evidence names are not searched (Islestone's decision 477).
 *
 * The upload, the check, the gate on a file's bytes and the audit are the items'
 * (`./file-upload.ts`, `./attachment.ts`), not written again.
 */
import { assertActingAsPerson } from '@/app-layer/policies/person-only.policies';
import { assertCanReadChecklists, assertCanRecordChecklists, mayRecordChecklists } from '@/app-layer/policies/pm/checklist';
import { visibleProjects } from '@/app-layer/policies/pm/project-visibility';
import { ChecklistRecordRepository } from '@/app-layer/repositories/pm/ChecklistRecordRepository';
import { FileRepository, onCheckResult } from '@/app-layer/repositories/pm/FileRepository';
import { isPersonContext } from '@/app-layer/request-context-kind';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { ConflictError, notFound } from '@/lib/errors/types';
import { runInPmContext, runInPmReadContext } from '@/lib/pm/db-context';
import type { CheckResultEvidenceData } from '@/lib/pm/files/attachments';

import { attachingIsOpen, attachmentDataOf, removeInTx, uploadersOf, type FileReadScope } from './attachment';
import { assertUploadable, startUploadInTx } from './file-upload';

/** The record is the reader's to see: live, in a project they see. */
async function assertRecordVisible(db: PrismaTx, ctx: RequestContext, recordId: string): Promise<void> {
    if (!(await ChecklistRecordRepository.header(db, ctx, await visibleProjects(ctx, db), recordId))) throw notFound('Checklist record not found');
}

/** The check's live result on a record the caller sees; null while it has none. */
async function resultOf(db: PrismaTx, ctx: RequestContext, recordId: string, checkId: string): Promise<string | null> {
    await assertRecordVisible(db, ctx, recordId);
    return (await ChecklistRecordRepository.liveResultOf(db, ctx, recordId, checkId))?.id ?? null;
}

/** Lock the result's record and refuse, with the record's own reason, when it takes no change of its evidence. */
async function assertEvidenceChanges(db: PrismaTx, ctx: RequestContext, checkResultId: string): Promise<void> {
    const target = await ChecklistRecordRepository.lockEvidenceTarget(db, ctx, checkResultId);
    if (!target || target.removed || !target.projectLive) throw notFound('Check result not found');
    if (target.status === 'COMPLETED') throw new ConflictError('The checklist record is completed.', { reason: 'RECORD_COMPLETED' });
    if (target.status === 'CANCELLED') throw new ConflictError('The checklist record is cancelled.', { reason: 'RECORD_CANCELLED' });
    if (target.projectArchived) throw new ConflictError('The project is archived; unarchive it to change its checklist records.', { reason: 'PROJECT_ARCHIVED' });
    if (target.signed) throw new ConflictError('This section is signed off; its results and evidence no longer change.', { reason: 'SECTION_SIGNED' });
    if (target.waiting) throw new ConflictError('An earlier section waits for its sign-off.', { reason: 'SECTION_NOT_OPEN' });
}

export interface StartEvidenceUploadInput {
    recordId: string;
    checkId: string;
    fileName: string;
    byteCount: bigint;
}

/** A tus creation for a check's result: the row it returns names the upload. */
export async function startEvidenceUpload(ctx: RequestContext, input: StartEvidenceUploadInput, now: Date = new Date()): Promise<{ id: string }> {
    await assertCanRecordChecklists(ctx, input.recordId);
    assertActingAsPerson(ctx, 'Attaching evidence');
    await assertUploadable(input.byteCount);
    return runInPmContext(ctx, async (db) => {
        const checkResultId = await resultOf(db, ctx, input.recordId, input.checkId);
        if (checkResultId === null) throw new ConflictError('Record the result first, then attach its evidence.', { reason: 'RESULT_REQUIRED' });
        // The usage row before the record's, as the file check takes them.
        await FileRepository.lockUsage(db, ctx);
        await assertEvidenceChanges(db, ctx, checkResultId);
        return startUploadInTx(db, ctx, { parent: 'CHECK_RESULT', place: onCheckResult(checkResultId), fileName: input.fileName, byteCount: input.byteCount }, now);
    });
}

/** The result whose uploads one check's routes reach: what `assertOwnUpload` and `finishUpload` compare an upload with. */
export async function evidenceUploadsOf(ctx: RequestContext, recordId: string, checkId: string): Promise<{ checkResultId: string }> {
    await assertCanReadChecklists(ctx, recordId);
    const checkResultId = await runInPmReadContext(ctx, (db) => resultOf(db, ctx, recordId, checkId));
    if (checkResultId === null) throw notFound('Upload not found');
    return { checkResultId };
}

/** A check's evidence, and whether the reader may change it now. */
export async function listCheckResultEvidence(ctx: RequestContext, recordId: string, checkId: string): Promise<CheckResultEvidenceData> {
    await assertCanReadChecklists(ctx, recordId);
    return runInPmReadContext(ctx, async (db) => {
        const checkResultId = await resultOf(db, ctx, recordId, checkId);
        if (checkResultId === null) return { checkResultId, attachments: [], viewer: { attach: false } };
        const rows = await FileRepository.listCheckResultAttachments(db, ctx, checkResultId);
        const names = await uploadersOf(db, ctx, rows);
        const mayChange = mayRecordChecklists(ctx) && isPersonContext(ctx) && (await ChecklistRecordRepository.evidenceTarget(db, ctx, checkResultId))?.writable === true;
        return { checkResultId, attachments: rows.map((r) => attachmentDataOf(ctx, r, names, mayChange)), viewer: { attach: mayChange && (await attachingIsOpen(db, ctx)) } };
    });
}

/** Take one file from a result's evidence (`pm_checklists.record`, a person). */
export async function removeCheckResultEvidence(ctx: RequestContext, recordId: string, checkId: string, attachmentId: string): Promise<{ removed: true }> {
    await assertCanRecordChecklists(ctx, recordId);
    assertActingAsPerson(ctx, 'Removing evidence');
    return runInPmContext(ctx, async (db) => {
        const checkResultId = await resultOf(db, ctx, recordId, checkId);
        if (checkResultId === null) throw notFound('File not found');
        await assertEvidenceChanges(db, ctx, checkResultId);
        const row = await FileRepository.lockAttachment(db, ctx, attachmentId);
        if (!row || row.checkResultId !== checkResultId) throw notFound('File not found');
        return removeInTx(db, ctx, row);
    });
}

/** The files one record's routes read: its results' evidence, a removed result's included, and its filed PDF (A32f), for whoever reads the record. */
export function filesOfChecklistRecord(recordId: string): FileReadScope {
    return {
        assertRead: (ctx) => assertCanReadChecklists(ctx, recordId),
        shows: async (db, ctx, row) => {
            const of = row.checklistRecordId ?? (row.checkResultId === null ? null : await ChecklistRecordRepository.recordOfResult(db, ctx, row.checkResultId));
            if (of !== recordId) return false;
            await assertRecordVisible(db, ctx, recordId);
            return true;
        },
    };
}
