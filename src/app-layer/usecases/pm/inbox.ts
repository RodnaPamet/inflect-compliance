/**
 * The PM Inbox: what happened to the caller in the module (Islestone module
 * A12f; Islestone's `usecases/notification.ts`, sub-phase 2.7c, same licensor;
 * its owner decision 134). The rows are Platform's bells tagged with the
 * module (owner decision 812), and always the caller's own: every read and
 * write names their user id, so a row that is somebody else's changes nothing.
 *
 * A row is shown, and counted, only while the caller may still see what it is
 * about. The row names it in its key (`bellSubject`), so the record is asked
 * again on every read: a deleted item or page, one in a project out of the
 * caller's reach, a request once they no longer read intake, a status report once
 * they no longer read reports or its draft was thrown away (7.4c), a submitted
 * timesheet once they no longer approve weeks, and one's own once they no longer
 * record time are left out. A rule's notice is asked as the item or the page it is
 * about, and what is told about rules is for whoever still manages them (A35c). A webhook on hold is told to whoever still manages
 * webhooks (A37d). Of whatever else a bell speaks (a request, a rule, a webhook,
 * the person's own calendar or reply), the project it stands in is asked too, once
 * some project is private (8.4b).
 * A page can therefore be shorter than its limit; the cursor goes on from the
 * last row read, not the last one shown.
 *
 * The key is `pm.view`, which every role in the module holds, a guest's listed request
 * too (8.4g): their rows are those of the projects they are in. An API
 * key and an agent are refused (`NOT_A_PERSON`): the user a key names is the
 * one who created it, not the one asking.
 */
import { bellSubject, type StoredBell } from '@/app-layer/domain/pm/bell-key';
import { assertActingAsPerson } from '@/app-layer/policies/person-only.policies';
import { mayManageAutomations } from '@/app-layer/policies/pm/automation';
import { mayConnectCalendar } from '@/app-layer/policies/pm/calendar-sync';
import { mayReadChatConnections } from '@/app-layer/policies/pm/chat';
import { mayReadChecklists } from '@/app-layer/policies/pm/checklist';
import { mayImport } from '@/app-layer/policies/pm/import';
import { mayReadIntake } from '@/app-layer/policies/pm/intake';
import { mayReadPages } from '@/app-layer/policies/pm/page';
import { seesProject, visibleProjects } from '@/app-layer/policies/pm/project-visibility';
import { hasOwnWeek, mayApproveTime } from '@/app-layer/policies/pm/time';
import { mayReadStatusReports } from '@/app-layer/policies/pm/status-report';
import { mayManageWebhooks } from '@/app-layer/policies/pm/webhook';
import { mayReadWorkItems } from '@/app-layer/policies/pm/work-item';
import { mayViewWorkload } from '@/app-layer/policies/pm/workload';
import { ChecklistRecordRepository } from '@/app-layer/repositories/pm/ChecklistRecordRepository';
import { PageRepository } from '@/app-layer/repositories/pm/PageRepository';
import { INBOX_ORDER, PmInboxRepository, type InboxChange } from '@/app-layer/repositories/pm/PmInboxRepository';
import { StatusReportRepository } from '@/app-layer/repositories/pm/StatusReportRepository';
import { WorkItemRepository } from '@/app-layer/repositories/pm/WorkItemRepository';
import type { InboxQuery } from '@/app-layer/schemas/pm/notification.schemas';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { badRequest } from '@/lib/errors/types';
import { INBOX_COUNT_CAP, type InboxPageData } from '@/lib/modules/pm/inbox';
import type { PreferenceType } from '@/lib/modules/pm/notification-preferences';
import { runInPmContext, runInPmReadContext } from '@/lib/pm/db-context';
import { clampLimit, computeKeysetPage, decodeCursor, InvalidCursorError, type CursorPayload } from '@/lib/pm/pagination';

import { asksItsRecord, projectsOfBells } from './bell-projects';
import { assertPm } from './policy';

/** What an API key or an agent is refused, in the words of the refusal. */
const READING = 'Reading personal notifications';
const MARKING = 'Marking a personal notification read';

/** Pages read for one answer while every row of them is out of the caller's sight. */
const MAX_HIDDEN_PAGES = 5;

/** The rows whose record the caller may see now, in one read per kind of record however many rows. */
async function visibleOf<T extends StoredBell>(db: PrismaTx, ctx: RequestContext, rows: readonly T[]): Promise<T[]> {
    const named = rows.map((row) => ({ row, subject: bellSubject(row) }));
    const idsAbout = (about: 'workItem' | 'page' | 'checklistRecord' | 'statusReport') => [...new Set(named.flatMap(({ subject }) => (subject?.about === about ? [subject.id] : [])))];
    const v = await visibleProjects(ctx, db);
    const itemIds = mayReadWorkItems(ctx) ? idsAbout('workItem') : [];
    const items = itemIds.length > 0 ? await WorkItemRepository.findVisibleByIds(db, ctx, v, itemIds) : [];
    const pages = mayReadPages(ctx) ? await PageRepository.refsByIds(db, ctx, v, idsAbout('page')) : [];
    const records = mayReadChecklists(ctx) ? await ChecklistRecordRepository.refsByIds(db, ctx, v, idsAbout('checklistRecord')) : [];
    const reports = mayReadStatusReports(ctx) ? await StatusReportRepository.refsByIds(db, ctx, v, idsAbout('statusReport')) : [];
    const seen = { workItem: new Set(items.map((i) => i.id)), page: new Set(pages.map((p) => p.id)), checklistRecord: new Set(records.map((r) => r.id)), statusReport: new Set(reports.map((r) => r.id)) };
    const reads = { intakeRequest: mayReadIntake(ctx), timesheet: mayApproveTime(ctx), ownWeek: hasOwnWeek(ctx), ownTimeOff: mayViewWorkload(ctx), ownCalendar: mayConnectCalendar(ctx), ownReply: mayReadWorkItems(ctx), automationRules: mayManageAutomations(ctx), ruleWords: true, webhook: mayManageWebhooks(ctx), chatConnection: mayReadChatConnections(ctx), import: mayImport(ctx) };
    // Where every project is visible there is nothing to ask of the kinds whose record is not read here.
    const projects = v.kind === 'ALL' ? new Map<string, ReadonlySet<string>>() : await projectsOfBells(db, ctx, rows.filter((row) => !asksItsRecord(row)));
    const ofUnseen = (row: T) => [...(projects.get(row.dedupeKey!) ?? [])].some((id) => !seesProject(v, id));
    return named.filter(({ row, subject }) => subject !== null && !ofUnseen(row) && (subject.about === 'workItem' || subject.about === 'page' || subject.about === 'checklistRecord' || subject.about === 'statusReport' ? seen[subject.about].has(subject.id) : reads[subject.about])).map(({ row }) => row);
}

const unreadIn = async (db: PrismaTx, ctx: RequestContext) => (await visibleOf(db, ctx, await PmInboxRepository.unreadKeys(db, ctx, INBOX_COUNT_CAP))).length;

function cursorOf(cursor: string | undefined): CursorPayload | undefined {
    if (!cursor) return undefined;
    try {
        return decodeCursor(cursor, INBOX_ORDER);
    } catch (err) {
        if (err instanceof InvalidCursorError) throw badRequest('Invalid cursor');
        throw err;
    }
}

/** The gate of every act here: the module's key, and the person themselves, as Platform's own bell asks (`usecases/notification.ts`). */
async function assertMine(ctx: RequestContext, what: string, id?: string): Promise<void> {
    await assertPm(ctx, ['pm', 'view'], 'Notification', id);
    assertActingAsPerson(ctx, what);
}

/** The screen asks again as soon as a row was marked, so never a replica that may be behind. */
const AFTER_ITS_OWN_WRITES = { primary: true } as const;

/** One page of a view, newest first, with the unread count. */
export async function listPmInbox(ctx: RequestContext, query: InboxQuery): Promise<InboxPageData> {
    await assertMine(ctx, READING);
    const limit = clampLimit(query.limit);
    let cursor = cursorOf(query.cursor);
    return runInPmReadContext(ctx, async (db) => {
        const unreadCount = await unreadIn(db, ctx);
        for (let read = 1; ; read++) {
            // guardrail-allow: n+1 — goes on only past pages with nothing to show, at most MAX_HIDDEN_PAGES.
            const rows = await PmInboxRepository.page(db, ctx, { view: query.view, type: query.type, cursor, take: limit + 1 });
            const { items, pageInfo } = computeKeysetPage(rows, limit, INBOX_ORDER);
            // guardrail-allow: n+1 — one read for the page's records, bounded as above.
            const shown = await visibleOf(db, ctx, items);
            if (shown.length === 0 && pageInfo.nextCursor && read < MAX_HIDDEN_PAGES) {
                cursor = cursorOf(pageInfo.nextCursor);
                continue;
            }
            return {
                items: shown.map((r) => ({
                    id: r.id,
                    type: r.type as PreferenceType,
                    title: r.title,
                    message: r.message,
                    read: r.read,
                    archivedAt: r.archivedAt?.toISOString() ?? null,
                    linkUrl: r.linkUrl,
                    createdAt: r.createdAt.toISOString(),
                })),
                pageInfo,
                unreadCount,
            };
        }
    }, AFTER_ITS_OWN_WRITES);
}

/** The count beside the Inbox in the module's rail. */
export async function countPmInboxUnread(ctx: RequestContext): Promise<{ count: number }> {
    await assertMine(ctx, READING);
    return { count: await runInPmReadContext(ctx, (db) => unreadIn(db, ctx), AFTER_ITS_OWN_WRITES) };
}

/** Read or unread, Done or back in the Inbox. Another person's row, or another product's, changes nothing. */
export async function updatePmInboxRow(ctx: RequestContext, id: string, change: InboxChange): Promise<{ updated: number }> {
    await assertMine(ctx, MARKING, id);
    return { updated: await runInPmContext(ctx, (db) => PmInboxRepository.updateOne(db, ctx, id, change)) };
}

/** Everything unread in the caller's PM Inbox, read. The other products' bells are left as they are. */
export async function markPmInboxRead(ctx: RequestContext): Promise<{ updated: number }> {
    await assertMine(ctx, MARKING);
    return { updated: await runInPmContext(ctx, (db) => PmInboxRepository.markAllRead(db, ctx)) };
}
