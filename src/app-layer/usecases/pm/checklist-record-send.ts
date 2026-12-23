/**
 * Telling a completed checklist record's people, once (Islestone module A33e;
 * Islestone's `usecases/checklist-record-send.ts`, sub-phase 4.5c, same licensor; its
 * owner decisions 475 and 554), run by the `pm-checklist-record-send` job as the
 * workspace's system user. No PDF library here.
 *
 * **When** (`./checklist-record-pdf-queue.ts` asks): once the malware check of the
 * record's filed PDF has ended for good; at once where the deployment files no
 * PDF; and by the job's own quarter-hour run for whatever was lost, and for a record
 * whose PDF did not come within the window it is made in.
 *
 * **Whom**, resolved now: the record's recipient list, whoever started and completed
 * it and whoever signed a section, each once, while they are ACTIVE members who
 * read the record. No outside address.
 *
 * **What**: a bell, and an email at once unless they chose otherwise, that names the
 * checklist, the record, its project and the counts, never a check, a remark or a
 * person. The PDF is not decided here: the outbox asks for it, and asks again who
 * may read it, when the email leaves (`./checklist-record-email.ts`).
 *
 * **Once a record**: under the record's own advisory lock, the audit entry
 * `CHECKLIST_RECORD_SENT` of counts alone is both the trail's and the memory of it.
 */
import type { CheckResultValue } from '@prisma/client';

import { logEvent } from '@/app-layer/events/audit';
import { resolveListRecipients } from '@/app-layer/notifications/pm/recipient-list';
import { ChecklistRecordRepository } from '@/app-layer/repositories/pm/ChecklistRecordRepository';
import { FileRepository } from '@/app-layer/repositories/pm/FileRepository';
import { PmMemberRepository } from '@/app-layer/repositories/pm/PmMemberRepository';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { logger } from '@/lib/observability/logger';
import { runInPmContext, runInPmReadContext } from '@/lib/pm/db-context';

import { tellRecordCompleted, type CompletedRecordNotice } from './bells';
import { PDF_UNFILED_AFTER_MS, PDF_WINDOW_MS, recordPdfsAreFiled } from './checklist-record-pdf-queue';

/** How far back past the PDF's window a record nobody was told of is still told: a week. */
export const SEND_LOOK_BACK_MS = 7 * 24 * 60 * 60 * 1000;

export type RecordSendOutcome = { outcome: 'SENT'; recipients: number; emails: number } | { outcome: 'SENT_ALREADY' | 'NOT_COMPLETED' | 'NOT_FOUND' };

/** Who hears of it: each once, an ACTIVE member who reads the record now. */
async function peopleOf(db: PrismaTx, ctx: RequestContext, record: { projectId: string; recipientListId: string | null; startedByUserId: string; completedByUserId: string | null }, signerIds: readonly string[]): Promise<string[]> {
    const { userIds } = await resolveListRecipients(db, ctx, {
        listIds: record.recipientListId ? [record.recipientListId] : [],
        projectId: record.projectId,
        alsoUserIds: [record.startedByUserId, ...(record.completedByUserId ? [record.completedByUserId] : []), ...signerIds],
        may: (p) => p.pm_checklists.view,
    });
    const readers = await PmMemberRepository.checklistReadersAmong(db, ctx, record.projectId, userIds, false);
    return userIds.filter((id) => readers.has(id));
}

/** What its checks came to: the results that count, not the ones a later version's move removed. */
function countsOf(results: ReadonlyArray<{ value: CheckResultValue; workItemOpenedHere: boolean; removedInVersionNumber: number | null }>): CompletedRecordNotice['counts'] {
    const live = results.filter((r) => r.removedInVersionNumber === null);
    const of = (value: CheckResultValue) => live.filter((r) => r.value === value).length;
    return { passed: of('PASSED'), failed: of('FAILED'), notApplicable: of('NOT_APPLICABLE'), opened: live.filter((r) => r.workItemOpenedHere).length };
}

/** Tell one completed record's people, unless they were told. */
export async function sendCompletedChecklistRecord(ctx: RequestContext, recordId: string): Promise<RecordSendOutcome> {
    const sent = await runInPmContext(ctx, async (db): Promise<RecordSendOutcome> => {
        if (await ChecklistRecordRepository.lockSend(db, ctx, recordId)) return { outcome: 'SENT_ALREADY' };
        const header = await ChecklistRecordRepository.header(db, ctx, { kind: 'ALL' }, recordId);
        if (!header) return { outcome: 'NOT_FOUND' };
        if (header.status !== 'COMPLETED') return { outcome: 'NOT_COMPLETED' };
        const signers = (await ChecklistRecordRepository.signOffs(db, ctx, recordId, { live: true })).flatMap((s) => s.signedByUserId ?? []);
        const people = await peopleOf(db, ctx, header, signers);
        const pdf = (await FileRepository.listRecordPdfs(db, ctx, recordId)).find((p) => p.deletedAt === null) ?? null;
        const notice: CompletedRecordNotice = { recordId, name: header.name, checklistName: header.checklistName, projectName: header.projectName, counts: countsOf(await ChecklistRecordRepository.results(db, ctx, recordId)) };
        const emails = await tellRecordCompleted(db, ctx, notice, people);
        await logEvent(db, ctx, {
            action: 'CHECKLIST_RECORD_SENT',
            entityType: 'ChecklistRecord',
            entityId: recordId,
            details: 'A completed checklist record was sent to its people',
            detailsJson: { category: 'custom', event: 'checklist_record_sent' },
            metadata: { recipients: people.length, emails, attachmentId: pdf?.id ?? null, pdfCheck: pdf?.storedFile.check ?? null },
        });
        return { outcome: 'SENT', recipients: people.length, emails };
    });
    logger.info('checklist record sent', { component: 'pm-checklists', recordId, ...sent });
    return sent;
}

/** The quarter hour's run: one workspace's completed records nobody was told of, whose PDF is settled or will not come. One that fails keeps no other waiting. */
export async function sendDueChecklistRecords(ctx: RequestContext, now: Date = new Date()): Promise<{ due: number; sent: number; failed: number }> {
    const at = (ms: number) => new Date(now.getTime() - ms);
    const due = await runInPmReadContext(ctx, (db) =>
        ChecklistRecordRepository.sendsDue(db, ctx, { completedBefore: at(PDF_UNFILED_AFTER_MS), since: at(PDF_WINDOW_MS + SEND_LOOK_BACK_MS), pdfsAwaitedSince: recordPdfsAreFiled() ? at(PDF_WINDOW_MS) : null }),
    );
    let [sent, failed] = [0, 0];
    for (const recordId of due) {
        try {
            // guardrail-allow: n+1 — one transaction a record nobody was told of, at most the sweep's page.
            if ((await sendCompletedChecklistRecord(ctx, recordId)).outcome === 'SENT') sent += 1;
        } catch (err) {
            failed += 1;
            logger.warn('a completed checklist record was not sent; the next run asks again', { component: 'pm-checklists', recordId, err: err instanceof Error ? err : new Error(String(err)) });
        }
    }
    return { due: due.length, sent, failed };
}
