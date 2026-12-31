/**
 * Whether the deployment sends status reports and starts their drafts by itself
 * (`PM_STATUS_REPORT_SENDING`, Islestone module 7.4c). One switch for both: each
 * acts without a person at the keyboard, and each stores a notification type the
 * release before this one cannot read. Closed, nothing is drafted, sent or owed,
 * and the pages say so. Server-only.
 */
import { env } from '@/env';

export function isStatusReportSendingOpen(): boolean {
    return env.PM_STATUS_REPORT_SENDING === '1';
}
