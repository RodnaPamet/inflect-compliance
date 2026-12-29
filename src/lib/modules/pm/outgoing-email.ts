/**
 * The PM module's emails that are finished as they leave (Islestone module A33e),
 * reached only through Platform's `finishModuleEmail` seam
 * (`src/lib/modules/email-templates.ts`): a completed checklist record's, whose PDF
 * and whose reader are asked for at that moment and not when it was queued, and a
 * status report's (7.4c), whose reader is. Every other type of the module leaves as it
 * was written, unless its reader has lost their seat since (8.1d). What an outside
 * requester is told of their own request (`PM_INTAKE_…`) is asked nothing: it is their
 * receipt, whoever they are.
 */
import type { EmailNotificationType } from '@prisma/client';

import type { ModuleEmailAtSend, OutgoingModuleEmail } from '@/lib/modules/email-templates';

/** The types finished as they leave. */
export const PM_FINISHED_WHEN_SENT = ['PM_CHECKLIST_RECORD_COMPLETED', 'PM_STATUS_REPORT_DRAFTED', 'PM_STATUS_REPORT_FILED'] as const satisfies readonly EmailNotificationType[];

export async function finishPmEmail(row: OutgoingModuleEmail): Promise<ModuleEmailAtSend | null> {
    if (!(PM_FINISHED_WHEN_SENT as readonly string[]).includes(row.type)) {
        const refused = row.type.startsWith('PM_INTAKE_') ? null : await (await import('@/app-layer/usecases/pm/email-to-member')).whyNotToMember(row);
        return refused === null ? null : { refused };
    }
    if (row.type === 'PM_CHECKLIST_RECORD_COMPLETED') return (await import('@/app-layer/usecases/pm/checklist-record-email')).finishChecklistRecordEmail(row);
    return (await import('@/app-layer/usecases/pm/status-report-email')).finishStatusReportEmail(row);
}
