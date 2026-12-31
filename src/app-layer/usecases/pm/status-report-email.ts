/**
 * A status report's email as it leaves (Islestone module 7.4c). Platform's outbox asks
 * this through the module's seam (`src/lib/modules/email-templates.ts`), between
 * claiming the email and sending it, as it does for a completed checklist record's
 * (`./checklist-record-email.ts`):
 *
 *   1. **the switch**: while the deployment sends no reports, one queued before it was
 *      closed does not leave either;
 *   2. **who**: the person must read the project's reports at that moment, at the
 *      address the email is for; for a draft that waits, they must still be the one
 *      named to write it, and it must still wait;
 *   3. **never the compliance mailbox**: the workspace's copy of its email is not on the
 *      recipient list.
 *
 * It leaves as it was written: there is no file to attach.
 */
import { buildTenantSystemJobContext } from '@/app-layer/context-system';
import { statusReportEmailOf } from '@/app-layer/notifications/pm/mail';
import { PmMemberRepository } from '@/app-layer/repositories/pm/PmMemberRepository';
import { StatusReportRepository } from '@/app-layer/repositories/pm/StatusReportRepository';
import type { ModuleEmailAtSend, OutgoingModuleEmail } from '@/lib/modules/email-templates';
import { runInPmReadContext } from '@/lib/pm/db-context';
import { isStatusReportSendingOpen } from '@/lib/pm/status/sending-switch';

/** Finish one status report's email, or refuse it. */
export async function finishStatusReportEmail(row: OutgoingModuleEmail): Promise<ModuleEmailAtSend> {
    const about = statusReportEmailOf(row.dedupeKey);
    if (!about) return { refused: 'it names no status report' };
    if (!isStatusReportSendingOpen()) return { refused: 'the deployment sends no status reports' };
    const { reportId, userId } = about;
    const ctx = await buildTenantSystemJobContext({ tenantId: row.tenantId, job: 'pm-status-report-send', discriminator: reportId });
    const refused = await runInPmReadContext(ctx, async (db): Promise<string | null> => {
        // A report of a deleted project is not among them.
        const [seen] = await StatusReportRepository.refsByIds(db, ctx, { kind: 'ALL' }, [reportId]);
        const report = seen && (await StatusReportRepository.header(db, ctx, reportId));
        if (!report) return 'the status report is gone';
        if (row.type === 'PM_STATUS_REPORT_DRAFTED') {
            const definition = await StatusReportRepository.definition(db, ctx, report.projectId, report.definitionId);
            if (report.filedAt !== null || definition?.ownerUserId !== userId) return 'the draft no longer waits for its reader';
        }
        const readers = await PmMemberRepository.statusReportReadersAmong(db, ctx, report.projectId, [userId]);
        const address = (await PmMemberRepository.contactsOf(db, ctx, [userId])).get(userId)?.email;
        return readers.has(userId) && address?.toLowerCase() === row.toEmail.toLowerCase() ? null : 'its reader may no longer read the status report';
    });
    if (refused !== null) return { refused };
    return { refused: null, bodyText: row.bodyText, bodyHtml: row.bodyHtml, attachments: [], complianceCopy: false };
}
