/**
 * The Islestone module's background jobs, as the executor registry runs them
 * (Islestone module A2d). The registry imports this file (a seam in
 * `eslint-rules/module-boundaries.js`) and wraps each entry in its own result
 * shape. Every job here is named `pm-…`, so the registry asks whether the
 * workspace still holds PM before it runs one; each runs as the workspace's
 * system user, which holds the module's system role.
 */
import type { AttachmentPurgeOutcome } from '@/app-layer/usecases/pm/attachment-purge';
import type { EventHandling, RunOutcome } from '@/app-layer/usecases/pm/automation-engine';
import type { AutomationPurgeOutcome, AutomationSweepOutcome } from '@/app-layer/usecases/pm/automation-maintenance';
import type { DateSweepOutcome } from '@/app-layer/usecases/pm/automation-schedule';
import type { ChatTeardownOutcome } from '@/app-layer/usecases/pm/chat-connection';
import type { SlackStopEvent } from '@/app-layer/usecases/pm/chat-events';
import type { ChannelPost } from '@/app-layer/usecases/pm/chat-channel';
import type { ChannelPostOutcome } from '@/app-layer/usecases/pm/chat-channel-post';
import type { ChatPreviewJob, ChatPreviewOutcome } from '@/app-layer/usecases/pm/chat-preview';
import type { CommentEmailProcessOutcome } from '@/app-layer/usecases/pm/comment-email';
import type { RolloverOutcome } from '@/app-layer/usecases/pm/cycle-rollover';
import type { FileCheckOutcome } from '@/app-layer/usecases/pm/file-check';
import type { RecordPdfOutcome } from '@/app-layer/usecases/pm/checklist-record-pdf-file';
import type { RecordSendOutcome } from '@/app-layer/usecases/pm/checklist-record-send';
import type { ElectricalPackPdfOutcome } from '@/app-layer/usecases/pm/electrical-pack-pdf-file';
import type { FileRecheckOutcome } from '@/app-layer/usecases/pm/file-allow';
import type { FileThumbnailOutcome } from '@/app-layer/usecases/pm/file-thumbnail';
import type { FileSweepOutcome } from '@/app-layer/usecases/pm/file-sweep';
import type { ScheduledDraftRun } from '@/app-layer/usecases/pm/status-report-schedule';
import type { StatusReportSendOutcome } from '@/app-layer/usecases/pm/status-report-send';
import type { TeardownOutcome } from '@/app-layer/usecases/pm/calendar-sync-run';
import type { ImportJobResult } from '@/app-layer/usecases/pm/import-chain';
import type { ProcessOutcome } from '@/app-layer/usecases/pm/intake-email';
import type { GoalPurgeOutcome } from '@/app-layer/usecases/pm/goal-purge';
import type { KnowledgeRunResult } from '@/app-layer/usecases/pm/knowledge-index';
import type { KnowledgeUpkeepResult } from '@/app-layer/usecases/pm/knowledge-upkeep';
import type { PagePurgeOutcome, PageRebalanceOutcome } from '@/app-layer/usecases/pm/page-purge';
import type { PageVersionCompactionResult } from '@/app-layer/usecases/pm/page-version-compaction';
import type { RecurrenceRunResult } from '@/app-layer/usecases/pm/recurrence-run';
import type { SearchIndexRebuildRun } from '@/app-layer/usecases/pm/search-index';
import type { PurgeOutcome, RebalanceOutcome } from '@/app-layer/usecases/pm/work-item-purge';
import type { AttemptOutcome, WebhookUpkeepResult } from '@/app-layer/usecases/pm/webhook-delivery';
import type { WeeklyNumbersOutcome } from '@/app-layer/usecases/pm/weekly-numbers';
import type { ExportRunOutcome } from '@/app-layer/usecases/pm/workspace-export-run';
import type { CalendarSyncOutcome } from '@/lib/pm/calendar-sync/metrics';

/** Purge one workspace's items and projects deleted past the window (`pm-work-item-purge`). */
export async function runPmWorkItemPurge(payload: { tenantId: string }): Promise<PurgeOutcome> {
    const { buildTenantSystemJobContext } = await import('@/app-layer/context-system');
    const { purgeWorkspaceWorkItems } = await import('@/app-layer/usecases/pm/work-item-purge');
    const ctx = await buildTenantSystemJobContext({ tenantId: payload.tenantId, job: 'pm-work-item-purge' });
    return purgeWorkspaceWorkItems(ctx);
}

/** Rewrite one workspace's long sort keys, keeping their order (`pm-work-item-sortkey-rebalance`). */
export async function runPmSortKeyRebalance(payload: { tenantId: string }): Promise<RebalanceOutcome> {
    const { buildTenantSystemJobContext } = await import('@/app-layer/context-system');
    const { rebalanceWorkspaceSortKeys } = await import('@/app-layer/usecases/pm/work-item-purge');
    const ctx = await buildTenantSystemJobContext({ tenantId: payload.tenantId, job: 'pm-work-item-sortkey-rebalance' });
    return rebalanceWorkspaceSortKeys(ctx);
}

/** Close one workspace's ended cycles and move their unfinished items on (`pm-cycle-rollover`, A6b). */
export async function runPmCycleRollover(payload: { tenantId: string }): Promise<RolloverOutcome> {
    const { buildTenantSystemJobContext } = await import('@/app-layer/context-system');
    const { rolloverWorkspaceCycles } = await import('@/app-layer/usecases/pm/cycle-rollover');
    const ctx = await buildTenantSystemJobContext({ tenantId: payload.tenantId, job: 'pm-cycle-rollover' });
    return rolloverWorkspaceCycles(ctx);
}

/** Make one workspace's repeats' due occurrences, each as its rule's owner (`pm-work-item-recurrence`, A7d). */
export async function runPmWorkItemRecurrence(payload: { tenantId: string }): Promise<RecurrenceRunResult> {
    const { buildTenantSystemJobContext } = await import('@/app-layer/context-system');
    const { repeatWorkspaceItems } = await import('@/app-layer/usecases/pm/recurrence-run');
    const ctx = await buildTenantSystemJobContext({ tenantId: payload.tenantId, job: 'pm-work-item-recurrence' });
    return repeatWorkspaceItems(ctx);
}

/** Wake one workspace's snoozed intake requests whose day has come, and ask again for the emails that waited (`pm-intake-snooze-wake`, A8, 8.1b). */
export async function runPmIntakeSnoozeWake(payload: { tenantId: string }): Promise<{ woken: number; asked: number }> {
    const { buildTenantSystemJobContext } = await import('@/app-layer/context-system');
    const { wakeSnoozedRequests } = await import('@/app-layer/usecases/pm/intake-jobs');
    const { askWaitingInboundEmails } = await import('@/app-layer/usecases/pm/intake-email');
    const ctx = await buildTenantSystemJobContext({ tenantId: payload.tenantId, job: 'pm-intake-snooze-wake' });
    return { ...(await wakeSnoozedRequests(ctx)), ...(await askWaitingInboundEmails(ctx)) };
}

/** Purge one workspace's intake requests decided past the window (`pm-intake-purge`, A8). */
export async function runPmIntakePurge(payload: { tenantId: string }): Promise<{ purged: number }> {
    const { buildTenantSystemJobContext } = await import('@/app-layer/context-system');
    const { purgeDecidedRequests } = await import('@/app-layer/usecases/pm/intake-jobs');
    const ctx = await buildTenantSystemJobContext({ tenantId: payload.tenantId, job: 'pm-intake-purge' });
    return purgeDecidedRequests(ctx);
}

/** Remind one workspace's people of the items due in a week, tomorrow and today, and of the reviews still waiting for them (`pm-work-item-due`, A12c, A13c). */
export async function runPmWorkItemDue(payload: { tenantId: string }): Promise<{ items: number; reminders: number; reviewers: number; reviewReminders: number }> {
    const { buildTenantSystemJobContext } = await import('@/app-layer/context-system');
    const { remindWorkspaceDueItems, remindWorkspaceDueReviews } = await import('@/app-layer/usecases/pm/work-item-due');
    const ctx = await buildTenantSystemJobContext({ tenantId: payload.tenantId, job: 'pm-work-item-due' });
    const items = await remindWorkspaceDueItems(ctx);
    const reviews = await remindWorkspaceDueReviews(ctx);
    return { ...items, reviewers: reviews.reviewers, reviewReminders: reviews.reminders };
}

/** On a Monday, remind one workspace's people of last week's time they have not submitted (`pm-timesheet-reminder`, A20d). */
export async function runPmTimesheetReminder(payload: { tenantId: string }): Promise<{ reminded: number }> {
    const { buildTenantSystemJobContext } = await import('@/app-layer/context-system');
    const { remindWorkspaceToSubmit } = await import('@/app-layer/usecases/pm/timesheet-reminder');
    const ctx = await buildTenantSystemJobContext({ tenantId: payload.tenantId, job: 'pm-timesheet-reminder' });
    return remindWorkspaceToSubmit(ctx);
}

/** Mail one workspace's members their daily digest (`pm-notification-digest`, A12e). */
export async function runPmNotificationDigest(payload: { tenantId: string }): Promise<{ members: number; digests: number }> {
    const { buildTenantSystemJobContext } = await import('@/app-layer/context-system');
    const { mailWorkspaceDigests } = await import('@/app-layer/usecases/pm/notification-digest');
    const ctx = await buildTenantSystemJobContext({ tenantId: payload.tenantId, job: 'pm-notification-digest' });
    return mailWorkspaceDigests(ctx);
}

/** Purge one workspace's PM notifications Done or read past the window (`pm-notification-purge`, A12g). */
export async function runPmNotificationPurge(payload: { tenantId: string }): Promise<{ purged: number }> {
    const { buildTenantSystemJobContext } = await import('@/app-layer/context-system');
    const { purgeWorkspaceBells } = await import('@/app-layer/usecases/pm/notification-retention');
    const ctx = await buildTenantSystemJobContext({ tenantId: payload.tenantId, job: 'pm-notification-purge' });
    return purgeWorkspaceBells(ctx);
}

/** Fetch one received email and make its intake request or follow-up (`pm-intake-email-fetch`, A9c; the usecase builds its own context). */
export async function runPmIntakeEmailFetch(payload: { tenantId: string; inboundId: string }): Promise<ProcessOutcome> {
    const { processInboundEmail } = await import('@/app-layer/usecases/pm/intake-email');
    return processInboundEmail(payload);
}

/** Read one emailed reply and post it as its member's comment (`pm-comment-email-fetch`, A38a). */
export async function runPmCommentEmailFetch(payload: { tenantId: string; inboundId: string }): Promise<CommentEmailProcessOutcome> {
    const { processCommentEmail } = await import('@/app-layer/usecases/pm/comment-email');
    return processCommentEmail(payload);
}

/** Every quarter of an hour, queue again one workspace's emailed replies whose job was lost (`pm-comment-email-sweep`, A38a). */
export async function runPmCommentEmailSweep(payload: { tenantId: string }): Promise<{ requeued: number }> {
    const { buildTenantSystemJobContext } = await import('@/app-layer/context-system');
    const { sweepCommentEmails } = await import('@/app-layer/usecases/pm/comment-email');
    return sweepCommentEmails(await buildTenantSystemJobContext({ tenantId: payload.tenantId, job: 'pm-comment-email-sweep' }));
}

/** Every quarter of an hour, end one workspace's agent sessions whose agent fell silent, is stopped or no longer active, and start and stop the runs of those whose agent runs here (`pm-delegate-session-sweep`, 6.3a, 6.3c). */
export async function runPmDelegateSessionSweep(payload: { tenantId: string }): Promise<{ checked: number; ended: number }> {
    const { buildTenantSystemJobContext } = await import('@/app-layer/context-system');
    const { sweepDelegateSessions } = await import('@/app-layer/usecases/pm/delegated-work');
    return sweepDelegateSessions(await buildTenantSystemJobContext({ tenantId: payload.tenantId, job: 'pm-delegate-session-sweep' }));
}

/**
 * Take the people who no longer see a project off its records (`pm-access-cleanup`, 8.4d):
 * of the project an act named, or, every quarter of an hour, of each whose clean-up is due.
 */
export async function runPmAccessCleanup(payload: { tenantId: string; projectId?: string }): Promise<{ projects: number; left: number; items: number; bells: number }> {
    const { buildTenantSystemJobContext } = await import('@/app-layer/context-system');
    const { cleanUpAfterLostSight } = await import('@/app-layer/usecases/pm/project-outsiders');
    return cleanUpAfterLostSight(await buildTenantSystemJobContext({ tenantId: payload.tenantId, job: 'pm-access-cleanup' }), { projectId: payload.projectId });
}

/** Purge one workspace's emailed replies past 30 days and its expired reply addresses (`pm-comment-email-purge`, A38a). */
export async function runPmCommentEmailPurge(payload: { tenantId: string }): Promise<{ replies: number; addresses: number }> {
    const { buildTenantSystemJobContext } = await import('@/app-layer/context-system');
    const { purgeCommentEmails } = await import('@/app-layer/usecases/pm/comment-email');
    return purgeCommentEmails(await buildTenantSystemJobContext({ tenantId: payload.tenantId, job: 'pm-comment-email-purge' }));
}

/** Stop the connection Slack stopped (`pm-chat-event`, A38b). */
export async function runPmChatEvent(payload: { tenantId: string; connectionId: string; kind: SlackStopEvent['kind']; at: string }): Promise<'stopped' | 'unchanged'> {
    const { processSlackEvent } = await import('@/app-layer/usecases/pm/chat-events');
    return processSlackEvent(payload);
}

/** Take a disconnected Slack workspace's app out, then its token, links and row (`pm-chat-teardown`, A38b). */
export async function runPmChatTeardown(payload: { tenantId: string; connectionId: string }): Promise<ChatTeardownOutcome> {
    const { runChatTeardown } = await import('@/app-layer/usecases/pm/chat-connection');
    return runChatTeardown(payload);
}

/** Preview the work items one Slack message links to (`pm-chat-preview`, A38c). */
export async function runPmChatPreview(payload: ChatPreviewJob): Promise<ChatPreviewOutcome> {
    const { runChatPreview } = await import('@/app-layer/usecases/pm/chat-preview');
    return runChatPreview(payload);
}

/** Post one automation rule's notice to one Slack channel (`pm-chat-channel-post`, A38e). */
export async function runPmChatChannelPost(payload: ChannelPost): Promise<ChannelPostOutcome> {
    const { runChatChannelPost } = await import('@/app-layer/usecases/pm/chat-channel-post');
    return runChatChannelPost(payload);
}

/** Purge one workspace's page groups deleted past the window (`pm-page-purge`, A24). */
export async function runPmPagePurge(payload: { tenantId: string }): Promise<PagePurgeOutcome> {
    const { buildTenantSystemJobContext } = await import('@/app-layer/context-system');
    const { purgeWorkspacePages } = await import('@/app-layer/usecases/pm/page-purge');
    const ctx = await buildTenantSystemJobContext({ tenantId: payload.tenantId, job: 'pm-page-purge' });
    return purgeWorkspacePages(ctx);
}

/** Thin one workspace's automatic page versions by age (`pm-page-version-compaction`, A27a). */
export async function runPmPageVersionCompaction(payload: { tenantId: string }): Promise<PageVersionCompactionResult> {
    const { buildTenantSystemJobContext } = await import('@/app-layer/context-system');
    const { compactWorkspacePageVersions } = await import('@/app-layer/usecases/pm/page-version-compaction');
    const ctx = await buildTenantSystemJobContext({ tenantId: payload.tenantId, job: 'pm-page-version-compaction' });
    return compactWorkspacePageVersions(ctx);
}

/** Write one workspace's search vectors that are missing or of an older revision, or every one as the admin who asked (`pm-search-index-rebuild`, A11a). */
export async function runPmSearchIndexRebuild(payload: { tenantId: string; force?: boolean; requestedByUserId?: string }): Promise<SearchIndexRebuildRun> {
    const { buildTenantSystemJobContext, resolveMemberContext } = await import('@/app-layer/context-system');
    const { rebuildSearchIndex, runRequestedRebuild } = await import('@/app-layer/usecases/pm/search-index');
    const job = 'pm-search-index-rebuild';
    if (payload.requestedByUserId) {
        const admin = await resolveMemberContext({ tenantId: payload.tenantId, userId: payload.requestedByUserId, job });
        return runRequestedRebuild(admin, { force: payload.force === true });
    }
    const ctx = await buildTenantSystemJobContext({ tenantId: payload.tenantId, job });
    return { outcome: 'rebuilt', result: await rebuildSearchIndex(ctx) };
}

/** Rewrite one workspace's long page sort keys, keeping their order (`pm-page-sortkey-rebalance`, A24). */
export async function runPmPageSortKeyRebalance(payload: { tenantId: string }): Promise<PageRebalanceOutcome> {
    const { buildTenantSystemJobContext } = await import('@/app-layer/context-system');
    const { rebalanceWorkspacePageSortKeys } = await import('@/app-layer/usecases/pm/page-purge');
    const ctx = await buildTenantSystemJobContext({ tenantId: payload.tenantId, job: 'pm-page-sortkey-rebalance' });
    return rebalanceWorkspacePageSortKeys(ctx);
}

/** Purge one workspace's goals and initiatives deleted past the window (`pm-goal-purge`, A16). */
export async function runPmGoalPurge(payload: { tenantId: string }): Promise<GoalPurgeOutcome> {
    const { buildTenantSystemJobContext } = await import('@/app-layer/context-system');
    const { purgeWorkspaceGoals } = await import('@/app-layer/usecases/pm/goal-purge');
    const ctx = await buildTenantSystemJobContext({ tenantId: payload.tenantId, job: 'pm-goal-purge' });
    return purgeWorkspaceGoals(ctx);
}

/** Every quarter of an hour, queue one workspace's calendar runs and teardowns (`pm-calendar-sync-dispatch`, A18a). */
export async function runPmCalendarSyncDispatch(payload: { tenantId: string }): Promise<{ runs: number; teardowns: number }> {
    const { buildTenantSystemJobContext } = await import('@/app-layer/context-system');
    const { dispatchCalendarSync } = await import('@/app-layer/usecases/pm/calendar-sync-run');
    const ctx = await buildTenantSystemJobContext({ tenantId: payload.tenantId, job: 'pm-calendar-sync-dispatch' });
    return dispatchCalendarSync(ctx);
}

/** Bring one member's connected calendar up to date (`pm-calendar-sync-connection`, A18a). */
export async function runPmCalendarSyncConnection(payload: { tenantId: string; connectionId: string }): Promise<{ outcome: CalendarSyncOutcome; pushed: number; failures: number }> {
    const { runCalendarSync } = await import('@/app-layer/usecases/pm/calendar-sync-run');
    const { outcome, counts } = await runCalendarSync(payload);
    return { outcome, pushed: (counts?.inserted ?? 0) + (counts?.patched ?? 0) + (counts?.deleted ?? 0), failures: (counts?.pushFailures ?? 0) + (counts?.deleteFailures ?? 0) };
}

/** Take what was pushed out of one member's calendar, then the token and the connection (`pm-calendar-teardown`, A18a). */
export async function runPmCalendarTeardown(payload: { tenantId: string; connectionId: string }): Promise<{ outcome: TeardownOutcome; deleted: number; remaining: number }> {
    const { runCalendarTeardown } = await import('@/app-layer/usecases/pm/calendar-sync-run');
    return runCalendarTeardown(payload);
}

/**
 * Check one uploaded file (`pm-file-check`, A31a). A check holds its file in
 * memory once, so one process runs at most `FILE_CHECK_CONCURRENCY` of them;
 * `null` when `PM_FILES` closed since it was queued.
 */
export async function runPmFileCheck(payload: { tenantId: string; uploadId: string }): Promise<{ outcome: FileCheckOutcome } | null> {
    const { isPmFilesOpen } = await import('@/lib/pm/files/config');
    if (!isPmFilesOpen()) return null;
    const { buildTenantSystemJobContext } = await import('@/app-layer/context-system');
    const { checkUpload } = await import('@/app-layer/usecases/pm/file-check');
    const { queueFileCheck } = await import('@/app-layer/usecases/pm/file-upload');
    const { fileCheckSlot } = await import('@/lib/pm/files/check-slots');
    const ctx = await buildTenantSystemJobContext({ tenantId: payload.tenantId, job: 'pm-file-check' });
    const { outcome } = await fileCheckSlot(() => checkUpload(ctx, payload.uploadId, { scheduleRetry: (delay) => queueFileCheck(payload.tenantId, payload.uploadId, delay) }));
    return { outcome };
}

/**
 * Make one available image's thumbnail and stripped preview copy
 * (`pm-file-thumbnail`, A31b). It holds the image in memory, so it takes a
 * check's slot; `null` when `PM_FILES` closed since it was queued.
 */
export async function runPmFileThumbnail(payload: { tenantId: string; storedFileId: string }): Promise<FileThumbnailOutcome | null> {
    const { isPmFilesOpen } = await import('@/lib/pm/files/config');
    if (!isPmFilesOpen()) return null;
    const { buildTenantSystemJobContext } = await import('@/app-layer/context-system');
    const { makeFileThumbnail } = await import('@/app-layer/usecases/pm/file-thumbnail');
    const { fileCheckSlot } = await import('@/lib/pm/files/check-slots');
    const ctx = await buildTenantSystemJobContext({ tenantId: payload.tenantId, job: 'pm-file-thumbnail' });
    return fileCheckSlot(() => makeFileThumbnail(ctx, payload.storedFileId));
}

/**
 * Scan one held file again (`pm-file-recheck`, A32b), as the person who asked,
 * re-resolved now: someone who left the workspace changes nothing (`REFUSED`).
 * It holds the file in memory, so it takes a check's slot; `null` when
 * `PM_FILES` closed since it was queued.
 */
export async function runPmFileRecheck(payload: { tenantId: string; storedFileId: string; attachmentId: string; requestedByUserId: string }): Promise<FileRecheckOutcome | 'REFUSED' | null> {
    const { isPmFilesOpen } = await import('@/lib/pm/files/config');
    if (!isPmFilesOpen()) return null;
    const { resolveMemberContext } = await import('@/app-layer/context-system');
    const { recheckHeldFile } = await import('@/app-layer/usecases/pm/file-allow');
    const { fileCheckSlot } = await import('@/lib/pm/files/check-slots');
    const ctx = await resolveMemberContext({ tenantId: payload.tenantId, userId: payload.requestedByUserId, job: 'pm-file-recheck', discriminator: payload.storedFileId });
    return ctx ? fileCheckSlot(() => recheckHeldFile(ctx, payload.attachmentId)) : 'REFUSED';
}

/**
 * Draw one completed checklist record's PDF and file it on the record
 * (`pm-checklist-record-pdf`, A32f), then queue its malware check. It holds the
 * document and its pictures in memory, so it takes a check's slot; `null` when
 * `PM_FILES` closed since it was queued.
 */
export async function runPmChecklistRecordPdf(payload: { tenantId: string; recordId: string; rerender?: boolean }): Promise<RecordPdfOutcome | null> {
    const { isPmFilesOpen } = await import('@/lib/pm/files/config');
    if (!isPmFilesOpen()) return null;
    const { buildTenantSystemJobContext } = await import('@/app-layer/context-system');
    const { fileChecklistRecordPdf } = await import('@/app-layer/usecases/pm/checklist-record-pdf-file');
    const { queueFileCheck } = await import('@/app-layer/usecases/pm/file-upload');
    const { fileCheckSlot } = await import('@/lib/pm/files/check-slots');
    const ctx = await buildTenantSystemJobContext({ tenantId: payload.tenantId, job: 'pm-checklist-record-pdf' });
    const filed = await fileCheckSlot(() => fileChecklistRecordPdf(ctx, payload.recordId, { rerender: payload.rerender === true }));
    if (filed.outcome === 'FILED') await queueFileCheck(payload.tenantId, filed.uploadId);
    return filed;
}

/**
 * Tell a completed checklist record's people, once (`pm-checklist-record-send`,
 * A33e). With no record named it is the quarter hour's run: every completed record
 * of the workspace nobody was told of, whose PDF is settled or will not come. It
 * runs whatever `PM_FILES` says: a deployment that files no PDF tells people too.
 */
export async function runPmChecklistRecordSend(payload: { tenantId: string; recordId?: string }): Promise<{ status: RecordSendOutcome['outcome'] | 'SWEPT'; due: number; sent: number; failed: number }> {
    const { buildTenantSystemJobContext } = await import('@/app-layer/context-system');
    const { sendCompletedChecklistRecord, sendDueChecklistRecords } = await import('@/app-layer/usecases/pm/checklist-record-send');
    const ctx = await buildTenantSystemJobContext({ tenantId: payload.tenantId, job: 'pm-checklist-record-send' });
    if (payload.recordId === undefined) return { status: 'SWEPT', ...(await sendDueChecklistRecords(ctx)) };
    const { outcome } = await sendCompletedChecklistRecord(ctx, payload.recordId);
    return { status: outcome, due: 1, sent: outcome === 'SENT' ? 1 : 0, failed: 0 };
}

/**
 * Start the drafts of the workspace's status reports whose period has ended
 * (`pm-status-report-draft`, 7.4c), each with the rights of the person named to write
 * it, who hears that it waits. Nothing while `PM_STATUS_REPORT_SENDING` is closed.
 */
export async function runPmStatusReportDraft(payload: { tenantId: string }): Promise<ScheduledDraftRun> {
    const { buildTenantSystemJobContext } = await import('@/app-layer/context-system');
    const { startDueStatusReportDrafts } = await import('@/app-layer/usecases/pm/status-report-schedule');
    return startDueStatusReportDrafts(await buildTenantSystemJobContext({ tenantId: payload.tenantId, job: 'pm-status-report-draft' }));
}

/**
 * Send a filed status report to its recipient list, once (`pm-status-report-send`,
 * 7.4c). With no report named it is the quarter hour's run: every filed report of the
 * workspace whose sending is still owed. Nothing while `PM_STATUS_REPORT_SENDING` is
 * closed.
 */
export async function runPmStatusReportSend(payload: { tenantId: string; reportId?: string }): Promise<{ status: StatusReportSendOutcome['outcome'] | 'SWEPT'; due: number; sent: number; failed: number }> {
    const { buildTenantSystemJobContext } = await import('@/app-layer/context-system');
    const { sendFiledStatusReport, sendOwedStatusReports } = await import('@/app-layer/usecases/pm/status-report-send');
    const ctx = await buildTenantSystemJobContext({ tenantId: payload.tenantId, job: 'pm-status-report-send' });
    if (payload.reportId === undefined) return { status: 'SWEPT', ...(await sendOwedStatusReports(ctx)) };
    const { outcome } = await sendFiledStatusReport(ctx, payload.reportId);
    return { status: outcome, due: 1, sent: outcome === 'SENT' ? 1 : 0, failed: 0 };
}

/**
 * Draw an electrical design's documentation pack and file it on its canvas
 * (`pm-electrical-pack-pdf`, A34j), as the person who asked, re-resolved now: someone
 * who left the workspace files nothing (`REFUSED`). Its malware check is queued then.
 * It holds the document and its underlays in memory, so it takes a check's slot;
 * `null` when `PM_FILES` closed since it was queued.
 */
export async function runPmElectricalPackPdf(payload: { tenantId: string; pageId: string; requestedByUserId: string }): Promise<ElectricalPackPdfOutcome | null> {
    const { isPmFilesOpen } = await import('@/lib/pm/files/config');
    if (!isPmFilesOpen()) return null;
    const { resolveMemberContext } = await import('@/app-layer/context-system');
    const { fileElectricalPackPdf } = await import('@/app-layer/usecases/pm/electrical-pack-pdf-file');
    const { queueFileCheck } = await import('@/app-layer/usecases/pm/file-upload');
    const { fileCheckSlot } = await import('@/lib/pm/files/check-slots');
    const ctx = await resolveMemberContext({ tenantId: payload.tenantId, userId: payload.requestedByUserId, job: 'pm-electrical-pack-pdf', discriminator: payload.pageId });
    if (!ctx) return { outcome: 'REFUSED' };
    const filed = await fileCheckSlot(() => fileElectricalPackPdf(ctx, payload.pageId));
    if (filed.outcome === 'FILED') await queueFileCheck(payload.tenantId, filed.uploadId);
    return filed;
}

/** Every quarter of an hour, queue one workspace's due checks and checklist PDFs, end its abandoned uploads, delete its removed files' bytes and what a stopped process left on the staging volume (`pm-file-sweep`, A31a, A32f, #6906). */
export async function runPmFileSweep(payload: { tenantId: string }): Promise<FileSweepOutcome> {
    const { buildTenantSystemJobContext } = await import('@/app-layer/context-system');
    const { sweepWorkspaceFiles } = await import('@/app-layer/usecases/pm/file-sweep');
    const ctx = await buildTenantSystemJobContext({ tenantId: payload.tenantId, job: 'pm-file-sweep' });
    return sweepWorkspaceFiles(ctx);
}

/** Purge one workspace's attachments removed or held past the window, the files nothing names, and the exports whose week is over (`pm-attachment-purge`, A31a, 8.3a). */
export async function runPmAttachmentPurge(payload: { tenantId: string }): Promise<AttachmentPurgeOutcome & { exports: number; exportsLeft: number }> {
    const { buildTenantSystemJobContext } = await import('@/app-layer/context-system');
    const { purgeWorkspaceAttachments } = await import('@/app-layer/usecases/pm/attachment-purge');
    const { removeExpiredExports } = await import('@/app-layer/usecases/pm/workspace-export-run');
    const ctx = await buildTenantSystemJobContext({ tenantId: payload.tenantId, job: 'pm-attachment-purge' });
    // First, so a purge that fails keeps no whole copy of the workspace's data a day longer.
    const { exports, left } = await removeExpiredExports(ctx);
    return { ...(await purgeWorkspaceAttachments(ctx)), exports, exportsLeft: left };
}

/**
 * Make an export of all of a workspace's project data (`pm-workspace-export`, 8.3a),
 * with the rights of the person who asked, resolved now. With no export named it is the
 * quarter hour's run, which asks again for those whose job was lost. Nothing while
 * `PM_WORKSPACE_EXPORT` is closed.
 */
export async function runPmWorkspaceExport(payload: { tenantId: string; exportId?: string }): Promise<ExportRunOutcome | { outcome: 'SWEPT'; asked: number }> {
    const { requeueForgottenExports, runWorkspaceExport } = await import('@/app-layer/usecases/pm/workspace-export-run');
    if (payload.exportId !== undefined) return runWorkspaceExport(payload.tenantId, payload.exportId);
    const { buildTenantSystemJobContext } = await import('@/app-layer/context-system');
    return { outcome: 'SWEPT', ...(await requeueForgottenExports(await buildTenantSystemJobContext({ tenantId: payload.tenantId, job: 'pm-workspace-export' }))) };
}

/** Handle one recorded event: run the automation rules that listen to it (`pm-automation-event-dispatch`, A35b; the engine builds its own contexts). */
export async function runPmAutomationEventDispatch(payload: { tenantId: string; eventId: string }): Promise<EventHandling> {
    const { handleAutomationEvent } = await import('@/app-layer/usecases/pm/automation-engine');
    return handleAutomationEvent(payload.tenantId, payload.eventId);
}

/** Run a rule's Next or Otherwise rule on the event of the execution it follows (`pm-automation-rule-chain-dispatch`, A35b). */
export async function runPmAutomationRuleChainDispatch(payload: { tenantId: string; ruleId: string; sourceExecutionId: string; branch: 'next' | 'otherwise' }): Promise<RunOutcome | null> {
    const { runChainedRule } = await import('@/app-layer/usecases/pm/automation-engine');
    return runChainedRule(payload);
}

/** Run an execution a person asked for by hand (`pm-automation-execution-run`, A35d). */
export async function runPmAutomationExecutionRun(payload: { tenantId: string; executionId: string }): Promise<RunOutcome> {
    const { runExecutionByHand } = await import('@/app-layer/usecases/pm/automation-engine');
    return runExecutionByHand(payload);
}

/** Every quarter of an hour, fire one workspace's recurring rules, end its stuck executions and queue its waiting events again (`pm-automation-sweep`, A35b, A36a). */
export async function runPmAutomationSweep(payload: { tenantId: string }): Promise<AutomationSweepOutcome> {
    const { buildTenantSystemJobContext } = await import('@/app-layer/context-system');
    const { sweepWorkspaceAutomation } = await import('@/app-layer/usecases/pm/automation-maintenance');
    const ctx = await buildTenantSystemJobContext({ tenantId: payload.tenantId, job: 'pm-automation-sweep' });
    return sweepWorkspaceAutomation(ctx);
}

/** As a day begins, fire one workspace's automation rules on a date that comes that day (`pm-automation-date-sweep`, A36a). */
export async function runPmAutomationDateSweep(payload: { tenantId: string }): Promise<DateSweepOutcome> {
    const { buildTenantSystemJobContext } = await import('@/app-layer/context-system');
    const { fireDateRules } = await import('@/app-layer/usecases/pm/automation-schedule');
    const ctx = await buildTenantSystemJobContext({ tenantId: payload.tenantId, job: 'pm-automation-date-sweep' });
    return fireDateRules(ctx);
}

/** Purge one workspace's automation executions past 90 days, with the counts and given-up events (`pm-automation-purge`, A35b). */
export async function runPmAutomationPurge(payload: { tenantId: string }): Promise<AutomationPurgeOutcome> {
    const { buildTenantSystemJobContext } = await import('@/app-layer/context-system');
    const { purgeWorkspaceAutomation } = await import('@/app-layer/usecases/pm/automation-maintenance');
    const ctx = await buildTenantSystemJobContext({ tenantId: payload.tenantId, job: 'pm-automation-purge' });
    return purgeWorkspaceAutomation(ctx);
}

/** Delete one workspace's idempotent requests past their 24 hours (`pm-api-idempotency-purge`, A37b). */
export async function runPmApiIdempotencyPurge(payload: { tenantId: string }): Promise<{ purged: number }> {
    const { buildTenantSystemJobContext } = await import('@/app-layer/context-system');
    const { purgeExpiredIdempotentRequests } = await import('@/app-layer/usecases/pm/api-idempotency');
    const ctx = await buildTenantSystemJobContext({ tenantId: payload.tenantId, job: 'pm-api-idempotency-purge' });
    return { purged: await purgeExpiredIdempotentRequests(ctx, new Date()) };
}

/** One attempt of one webhook delivery (`pm-webhook-delivery`, A37c). */
export async function runPmWebhookDelivery(payload: { tenantId: string; deliveryId: string }): Promise<AttemptOutcome> {
    const { buildTenantSystemJobContext } = await import('@/app-layer/context-system');
    const { attemptWebhookDelivery } = await import('@/app-layer/usecases/pm/webhook-delivery');
    const ctx = await buildTenantSystemJobContext({ tenantId: payload.tenantId, job: 'pm-webhook-delivery' });
    return attemptWebhookDelivery(ctx, payload.deliveryId);
}

/** Every quarter of an hour, one workspace's webhook upkeep (`pm-webhook-upkeep`, A37c, A37d). */
export async function runPmWebhookUpkeep(payload: { tenantId: string }): Promise<WebhookUpkeepResult> {
    const { buildTenantSystemJobContext } = await import('@/app-layer/context-system');
    const { maintainWebhookDeliveries } = await import('@/app-layer/usecases/pm/webhook-delivery');
    const ctx = await buildTenantSystemJobContext({ tenantId: payload.tenantId, job: 'pm-webhook-upkeep' });
    return maintainWebhookDeliveries(ctx);
}

/** Purge one workspace's webhook deliveries past the log's 30 days (`pm-webhook-purge`, A37d). */
export async function runPmWebhookPurge(payload: { tenantId: string }): Promise<{ purged: number }> {
    const { buildTenantSystemJobContext } = await import('@/app-layer/context-system');
    const { purgeWebhookDeliveries } = await import('@/app-layer/usecases/pm/webhook-delivery');
    const ctx = await buildTenantSystemJobContext({ tenantId: payload.tenantId, job: 'pm-webhook-purge' });
    return purgeWebhookDeliveries(ctx);
}

/** Read an import's file and plan every row (`pm-import-dry-run`, A39a), as the person who asked. */
export async function runPmImportDryRun(payload: { tenantId: string; importId: string }): Promise<ImportJobResult> {
    const { processImportDryRun } = await import('@/app-layer/usecases/pm/import-run');
    return processImportDryRun(payload);
}

/** One chunk of an import (`pm-import-write`, A39a), as the person who started or last resumed it. */
export async function runPmImportWrite(payload: { tenantId: string; importId: string; ordinal: number }): Promise<ImportJobResult> {
    const { processImportWrite } = await import('@/app-layer/usecases/pm/import-run');
    return processImportWrite(payload);
}

/** Undo an import (`pm-import-undo`, A39a), as the person who asked. */
export async function runPmImportUndo(payload: { tenantId: string; importId: string }): Promise<ImportJobResult> {
    const { processImportUndo } = await import('@/app-layer/usecases/pm/import-run');
    return processImportUndo(payload);
}

/** Every quarter of an hour, start one workspace's stuck import again, and delete what a stopped import left on the staging volume (`pm-import-watchdog`, A39a, #6906: the files' sweep does not run where only imports are open). */
export async function runPmImportWatchdog(payload: { tenantId: string }): Promise<{ restarted: number; leftovers: number }> {
    const { buildTenantSystemJobContext } = await import('@/app-layer/context-system');
    const { restartStuckImports } = await import('@/app-layer/usecases/pm/import-run');
    const { removeLeftovers } = await import('@/app-layer/usecases/pm/file-sweep');
    const ctx = await buildTenantSystemJobContext({ tenantId: payload.tenantId, job: 'pm-import-watchdog' });
    const { restarted } = await restartStuckImports(ctx);
    return { restarted, leftovers: await removeLeftovers() };
}

/** Delete one workspace's staged copies past their 30 days (`pm-import-staged-purge`, A39a). */
export async function runPmImportStagedPurge(payload: { tenantId: string }): Promise<{ purged: number; rows: number; abandoned: number }> {
    const { buildTenantSystemJobContext } = await import('@/app-layer/context-system');
    const { purgeStagedImports } = await import('@/app-layer/usecases/pm/import-run');
    const ctx = await buildTenantSystemJobContext({ tenantId: payload.tenantId, job: 'pm-import-staged-purge' });
    return purgeStagedImports(ctx);
}

/** Remove one workspace's import sources unused for 30 days, their credentials destroyed (`pm-import-source-expiry`, A39d). */
export async function runPmImportSourceExpiry(payload: { tenantId: string }): Promise<{ removed: number }> {
    const { buildTenantSystemJobContext } = await import('@/app-layer/context-system');
    const { removeUnusedImportSources } = await import('@/app-layer/usecases/pm/import-source');
    const ctx = await buildTenantSystemJobContext({ tenantId: payload.tenantId, job: 'pm-import-source-expiry' });
    return removeUnusedImportSources(ctx);
}

/** Bring the knowledge index up to date with one workspace's changed texts (`pm-knowledge-index`, 6.5b2). */
export async function runPmKnowledgeIndex(payload: { tenantId: string }): Promise<KnowledgeRunResult> {
    const { buildTenantSystemJobContext } = await import('@/app-layer/context-system');
    const { runKnowledgeIndex } = await import('@/app-layer/usecases/pm/knowledge-index');
    const ctx = await buildTenantSystemJobContext({ tenantId: payload.tenantId, job: 'pm-knowledge-index' });
    return runKnowledgeIndex(ctx);
}

/** Every night, find one workspace's texts the knowledge index does not know, and passages of no record (`pm-knowledge-upkeep`, 6.5b2). */
export async function runPmKnowledgeUpkeep(payload: { tenantId: string }): Promise<KnowledgeUpkeepResult | null> {
    const { buildTenantSystemJobContext } = await import('@/app-layer/context-system');
    const { keepKnowledgeIndex } = await import('@/app-layer/usecases/pm/knowledge-upkeep');
    const ctx = await buildTenantSystemJobContext({ tenantId: payload.tenantId, job: 'pm-knowledge-upkeep' });
    return keepKnowledgeIndex(ctx);
}

/**
 * Count the module's last whole week over these workspaces, as numbers on the Platform's
 * metrics (9.1). The one entry here that is no `pm-…` job: `module-weekly-numbers` is
 * Platform's, reads which workspaces hold the module and hands them over.
 */
export async function runPmWeeklyNumbers(input: { tenantIds: readonly string[] }): Promise<WeeklyNumbersOutcome> {
    const { countModuleWeek } = await import('@/app-layer/usecases/pm/weekly-numbers');
    return countModuleWeek(input);
}
