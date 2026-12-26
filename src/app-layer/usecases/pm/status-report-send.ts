/**
 * Sending a filed status report to its recipient list, once (Islestone module
 * 7.4c), run by the `pm-status-report-send` job as the workspace's system user. It
 * works as a completed checklist record's telling does
 * (`./checklist-record-send.ts`), from the same list resolution, bells, outbox and
 * preferences.
 *
 * **What is owed** is a row the filing writes in its own transaction
 * (`StatusReportSend`), and only while the deployment sends reports
 * (`PM_STATUS_REPORT_SENDING`) and the definition names a list. So a report filed
 * while the switch was closed, or before a list was named, is never sent later by
 * itself. A record needs no such row, because it is always sent; its memory is the
 * audit entry alone. This table is also what the report's page reads.
 *
 * **When**: the filing asks for it, and the job's own quarter-hour run finds what was
 * lost, for a week.
 *
 * **Whom**, resolved then: the list's people, each once, while they are ACTIVE
 * members who may read the project's reports, and whom the bell or an email reaches.
 * A member confined to their own pages has no role in the module, and a project's
 * guest (8.4f) none of its keys, so neither is ever among them. No outside address.
 *
 * **What**: a bell and an email, by each person's choice and in the workspace's
 * language, with the report's name, its project, its days and a link. No text or
 * figure of it: those are encrypted at rest and an email is not. No PDF either: a
 * checklist record's email carries the stored PDF that passed the malware check, and
 * a status report's PDF is drawn when somebody opens it and stored nowhere. A
 * correction says which filed report it replaces, by its day. The email names the
 * sections whose text a model drafted (7.4d).
 *
 * **Once a report**: under the row's lock, the bells, the outbox rows, the counts and
 * the audit entry `STATUS_REPORT_SENT` commit together.
 */
import { logEvent } from '@/app-layer/events/audit';
import { fromEpochDay, todayIn } from '@/app-layer/domain/pm/schedule/calendar';
import { draftedSections, sectionsOf } from '@/app-layer/domain/pm/status/report-content';
import { readDeliveries } from '@/app-layer/notifications/pm/deliveries';
import { resolveListRecipients } from '@/app-layer/notifications/pm/recipient-list';
import { readsStatusReports } from '@/app-layer/policies/pm/status-report';
import { PmMemberRepository } from '@/app-layer/repositories/pm/PmMemberRepository';
import { ProjectRepository } from '@/app-layer/repositories/pm/ProjectRepository';
import { StatusReportRepository, type StatusReportSendRow } from '@/app-layer/repositories/pm/StatusReportRepository';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { logger } from '@/lib/observability/logger';
import { runInPmContext, runInPmReadContext } from '@/lib/pm/db-context';
import type { StatusReportSent } from '@/lib/pm/status/report-types';
import { isStatusReportSendingOpen } from '@/lib/pm/status/sending-switch';

import { tellStatusReport } from './bells';
import { projectToday } from './status-report-definition';
import { dateOnly } from './work-item-shared';

/** How long after its filing a report nobody was told of is still sent: a week. */
export const SEND_LOOK_BACK_MS = 7 * 24 * 60 * 60 * 1000;
/** The reports one quarter hour's run sends in one workspace; the next run goes on. */
const SENDS_PER_RUN = 100;

export type StatusReportSendOutcome = { outcome: 'SENT'; recipients: number; leftOut: number; emails: number } | { outcome: 'CLOSED' | 'NOT_OWED' | 'SENT_ALREADY' | 'NOT_FOUND' };

/** Whom a filed report of a project reaches now through one of the module's lists, and how many on it are left out. The dialog before a filing counts with the same function the sending uses. */
export async function statusReportPeople(db: PrismaTx, ctx: RequestContext, projectId: string, listId: string): Promise<{ people: string[]; leftOut: number }> {
    const { userIds, named } = await resolveListRecipients(db, ctx, { listIds: [listId], projectId, may: readsStatusReports });
    const readers = await PmMemberRepository.statusReportReadersAmong(db, ctx, projectId, userIds);
    const deliveryOf = await readDeliveries(db, ctx.tenantId, [...readers], ['PM_STATUS_REPORT_FILED']);
    const people = userIds.filter((id) => {
        if (!readers.has(id)) return false;
        const { inApp, email } = deliveryOf(id, 'PM_STATUS_REPORT_FILED');
        return inApp || email !== 'OFF';
    });
    return { people, leftOut: named.length - people.length };
}

/** What a report's page says of its sending. */
export function sentOf(row: StatusReportSendRow | null, now: Date): StatusReportSent | null {
    if (!row) return null;
    const waits = isStatusReportSendingOpen() && now.getTime() - row.createdAt.getTime() < SEND_LOOK_BACK_MS;
    return { listName: row.recipientList.name, state: row.sentAt ? 'SENT' : waits ? 'WAITING' : 'NOT_SENT', at: row.sentAt?.toISOString() ?? null, people: row.peopleCount };
}

/** Ask for one filed report to be sent, after its filing has committed. Never throws: the job's own quarter-hour run asks again. */
export async function queueStatusReportSend(tenantId: string, reportId: string): Promise<void> {
    try {
        const { enqueue } = await import('@/app-layer/jobs/queue');
        await enqueue('pm-status-report-send', { tenantId, reportId });
    } catch (err) {
        logger.warn('the sending of a filed status report could not be queued; the quarter hour will', { component: 'pm-status-reports', reportId, err: err instanceof Error ? err : new Error(String(err)) });
    }
}

/** Send one filed report to its list, unless it was sent. */
export async function sendFiledStatusReport(ctx: RequestContext, reportId: string, now: Date = new Date()): Promise<StatusReportSendOutcome> {
    if (!isStatusReportSendingOpen()) return { outcome: 'CLOSED' };
    const sent = await runInPmContext(ctx, async (db): Promise<StatusReportSendOutcome> => {
        const owed = await StatusReportRepository.lockSend(db, ctx, reportId);
        if (!owed) return { outcome: 'NOT_OWED' };
        if (owed.sentAt) return { outcome: 'SENT_ALREADY' };
        const row = await StatusReportRepository.report(db, ctx, reportId);
        const project = row && (await ProjectRepository.getVisible(db, ctx, { kind: 'ALL' }, row.projectId));
        if (!row || !project) return { outcome: 'NOT_FOUND' };
        const [replaced] = row.revision > 1 ? await StatusReportRepository.at(db, ctx, [{ ...row, revision: row.revision - 1 }]) : [];
        const { timeZone } = await projectToday(db, ctx, project, now);
        const { people, leftOut } = await statusReportPeople(db, ctx, row.projectId, owed.recipientListId);
        const emails = await tellStatusReport(
            db,
            ctx,
            {
                reportId,
                name: row.name,
                project,
                period: { from: dateOnly(row.periodFrom)!, to: dateOnly(row.periodTo)! },
                what: replaced?.filedAt ? { correctedOf: fromEpochDay(todayIn(timeZone, replaced.filedAt)) } : 'FILED',
                draftedByModel: draftedSections(sectionsOf(row.contentJson)),
            },
            people,
        );
        await StatusReportRepository.recordSent(db, ctx, reportId, { sentAt: now, peopleCount: people.length, emailCount: emails });
        await logEvent(db, ctx, {
            action: 'STATUS_REPORT_SENT',
            entityType: 'StatusReport',
            entityId: reportId,
            details: 'A filed status report was sent to its recipient list',
            detailsJson: { category: 'custom', event: 'status_report_sent' },
            metadata: { projectId: row.projectId, definitionId: row.definitionId, recipientListId: owed.recipientListId, recipients: people.length, leftOut, emails },
        });
        return { outcome: 'SENT', recipients: people.length, leftOut, emails };
    });
    logger.info('status report sending', { component: 'pm-status-reports', reportId, ...sent });
    return sent;
}

/** The quarter hour's run: one workspace's filed reports whose sending is still owed. One that fails keeps no other waiting. */
export async function sendOwedStatusReports(ctx: RequestContext, now: Date = new Date()): Promise<{ due: number; sent: number; failed: number }> {
    if (!isStatusReportSendingOpen()) return { due: 0, sent: 0, failed: 0 };
    const owed = await runInPmReadContext(ctx, (db) => StatusReportRepository.sendsOwed(db, ctx, new Date(now.getTime() - SEND_LOOK_BACK_MS), SENDS_PER_RUN));
    let [sent, failed] = [0, 0];
    for (const reportId of owed) {
        try {
            // guardrail-allow: n+1 — one transaction a report nobody was told of, at most the run's page.
            if ((await sendFiledStatusReport(ctx, reportId, now)).outcome === 'SENT') sent += 1;
        } catch (err) {
            failed += 1;
            logger.warn('a filed status report was not sent; the next run asks again', { component: 'pm-status-reports', reportId, err: err instanceof Error ? err : new Error(String(err)) });
        }
    }
    return { due: owed.length, sent, failed };
}
