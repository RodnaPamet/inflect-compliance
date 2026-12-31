/**
 * Who hears about a change in the PM module (Islestone module A12b to A12e;
 * Islestone's emitters in `work-item-shared.ts`, `intake-request.ts`,
 * `intake-jobs.ts` and `attachment-effects.ts`, same licensor; an agent session's (6.3b) are this module's own).
 *
 * A usecase says what happened, inside its transaction and next to its audit
 * entry (`ringAssigned`, `ringWaitingOn`, `ringDue`, `ringMentioned`, `ringCommentNotPosted`, `ringReview…`, `ringDelegate…`,
 * `ringWatchers`, `ringPageMentioned`, `ringPageCommented`, `ringIntakeReceived`, `ringIntakeWoken`, `ringTimesheet…`, `ringTimeOffChanged`, `ringCalendarChangeNotApplied`, `ringFileHeld`, `ringSignOffs`, `tellRecordCompleted`, `tellStatusReport`, `ringRuleHeld`, `ringLimitReached`, `ringWebhookHeld`, `ringChatConnectionStopped`, `ringChatChannelStopped`). Nothing is written there: the
 * bells of one transaction are gathered and written together after it
 * commits, in a transaction of their own, so a rolled-back change rings
 * nobody and a bell that fails never undoes the change (`deferAfterCommit`
 * logs it).
 *
 * Every recipient is checked when the bell is written, not when they were
 * assigned or began to watch: an ACTIVE member whose role in the module sees
 * the item's project, on a live item of a live, unarchived project. The
 * actor is never rung about what they did themselves. An assignment made by
 * an API key, an agent or a job is not the person's own act, so a repeat's
 * nightly copy does ring the owner it is assigned to. A due reminder is about
 * the date, not the act, so it reaches the actor too, and so does a review step
 * nobody is left to answer (A13a), which waits on its owners to act. The morning's
 * run reminds the same way of items due (`remindDue`) and of reviews due
 * (`remindReviewsDue`), and Monday's of a week not submitted (`remindToSubmit`).
 * An agent acts under its key's maker, who did nothing: what it asks or finishes
 * rings that person like any other.
 *
 * Each person's own choice, under the workspace's settings, is asked by the
 * writer (A12e). An assignment, "waiting on", a mention, a review asked of
 * somebody, an item returned and an agent session's bells are also emailed, in the same transaction as
 * their bells, to whoever takes that type at once (`mailPmNotices`); a choice
 * of the digest leaves the bell to it. A watcher who asked to hear of comments
 * hears one as itself, in place of "watched work item updated", in the bell, by
 * email or both (A38a; Islestone's decisions 714 and 755).
 */
import type { WebhookHold } from '@prisma/client';

import { epochDayToDate, todayIn } from '@/app-layer/domain/pm/schedule/calendar';
import { bellKeys, type NoticeAbout } from '@/app-layer/domain/pm/bell-key';
import { dueWindowOn, type DueWindow, type ReviewDueWindow } from '@/app-layer/domain/pm/work-item-due';
import { formatKey } from '@/app-layer/domain/pm/work-item-key';
import { isClosedCategory } from '@/app-layer/domain/pm/workflow-state';
import { writePmBells, type PmBell } from '@/app-layer/notifications/pm/bells';
import { readDeliveries, type DeliveryOf } from '@/app-layer/notifications/pm/deliveries';
import { mailAutomationNotice, mailPageMentioned, mailPmNotices, mailRecordCompleted, mailSignOffRequested, mailStatusReport, mailTimesheetReturned, pmHomeLink, type PmMailNotice } from '@/app-layer/notifications/pm/mail';
import { appLink } from '@/app-layer/notifications/app-link';
import { resolveListRecipients } from '@/app-layer/notifications/pm/recipient-list';
import { resolveTenantSlugForLinks, tenantPageLink } from '@/app-layer/notifications/tenant-link';
import { seesProject, seesTheWorkspacesOwn, visibleProjects } from '@/app-layer/policies/pm/project-visibility';
import { AutomationRuleRepository } from '@/app-layer/repositories/pm/AutomationRuleRepository';
import { ChecklistRecordRepository, type SignOffFacts } from '@/app-layer/repositories/pm/ChecklistRecordRepository';
import type { DelegateSessionRow } from '@/app-layer/repositories/pm/DelegateRepository';
import { FileRepository } from '@/app-layer/repositories/pm/FileRepository';
import { IntakeRepository } from '@/app-layer/repositories/pm/IntakeRepository';
import { PageRepository } from '@/app-layer/repositories/pm/PageRepository';
import { PageWatcherRepository } from '@/app-layer/repositories/pm/PageWatcherRepository';
import { PmMemberRepository } from '@/app-layer/repositories/pm/PmMemberRepository';
import { ProjectRepository } from '@/app-layer/repositories/pm/ProjectRepository';
import type { DueReviewRow } from '@/app-layer/repositories/pm/ReviewRepository';
import { TimesheetRepository } from '@/app-layer/repositories/pm/TimesheetRepository';
import { WorkItemRepository, type DueReminderRow } from '@/app-layer/repositories/pm/WorkItemRepository';
import { WorkItemWatcherRepository } from '@/app-layer/repositories/pm/WorkItemCollabRepository';
import { isPersonContext } from '@/app-layer/request-context-kind';
import type { RequestContext } from '@/app-layer/types';
import { readModuleAgentNames, readModuleAgents } from '@/app-layer/usecases/module-agents';
import { env } from '@/env';
import type { AutomationRuleHold } from '@prisma/client';
import type { PrismaTx } from '@/lib/db-context';
import type { PmPermissionSet } from '@/lib/modules/pm/contract/roles';
import { A_WORK_ITEM, PM_BELLS, SOMEBODY, agentForPerson, checklistRecordLabel, watchPhrase, type PmBellKind } from '@/lib/modules/pm/notification-sentences';
import { fillSentence } from '@/lib/notifications/sentence-template';
import { recordLabel } from '@/lib/notifications/stock-notifications';
import { logger } from '@/lib/observability/logger';
import { todayClock } from '@/lib/pm/clock';
import { runInPmContext } from '@/lib/pm/db-context';
import type { DelegateEndReason } from '@/lib/pm/delegate/types';
import { intakePath } from '@/lib/pm/intake/paths';
import { deferAfterCommit } from '@/lib/pm/live/collector';
import { statusReportPath, type StatusReportPeriod, type StatusReportSectionKey } from '@/lib/pm/status/report-types';
import { TIMESHEET_LIMITS } from '@/lib/pm/time/timesheets';

import { commentMailInTx, type CommentMail } from './comment-mail';
import { waitingProposalsBySession } from './delegate-proposals';

// ─── Work items ───────────────────────────────────────────────────────────

/** What kind of change a watcher hears about (Islestone's `WatcherActivityKind`). */
export type WatcherActivity = 'commented' | 'attached' | 'state_changed' | 'assigned' | 'updated' | 'answered' | 'reviewed';

/** What a review tells one person: its sentence, whom it reaches, and the row it is about (`about`), rung once each. */
interface ReviewEvent {
    kind: 'PM_WORK_ITEM_REVIEW';
    workItemId: string;
    sentence: 'PM_WORK_ITEM_REVIEW_REQUESTED' | 'PM_WORK_ITEM_REVIEW_STALLED' | 'PM_WORK_ITEM_REVIEW_RETURNED' | 'PM_WORK_ITEM_REVIEW_COMPLETED';
    userIds: readonly string[];
    about: string;
    /** Whom the sentence names (`who`); null when they are gone; absent when it names nobody. */
    byUserId?: string | null;
    params: Readonly<Record<string, string>>;
}

/** What a bell reads of an agent session. */
type DelegateSessionRef = Pick<DelegateSessionRow, 'id' | 'workItemId' | 'agentId' | 'startedByUserId' | 'startedByRuleId'>;

/**
 * What an agent session's end is told as, by its reason. Null rings nobody: the
 * item's own change ended it, by the hand of somebody who knows.
 */
const DELEGATE_ENDS = {
    FINISHED: 'PM_DELEGATE_ENDED_FINISHED',
    AGENT_FAILED: 'PM_DELEGATE_ENDED_FAILED',
    NOT_PICKED_UP: 'PM_DELEGATE_ENDED_SILENT',
    SILENT: 'PM_DELEGATE_ENDED_SILENT',
    KILLED: 'PM_DELEGATE_ENDED_STOPPED',
    AGENT_NOT_ACTIVE: 'PM_DELEGATE_ENDED_STOPPED',
    STARTER_NOT_AUTHORISED: 'PM_DELEGATE_ENDED_STARTER',
    // 6.3c, an agent that runs here. A run somebody stopped is an agent that was stopped; the item's page says which.
    NOT_STARTED: 'PM_DELEGATE_ENDED_FAILED',
    RUN_FAILED: 'PM_DELEGATE_ENDED_FAILED',
    ANSWER_WITHHELD: 'PM_DELEGATE_ENDED_FAILED',
    RUN_STOPPED: 'PM_DELEGATE_ENDED_STOPPED',
    ENDED_BY_PERSON: 'PM_DELEGATE_ENDED_PERSON',
    ASSIGNEE_CHANGED: null,
    ASSIGNEE_REMOVED: null,
    DELEGATE_CHANGED: null,
    ITEM_CLOSED: null,
    ITEM_DELETED: null,
} as const satisfies Record<DelegateEndReason, PmBellKind | null>;

/** What happened to an agent session on the item (6.3b), in the words of an agent with a name; each has its `_UNNAMED` twin. */
interface DelegateEvent {
    kind: 'PM_DELEGATE';
    workItemId: string;
    type: 'PM_DELEGATE_STARTED' | 'PM_DELEGATE_QUESTION' | 'PM_DELEGATE_ENDED';
    sentence: 'PM_DELEGATE_STARTED' | 'PM_DELEGATE_STARTED_RULE' | 'PM_DELEGATE_QUESTION' | 'PM_DELEGATE_HELD' | 'PM_DELEGATE_ENDED_ASKER' | NonNullable<(typeof DELEGATE_ENDS)[DelegateEndReason]>;
    session: DelegateSessionRef;
    /** The session's id, and a question's number or a held run's request after it: what each bell is written once for. */
    event: string;
    /** The person whose act it is, whom the sentence names and nobody rings; null for an agent's or the job's. */
    byUserId: string | null;
}

type WorkItemEvent =
    | ReviewEvent
    | DelegateEvent
    | { kind: 'PM_WORK_ITEM_ASSIGNED' | 'PM_WORK_ITEM_WAITING_ON'; workItemId: string; userId: string; unattended?: boolean }
    | { kind: 'PM_WORK_ITEM_DUE'; workItemId: string }
    | { kind: 'PM_WORK_ITEM_MENTIONED'; workItemId: string; commentId: string | null; userId: string }
    | { kind: 'PM_WORK_ITEM_WATCH_UPDATE'; workItemId: string; activity: WatcherActivity; detail: string; eventId?: string; skip?: readonly string[] };

/** The events of each open transaction, by its client: one write of bells per commit, whatever the number of items. */
const GATHERED = new WeakMap<object, WorkItemEvent[]>();

function gather(db: PrismaTx, ctx: RequestContext, event: WorkItemEvent): void {
    const gathered = GATHERED.get(db);
    if (gathered) {
        gathered.push(event);
        return;
    }
    const events = [event];
    if (deferAfterCommit(db, ctx.tenantId, () => writeWorkItemBells(ctx, events))) GATHERED.set(db, events);
}

/**
 * The item is now `userId`'s. Nobody, when they assigned it to themselves.
 * `unattended`: a job makes this write as `ctx`'s person, who did nothing now
 * (a repeat's copy, made as the rule's owner).
 */
export function ringAssigned(db: PrismaTx, ctx: RequestContext, workItemId: string, userId: string | null, unattended = false): void {
    if (!userId || (userId === ctx.userId && !unattended && isPersonContext(ctx))) return;
    gather(db, ctx, { kind: 'PM_WORK_ITEM_ASSIGNED', workItemId, userId, unattended });
}

/** The item waits on `userId`. Nobody, when they named themselves. Never makes them accountable (ADR 0003 §1). */
export function ringWaitingOn(db: PrismaTx, ctx: RequestContext, workItemId: string, userId: string | null): void {
    if (!userId || userId === ctx.userId) return;
    gather(db, ctx, { kind: 'PM_WORK_ITEM_WAITING_ON', workItemId, userId });
}

/**
 * The item's due date, assignee or waited-on person is new: when it is due in
 * seven days, tomorrow or today, its people are reminded now, since the
 * morning's run (`remindDue`) has passed. The one who made the change is
 * reminded too, as Islestone does (its decision 137 for the person waited on).
 */
export function ringDue(db: PrismaTx, ctx: RequestContext, workItemId: string, dueDate: Date | null | undefined): void {
    if (!dueDate || !dueWindowOn(dueDate, dueToday())) return;
    gather(db, ctx, { kind: 'PM_WORK_ITEM_DUE', workItemId });
}

/**
 * A comment (`commentId`), or the item's description, newly mentions these
 * people: `recordMentionsInTx` names them, never the author. The bell says who
 * mentioned them and where, never the text (Islestone's decision 130). Once a
 * day per source and person.
 */
export function ringMentioned(db: PrismaTx, ctx: RequestContext, workItemId: string, commentId: string | null, userIds: readonly string[]): void {
    for (const userId of userIds) gather(db, ctx, { kind: 'PM_WORK_ITEM_MENTIONED', workItemId, commentId, userId });
}

/** A review step as its bells name it. */
interface ReviewStepRef {
    id: string;
    name: string;
}

/**
 * A review step opened, or a person was added to an open one (A13a): its
 * reviewers are asked, by whoever sent the round. Nobody is rung for a review
 * they asked of themselves in this act.
 */
export function ringReviewRequested(db: PrismaTx, ctx: RequestContext, workItemId: string, step: ReviewStepRef, userIds: readonly string[], byUserId: string | null): void {
    const asked = userIds.filter((id) => !(id === ctx.userId && id === byUserId));
    gatherReview(db, ctx, { workItemId, sentence: 'PM_WORK_ITEM_REVIEW_REQUESTED', userIds: asked, about: step.id, byUserId, params: { step: step.name } });
}

/** An open review step has nobody left to answer: its owners hear it, the one whose act left it so included, since it waits on them. */
export function ringReviewStalled(db: PrismaTx, ctx: RequestContext, workItemId: string, step: ReviewStepRef, ownerIds: readonly string[]): void {
    gatherReview(db, ctx, { workItemId, sentence: 'PM_WORK_ITEM_REVIEW_STALLED', userIds: ownerIds, about: step.id, params: { step: step.name } });
}

/** A reviewer returned the item: its assignee and whoever sent the round hear who and at which step, never the text. */
export function ringReviewReturned(db: PrismaTx, ctx: RequestContext, workItemId: string, step: ReviewStepRef, ownerIds: readonly string[]): void {
    const userIds = ownerIds.filter((id) => id !== ctx.userId);
    gatherReview(db, ctx, { workItemId, sentence: 'PM_WORK_ITEM_REVIEW_RETURNED', userIds, about: step.id, byUserId: ctx.userId, params: { step: step.name } });
}

/** A round completed: the item's assignee and whoever sent the round hear it. */
export function ringReviewCompleted(db: PrismaTx, ctx: RequestContext, workItemId: string, round: { id: string; number: number }, ownerIds: readonly string[]): void {
    const userIds = ownerIds.filter((id) => id !== ctx.userId);
    gatherReview(db, ctx, { workItemId, sentence: 'PM_WORK_ITEM_REVIEW_COMPLETED', userIds, about: round.id, params: { round: String(round.number) } });
}

function gatherReview(db: PrismaTx, ctx: RequestContext, event: Omit<ReviewEvent, 'kind'>): void {
    if (event.userIds.length > 0) gather(db, ctx, { kind: 'PM_WORK_ITEM_REVIEW', ...event });
}

/**
 * The item was handed to an agent (6.3b): its assignee hears who did it, and to which
 * agent, unless they did it themselves. Where a rule did (6.3d) they hear which, also
 * when the agent works with their own rights: the rule acted, not they.
 */
export function ringDelegateStarted(db: PrismaTx, ctx: RequestContext, session: DelegateSessionRef): void {
    const byRule = session.startedByRuleId !== null;
    gatherDelegate(db, ctx, session, { type: 'PM_DELEGATE_STARTED', sentence: byRule ? 'PM_DELEGATE_STARTED_RULE' : 'PM_DELEGATE_STARTED', event: session.id, byUserId: byRule ? null : ctx.userId });
}

/** The agent asks something (6.3b) and waits for the answer: whoever handed the item over and its assignee hear that it does, never what it asks. `seq`: the question's number. */
export function ringDelegateQuestion(db: PrismaTx, ctx: RequestContext, session: DelegateSessionRef, seq: number): void {
    gatherDelegate(db, ctx, session, { type: 'PM_DELEGATE_QUESTION', sentence: 'PM_DELEGATE_QUESTION', event: `${session.id}:${seq}`, byUserId: null });
}

/**
 * The AI safety check stopped the agent's run, which waits for a person: whoever handed
 * the item over and its assignee hear that it did, never at what. Told as a question is,
 * since the agent goes no further by itself either.
 */
export function ringDelegateHeld(db: PrismaTx, ctx: RequestContext, session: DelegateSessionRef, requestId: string): void {
    gatherDelegate(db, ctx, session, { type: 'PM_DELEGATE_QUESTION', sentence: 'PM_DELEGATE_HELD', event: `${session.id}:held:${requestId}`, byUserId: null });
}

/**
 * An agent session ended (6.3b): whoever handed the item over and its assignee hear
 * how. A person who stopped the agent is named, and hears nothing of their own act.
 */
export function ringDelegateEnded(db: PrismaTx, ctx: RequestContext, session: DelegateSessionRef, reason: DelegateEndReason): void {
    // A rule handed it over, so whose rights those were is said, not that they did it (6.3d).
    const sentence = reason === 'STARTER_NOT_AUTHORISED' && session.startedByRuleId ? 'PM_DELEGATE_ENDED_ASKER' : DELEGATE_ENDS[reason];
    if (sentence) gatherDelegate(db, ctx, session, { type: 'PM_DELEGATE_ENDED', sentence, event: session.id, byUserId: reason === 'ENDED_BY_PERSON' ? ctx.userId : null });
}

function gatherDelegate(db: PrismaTx, ctx: RequestContext, session: DelegateSessionRef, event: Omit<DelegateEvent, 'kind' | 'workItemId' | 'session'>): void {
    gather(db, ctx, { kind: 'PM_DELEGATE', workItemId: session.workItemId, session, ...event });
}

/**
 * Whom an agent session's event is told, each once: whoever handed the item over
 * and its assignee as the bell is written, never the person who did it. Where it
 * ended because the first may no longer hand work over, the assignee alone. So too
 * where a rule handed it over: whoever the rule asks as is told what the agent asks
 * and how it ends, not each time the rule runs.
 */
const ASSIGNEE_ALONE: ReadonlySet<DelegateEvent['sentence']> = new Set(['PM_DELEGATE_STARTED_RULE', 'PM_DELEGATE_ENDED_STARTER', 'PM_DELEGATE_ENDED_ASKER']);

function delegatePeople(e: DelegateEvent, item: Pick<DueReminderRow, 'assigneeId'>): string[] {
    const people = [ASSIGNEE_ALONE.has(e.sentence) ? null : e.session.startedByUserId, item.assigneeId];
    return [...new Set(people)].filter((id): id is string => id !== null && id !== e.byUserId);
}

/**
 * Something happened to the item its watchers want to hear: a phrase of
 * `watchPhrase` / `dateChangePhrase`, never a comment's or a description's
 * text. `eventId` names an event of its own (a comment, or one person's files of
 * one hour); every other change
 * is told apart by the item's version, and by its words among the changes of one
 * write. A title or description edit rings
 * nobody: a bell for every save teaches people to ignore the bell. `skip`: the
 * people the same write mentions, who hear that instead; a person the same
 * write tells about the item's review hears that instead too. So does one told
 * that a comment handed their item to an agent (6.3d): one act, one bell. Who
 * asked to hear of comments as themselves is still told of that one, which the
 * other bell says nothing of.
 */
export function ringWatchers(
    db: PrismaTx,
    ctx: RequestContext,
    workItemId: string,
    activity: WatcherActivity,
    detail: string,
    { eventId, skip }: { eventId?: string; skip?: readonly string[] } = {},
): void {
    gather(db, ctx, { kind: 'PM_WORK_ITEM_WATCH_UPDATE', workItemId, activity, detail, ...(eventId ? { eventId } : {}), ...(skip?.length ? { skip } : {}) });
}

/** Who did it, as a bell and its mail name them to a reader: the person, and before them the agent that did it for them by itself (6.3e), without its name to a guest (8.4f). */
async function whoDidIt(db: PrismaTx, ctx: RequestContext, person: string | null, isGuest: (userId: string) => boolean): Promise<(userId: string) => string | null> {
    if (ctx.pmVia?.via !== 'agent-automatic') return () => person;
    const agent = (await readModuleAgentNames(db, ctx, [ctx.pmVia.agentId])).get(ctx.pmVia.agentId) ?? null;
    return (userId) => agentForPerson(isGuest(userId) ? null : agent, person);
}

async function writeWorkItemBells(ctx: RequestContext, events: readonly WorkItemEvent[]): Promise<void> {
    await runInPmContext(ctx, async (db) => {
        const ids = [...new Set(events.map((e) => e.workItemId))];
        const items = new Map((await WorkItemRepository.listForFanOut(db, ctx, ids)).map((i) => [i.id, i]));
        const watched = [...new Set(events.filter((e) => e.kind === 'PM_WORK_ITEM_WATCH_UPDATE').map((e) => e.workItemId))].filter((id) => items.has(id));
        const watchers = (await WorkItemWatcherRepository.listByWorkItemIds(db, ctx, watched)).filter((w) => w.userId !== ctx.userId);
        const due = [...new Set(events.filter((e) => e.kind === 'PM_WORK_ITEM_DUE').map((e) => e.workItemId))].flatMap((id) => items.get(id) ?? []);
        const named = events.flatMap((e) => {
            if (e.kind !== 'PM_DELEGATE') return 'userId' in e ? [e.userId] : 'userIds' in e ? e.userIds : [];
            const item = items.get(e.workItemId);
            return item ? delegatePeople(e, item) : [];
        });
        const sight = await PmMemberRepository.activeSight(db, ctx, [...named, ...watchers.map((w) => w.userId), ...due.flatMap(duePeople)]);
        // An item tells only who sees its project, asked as the bell is written (8.4a).
        const reaches: Reaches = (item, userId) => seesProject(sight.get(userId), item.projectId);
        if (sight.size === 0) return;

        const slug = await resolveTenantSlugForLinks(db, ctx);
        const day = new Date().toISOString().slice(0, 10);
        // Whom an act names is told who did it; a job and a key are nobody.
        const senders = events.flatMap((e) => (e.kind === 'PM_WORK_ITEM_REVIEW' && e.byUserId ? [e.byUserId] : []));
        const toldOfReview = (itemId: string, userId: string) => events.some((e) => e.kind === 'PM_WORK_ITEM_REVIEW' && e.workItemId === itemId && e.userIds.includes(userId));
        const watchersOf = (e: WatchEvent) => watchers.filter((w) => w.workItemId === e.workItemId && reaches(items.get(w.workItemId)!, w.userId) && !e.skip?.includes(w.userId) && !toldOfReview(e.workItemId, w.userId)).map((w) => w.userId);
        const comments = await commentsToTell(db, ctx, events.flatMap((e) => (items.has(e.workItemId) ? [{ event: e, item: items.get(e.workItemId)! }] : [])), reaches, watchersOf);
        const mailedWatchers = [...comments.values()].flatMap((c) => c.mailed);
        const contacts = named.length + comments.size > 0 ? await PmMemberRepository.contactsOf(db, ctx, [...named, ...senders, ...mailedWatchers, ctx.userId]) : new Map();
        const isGuest = (userId: string) => {
            const seen = sight.get(userId);
            return seen !== undefined && !seesTheWorkspacesOwn(seen);
        };
        const by = await whoDidIt(db, ctx, contacts.get(ctx.userId)?.name ?? null, isGuest);
        const agents = await readModuleAgents(db, ctx, events.flatMap((e) => (e.kind === 'PM_DELEGATE' ? [e.session.agentId] : [])));
        const waiting = await waitingProposalsBySession(db, ctx, events.flatMap((e) => (e.kind === 'PM_DELEGATE' && e.type === 'PM_DELEGATE_ENDED' ? [e.session.id] : [])));
        const rules = await AutomationRuleRepository.namesByIds(db, ctx, { kind: 'ALL' }, events.flatMap((e) => (e.kind === 'PM_DELEGATE' && e.sentence === 'PM_DELEGATE_STARTED_RULE' ? (e.session.startedByRuleId ?? []) : [])));
        // One write may change several fields, as an approved proposal does (6.2c): one version, and a bell for each.
        const saidOf = (e: WatchEvent) => [...new Set(events.flatMap((x) => (x.kind === e.kind && x.workItemId === e.workItemId && x.activity === e.activity && !x.eventId ? [x.detail] : [])))];
        const changeOf = (e: WatchEvent, version: number) => {
            const at = saidOf(e).indexOf(e.detail);
            return at > 0 ? `v${version}:${at + 1}` : `v${version}`;
        };
        const bells: PmBell[] = dueBells(ctx, due, dueToday(), reaches, slug);
        const mails: PmMailNotice[] = [];
        for (const e of events) {
            const item = items.get(e.workItemId);
            if (!item || e.kind === 'PM_WORK_ITEM_DUE') continue;
            const { key, label, linkUrl } = itemWords(item, slug);
            const mailed = { userId: 'userId' in e ? e.userId : '', item: { id: item.id, key, title: item.title, typeName: item.type.name }, path: linkUrl };
            if (e.kind === 'PM_WORK_ITEM_MENTIONED') {
                if (!reaches(item, e.userId)) continue;
                bells.push({
                    kind: e.commentId ? 'PM_WORK_ITEM_MENTIONED_COMMENT' : 'PM_WORK_ITEM_MENTIONED_DESCRIPTION',
                    userId: e.userId,
                    params: { who: by(e.userId) ?? SOMEBODY, label },
                    linkUrl,
                    dedupeKey: bellKeys.mentioned(ctx.tenantId, item.id, e.commentId ?? 'description', e.userId, day),
                });
                mails.push({ kind: e.kind, ...mailed, who: by(e.userId), commentId: e.commentId, ...carried(comments.get(e.commentId ?? ''), e.userId) });
                continue;
            }
            if (e.kind === 'PM_WORK_ITEM_REVIEW') {
                const params = { label, ...e.params, ...(e.byUserId === undefined ? {} : { who: contacts.get(e.byUserId ?? '')?.name ?? SOMEBODY }) };
                for (const userId of e.userIds) {
                    if (!reaches(item, userId)) continue;
                    bells.push({ kind: e.sentence, userId, params, linkUrl, dedupeKey: bellKeys.review(ctx.tenantId, e.sentence, item.id, e.about, userId) });
                    // A step left with nobody and a completion are in the bell only (Islestone's decision 161).
                    if (e.sentence !== 'PM_WORK_ITEM_REVIEW_REQUESTED' && e.sentence !== 'PM_WORK_ITEM_REVIEW_RETURNED') continue;
                    mails.push({ kind: e.sentence, ...mailed, userId, who: contacts.get(e.byUserId ?? '')?.name ?? null, step: { id: e.about, name: e.params.step! } });
                }
                continue;
            }
            if (e.kind === 'PM_DELEGATE') {
                const named = agents.get(e.session.agentId)?.name.trim();
                // Ended, with proposals that wait (6.3e): its assignee decides them, so they are told of those, and
                // not also how it ended, which the page they open says. One end, one bell.
                const left = e.type === 'PM_DELEGATE_ENDED' ? (waiting.get(e.session.id) ?? 0) : 0;
                for (const userId of delegatePeople(e, item)) {
                    if (!reaches(item, userId)) continue;
                    const agent = isGuest(userId) ? undefined : named;
                    const decides = left > 0 && userId === item.assigneeId;
                    const sentence = decides ? ('PM_DELEGATE_ENDED_PROPOSALS' as const) : e.sentence;
                    const kind: PmBellKind = agent ? sentence : `${sentence}_UNNAMED`;
                    const params: Record<string, string> = { ...(agent ? { agent } : {}), ...(decides ? { count: String(left) } : e.byUserId ? { who: by(userId) ?? SOMEBODY } : {}) };
                    // A rule is archived and never deleted, so it has its name.
                    if (e.sentence === 'PM_DELEGATE_STARTED_RULE') params.rule = rules.get(e.session.startedByRuleId ?? '') ?? '-';
                    // The email names the item apart, with its type, as every other does.
                    const session = { event: e.event, title: PM_BELLS[kind].title, message: fillSentence(PM_BELLS[kind].body, { ...params, label: A_WORK_ITEM }) };
                    bells.push({ kind, userId, params: { ...params, label }, linkUrl, dedupeKey: bellKeys.delegate(ctx.tenantId, e.type, item.id, e.event, userId) });
                    mails.push({ kind: e.type, ...mailed, userId, who: null, session });
                }
                continue;
            }
            if (e.kind !== 'PM_WORK_ITEM_WATCH_UPDATE') {
                if (!reaches(item, e.userId)) continue;
                bells.push({ kind: e.kind, userId: e.userId, params: { label }, linkUrl, dedupeKey: bellKeys.named(ctx.tenantId, e.kind, item.id, e.userId, day) });
                mails.push({ kind: e.kind, ...mailed, who: isPersonContext(ctx) && !e.unattended ? by(e.userId) : null });
                continue;
            }
            const comment = e.activity === 'commented' && e.eventId ? { id: e.eventId, told: comments.get(e.eventId) } : null;
            const handedOver = events.flatMap((x) => (x.kind === 'PM_DELEGATE' && x.type === 'PM_DELEGATE_STARTED' && x.workItemId === item.id ? delegatePeople(x, item) : []));
            for (const userId of watchersOf(e)) {
                if (comment?.told?.deliveryOf(userId, 'PM_WORK_ITEM_COMMENTED').inApp) {
                    bells.push({ kind: 'PM_WORK_ITEM_COMMENTED', userId, params: { who: by(userId) ?? SOMEBODY, label }, linkUrl, dedupeKey: bellKeys.commented(ctx.tenantId, item.id, comment.id, userId) });
                } else if (!comment || !handedOver.includes(userId)) {
                    bells.push({ kind: e.kind, userId, params: { label, detail: e.detail }, linkUrl, dedupeKey: bellKeys.watched(ctx.tenantId, item.id, userId, e.activity, e.eventId ?? changeOf(e, item.version)) });
                }
                if (comment?.told?.mailed.includes(userId)) mails.push({ kind: 'PM_WORK_ITEM_COMMENTED', ...mailed, userId, who: by(userId), commentId: comment.id, ...carried(comment.told, userId) });
            }
        }
        const { deliveryOf } = await writePmBells(db, ctx.tenantId, bells);
        // The watchers a comment is mailed to were chosen above, whatever their bell.
        await mailPmNotices(db, ctx, mails, (userId, type) => (type === 'PM_WORK_ITEM_COMMENTED' ? commentDelivery(comments, userId) : null) ?? deliveryOf(userId, type), contacts, slug);
    });
}

/** Whether an item's news may reach somebody: an ACTIVE member who sees its project. */
type Reaches = (item: Pick<DueReminderRow, 'projectId'>, userId: string) => boolean;

type WatchEvent = Extract<WorkItemEvent, { kind: 'PM_WORK_ITEM_WATCH_UPDATE' }>;

/** A comment some of these events are about: each person's choices for it, the watchers mailed at once, and what those emails carry. */
interface CommentToTell {
    deliveryOf: DeliveryOf;
    mailed: string[];
    mail: CommentMail;
}

/**
 * The comments of these events, by id: which watchers take a comment as itself,
 * and what each email about it carries. Read before any bell is written, since
 * a reply address locks the item, then the people. An API key's and a rule's
 * comment are told as a person's.
 */
async function commentsToTell(db: PrismaTx, ctx: RequestContext, events: ReadonlyArray<{ event: WorkItemEvent; item: DueReminderRow }>, reaches: Reaches, watchersOf: (e: WatchEvent) => string[]): Promise<Map<string, CommentToTell>> {
    const byComment = new Map<string, { item: DueReminderRow; mentioned: string[]; watchers: string[] }>();
    const of = (id: string, item: DueReminderRow) => {
        const known = byComment.get(id) ?? { item, mentioned: [], watchers: [] };
        byComment.set(id, known);
        return known;
    };
    for (const { event: e, item } of events) {
        if (e.kind === 'PM_WORK_ITEM_MENTIONED' && e.commentId && reaches(item, e.userId)) of(e.commentId, item).mentioned.push(e.userId);
        if (e.kind === 'PM_WORK_ITEM_WATCH_UPDATE' && e.activity === 'commented' && e.eventId) of(e.eventId, item).watchers.push(...watchersOf(e));
    }
    const told = new Map<string, CommentToTell>();
    for (const [id, { item, mentioned, watchers }] of byComment) {
        if (mentioned.length + watchers.length === 0) continue;
        // guardrail-allow: n+1 — one per comment written in one transaction, which is one comment.
        const deliveryOf = await readDeliveries(db, ctx.tenantId, [...mentioned, ...watchers], ['PM_WORK_ITEM_MENTIONED', 'PM_WORK_ITEM_COMMENTED']);
        const mailed = watchers.filter((u) => deliveryOf(u, 'PM_WORK_ITEM_COMMENTED').email === 'IMMEDIATE');
        const atOnce = [...mentioned.filter((u) => deliveryOf(u, 'PM_WORK_ITEM_MENTIONED').email === 'IMMEDIATE'), ...mailed];
        // guardrail-allow: n+1 — as above.
        told.set(id, { deliveryOf, mailed, mail: await commentMailInTx(db, ctx, item, id, atOnce) });
    }
    return told;
}

/** One person's choice for a comment, once some comment is mailed to them. */
const commentDelivery = (comments: ReadonlyMap<string, CommentToTell>, userId: string) => [...comments.values()].find((c) => c.mailed.includes(userId))?.deliveryOf(userId, 'PM_WORK_ITEM_COMMENTED') ?? null;

/** What the email about a comment carries to one person: its text, and their own reply address. */
const carried = (told: CommentToTell | undefined, userId: string): Pick<PmMailNotice, 'comment' | 'replyTo'> => (told?.mail.text ? { comment: told.mail.text, replyTo: told.mail.replyTo.get(userId) } : {});

/** Why a member's emailed reply was not posted, as their bell says it. */
export type CommentNotPostedReason = 'UNVERIFIED' | 'NOT_ALLOWED' | 'ITEM_UNAVAILABLE' | 'NO_CONTENT';

/**
 * A member's own emailed reply could not be posted (A38a; Islestone's decision
 * 757): one bell per reply, never the reply's text and never an email. The item
 * is named, and opens, only while it is live and they still see it. Somebody
 * Islestone is closed to, for want of a seat (8.1d) or of a role in it, is rung
 * nothing: there is no page they could open to do anything about it.
 */
export function ringCommentNotPosted(db: PrismaTx, ctx: RequestContext, reply: { inboundId: string; userId: string; workItemId: string; reason: CommentNotPostedReason }): void {
    deferAfterCommit(db, ctx.tenantId, () =>
        runInPmContext(ctx, async (after) => {
            const sight = (await PmMemberRepository.activeSight(after, ctx, [reply.userId])).get(reply.userId);
            if (!sight) return;
            const [item] = await WorkItemRepository.listForFanOut(after, ctx, [reply.workItemId]);
            const sees = item !== undefined && seesProject(sight, item.projectId);
            const { label, linkUrl } = item && sees ? itemWords(item, await resolveTenantSlugForLinks(after, ctx)) : { label: A_WORK_ITEM, linkUrl: null };
            await writePmBells(after, ctx.tenantId, [
                { kind: `PM_EMAIL_COMMENT_NOT_POSTED_${reply.reason}`, userId: reply.userId, params: { label }, linkUrl, dedupeKey: bellKeys.commentNotPosted(ctx.tenantId, reply.inboundId, reply.userId) },
            ]);
        }).then(() => undefined),
    );
}

/** How a bell names an item, and where it leads. */
function itemWords(item: { title: string; number: number; project: { keyPrefix: string } }, slug: string | null) {
    const key = formatKey(item.project.keyPrefix, item.number);
    return { key, label: recordLabel(item.title, key), linkUrl: tenantPageLink(slug, `/pm/work-items/${encodeURIComponent(key)}`) };
}

// ─── The due reminder ─────────────────────────────────────────────────────

/** Whose reminder it is decides its words: the assignee's, or those of the person the item waits on. */
const DUE_KINDS: Readonly<Record<'assignee' | 'waitingOn', Readonly<Record<DueWindow, PmBellKind>>>> = {
    assignee: { WEEK: 'PM_WORK_ITEM_DUE_WEEK', DAY: 'PM_WORK_ITEM_DUE_DAY', TODAY: 'PM_WORK_ITEM_DUE_TODAY' },
    waitingOn: { WEEK: 'PM_WORK_ITEM_WAITING_ON_DUE_WEEK', DAY: 'PM_WORK_ITEM_WAITING_ON_DUE_DAY', TODAY: 'PM_WORK_ITEM_WAITING_ON_DUE_TODAY' },
};

/** Today for a due date: the date in `NOTIFICATIONS_TZ`, through the clock seam, as a date-only value. */
export function dueToday(now: Date = new Date()): Date {
    const tz = env.NOTIFICATIONS_TZ;
    return epochDayToDate(todayIn(tz, todayClock(tz, now)));
}

const duePeople = (item: DueReminderRow): string[] => [item.assigneeId, item.waitingOnUserId].filter((id): id is string => id !== null);

/**
 * The reminders of the open items on a window `today`: the assignee's, and one
 * to the person the item waits on, in the assignee's words alone when they are
 * the same person. An item's window rings a person once, whichever of the
 * morning's run and a change came first.
 */
function dueBells(ctx: RequestContext, items: readonly DueReminderRow[], today: Date, reaches: Reaches, slug: string | null): PmBell[] {
    const day = today.toISOString().slice(0, 10);
    return items.flatMap((item) => {
        const window = item.dueDate && !isClosedCategory(item.stateCategory) ? dueWindowOn(item.dueDate, today) : null;
        if (!window) return [];
        const { label, linkUrl } = itemWords(item, slug);
        const bell = (role: keyof typeof DUE_KINDS, userId: string | null): PmBell[] =>
            userId && reaches(item, userId)
                ? [{ kind: DUE_KINDS[role][window], userId, params: { label }, linkUrl, dedupeKey: bellKeys.due(ctx.tenantId, window, item.id, userId, day) }]
                : [];
        return [...bell('assignee', item.assigneeId), ...bell('waitingOn', item.waitingOnUserId === item.assigneeId ? null : item.waitingOnUserId)];
    });
}

/** Remind the people of one page of items on a window `today` (the morning's run, `./work-item-due.ts`). Answers how many were new. */
export async function remindDue(db: PrismaTx, ctx: RequestContext, items: readonly DueReminderRow[], today: Date): Promise<number> {
    const sight = await PmMemberRepository.activeSight(db, ctx, items.flatMap(duePeople));
    if (sight.size === 0) return 0;
    return (await writePmBells(db, ctx.tenantId, dueBells(ctx, items, today, (item, userId) => seesProject(sight.get(userId), item.projectId), await resolveTenantSlugForLinks(db, ctx)))).count;
}

/** A review step's window in words. */
const REVIEW_DUE_KINDS: Readonly<Record<ReviewDueWindow, PmBellKind>> = {
    TODAY: 'PM_WORK_ITEM_REVIEW_DUE_TODAY',
    NEXT: 'PM_WORK_ITEM_REVIEW_DUE_NEXT',
    OVERDUE: 'PM_WORK_ITEM_REVIEW_DUE_OVERDUE',
};

/**
 * Remind the reviewers of one page still asked in a step on a window (A13c, the
 * morning's run). A step's due day is fixed when it opens, so each window
 * rings a person once, "overdue" included, however many mornings pass.
 * Answers how many were new.
 */
export async function remindReviewsDue(db: PrismaTx, ctx: RequestContext, due: ReadonlyArray<{ row: DueReviewRow; window: ReviewDueWindow }>): Promise<number> {
    const sight = await PmMemberRepository.activeSight(db, ctx, due.map((d) => d.row.userId));
    if (sight.size === 0) return 0;
    const slug = await resolveTenantSlugForLinks(db, ctx);
    const bells = due
        .filter((d) => seesProject(sight.get(d.row.userId), d.row.workItem.projectId))
        .map(({ row, window }): PmBell => {
            const { label, linkUrl } = itemWords(row.workItem, slug);
            return { kind: REVIEW_DUE_KINDS[window], userId: row.userId, params: { label, step: row.step.name }, linkUrl, dedupeKey: bellKeys.reviewDue(ctx.tenantId, window, row.workItem.id, row.stepId, row.userId) };
        });
    return (await writePmBells(db, ctx.tenantId, bells)).count;
}

// ─── Pages ────────────────────────────────────────────────────────────────

/** A page as its bells and emails name it, while whoever acts still reads it, its path opening the comment named; null once it is gone. */
async function pageForBells(db: PrismaTx, ctx: RequestContext, pageId: string, commentId: string | null) {
    const [page] = await PageRepository.refsByIds(db, ctx, await visibleProjects(ctx, db), [pageId]);
    if (!page) return null;
    const at = commentId ? `?comment=${encodeURIComponent(commentId)}` : '';
    return { ...page, path: tenantPageLink(await resolveTenantSlugForLinks(db, ctx), `/pm/pages/${encodeURIComponent(page.id)}${at}`) };
}

/**
 * A page, or a comment on it (`commentId`, A26b), newly mentions these people:
 * `recordPageMentionsInTx` or the comment's write names them, as the write of
 * `ctx`'s person, never that person. Each who may still read the page hears who
 * and which page, never the text, once a day per source, with an email at once
 * unless they chose otherwise.
 */
export function ringPageMentioned(db: PrismaTx, ctx: RequestContext, pageId: string, userIds: readonly string[], commentId: string | null = null): void {
    if (userIds.length === 0) return;
    deferAfterCommit(db, ctx.tenantId, () =>
        runInPmContext(ctx, async (after) => {
            const source = commentId ?? 'text';
            const page = await pageForBells(after, ctx, pageId, commentId);
            const readers = page ? await PmMemberRepository.pageReadersAmong(after, ctx, page.projectId, userIds, false) : new Set<string>();
            if (!page || readers.size === 0) return;
            const contacts = await PmMemberRepository.contactsOf(after, ctx, [...readers, ctx.userId]);
            const who = contacts.get(ctx.userId)?.name ?? null;
            const day = new Date().toISOString().slice(0, 10);
            const { deliveryOf } = await writePmBells(
                after,
                ctx.tenantId,
                [...readers].map((userId) => ({
                    kind: 'PM_PAGE_MENTIONED' as const,
                    userId,
                    params: { who: who ?? SOMEBODY, page: page.title },
                    linkUrl: page.path,
                    dedupeKey: bellKeys.pageMentioned(ctx.tenantId, page.id, source, userId, day),
                })),
            );
            for (const userId of readers) {
                const to = contacts.get(userId);
                if (!to || page.path === null || deliveryOf(userId, 'PM_PAGE_MENTIONED').email !== 'IMMEDIATE') continue;
                // guardrail-allow: n+1 — one outbox row per person told, deduplicated per address, source and day.
                await mailPageMentioned(after, ctx, page, to, { who, path: page.path, source });
            }
        }).then(() => undefined),
    );
}

/**
 * Somebody commented on a page (A26b), a reply included: its watchers who may
 * still read it hear who and which page, never the text. Never the author, nor
 * those the comment just mentioned (`skip`), who hear that instead. An edit, a
 * delete and a resolution ring nobody.
 */
export function ringPageCommented(db: PrismaTx, ctx: RequestContext, pageId: string, comment: { id: string; reply: boolean }, skip: readonly string[]): void {
    deferAfterCommit(db, ctx.tenantId, () =>
        runInPmContext(ctx, async (after) => {
            const page = await pageForBells(after, ctx, pageId, comment.id);
            const watchers = page ? (await PageWatcherRepository.listUserIds(after, ctx, page.id)).filter((id) => id !== ctx.userId && !skip.includes(id)) : [];
            if (!page || watchers.length === 0) return;
            const readers = await PmMemberRepository.pageReadersAmong(after, ctx, page.projectId, watchers, false);
            if (readers.size === 0) return;
            const who = (await PmMemberRepository.contactsOf(after, ctx, [ctx.userId])).get(ctx.userId)?.name ?? SOMEBODY;
            await writePmBells(
                after,
                ctx.tenantId,
                [...readers].map((userId) => ({
                    kind: comment.reply ? ('PM_PAGE_COMMENT_REPLIED' as const) : ('PM_PAGE_COMMENTED' as const),
                    userId,
                    params: { who, page: page.title },
                    linkUrl: page.path,
                    dedupeKey: bellKeys.pageCommented(ctx.tenantId, page.id, comment.id, userId),
                })),
            );
        }),
    );
}

// ─── Intake ───────────────────────────────────────────────────────────────

export interface IntakeBellRequest {
    id: string;
    projectId: string;
    title: string;
}

/**
 * A new request, to each person on the project's notify list or its recipient
 * list (A12g) who may still read intake, once, never the person who sent it. For any way a request comes in:
 * the internal form and the public form (A9b) call it as they store one.
 */
export function ringIntakeReceived(db: PrismaTx, ctx: RequestContext, request: IntakeBellRequest, projectKeyPrefix: string): void {
    deferAfterCommit(db, ctx.tenantId, () =>
        runInPmContext(ctx, async (after) => {
            const listId = (await IntakeRepository.getProjectIntake(after, ctx, request.projectId))?.recipientListId;
            const { userIds } = await resolveListRecipients(after, ctx, {
                listIds: listId ? [listId] : [],
                projectId: request.projectId,
                alsoUserIds: (await IntakeRepository.listNotifyMembers(after, ctx, [request.projectId])).map((n) => n.userId),
                may: (p) => p.pm_intake.view,
            });
            const readers = userIds.filter((id) => id !== ctx.userId);
            if (readers.length === 0) return;
            const linkUrl = tenantPageLink(await resolveTenantSlugForLinks(after, ctx), intakePath(request.id));
            await writePmBells(
                after,
                ctx.tenantId,
                readers.map((userId) => ({
                    kind: 'PM_INTAKE_REQUEST_RECEIVED' as const,
                    userId,
                    params: { project: projectKeyPrefix, title: request.title },
                    linkUrl,
                    dedupeKey: bellKeys.intakeReceived(ctx.tenantId, request.id, userId),
                })),
            );
        }).then(() => undefined),
    );
}

/** Snoozed requests came back, each to whoever snoozed it, while they may still read intake. One bell per wake. */
export function ringIntakeWoken(db: PrismaTx, ctx: RequestContext, woken: ReadonlyArray<IntakeBellRequest & { snoozedByUserId: string | null }>, day: string): void {
    const rung = woken.filter((w): w is IntakeBellRequest & { snoozedByUserId: string } => w.snoozedByUserId !== null);
    if (rung.length === 0) return;
    deferAfterCommit(db, ctx.tenantId, () =>
        runInPmContext(ctx, async (after) => {
            const readers = await PmMemberRepository.activeSight(after, ctx, rung.map((w) => w.snoozedByUserId), (p) => p.pm_intake.view);
            if (readers.size === 0) return;
            const projects = new Map((await ProjectRepository.list(after, ctx, await visibleProjects(ctx, after), { includeArchived: true })).map((p) => [p.id, p.keyPrefix]));
            const slug = await resolveTenantSlugForLinks(after, ctx);
            const bells: PmBell[] = [];
            for (const w of rung) {
                const project = projects.get(w.projectId);
                if (!project || !seesProject(readers.get(w.snoozedByUserId), w.projectId)) continue;
                bells.push({
                    kind: 'PM_INTAKE_REQUEST_WOKEN',
                    userId: w.snoozedByUserId,
                    params: { project, title: w.title },
                    linkUrl: tenantPageLink(slug, intakePath(w.id)),
                    dedupeKey: bellKeys.intakeWoken(ctx.tenantId, w.id, w.snoozedByUserId, day),
                });
            }
            await writePmBells(after, ctx.tenantId, bells);
        }).then(() => undefined),
    );
}

// ─── Timesheets ───────────────────────────────────────────────────────────

/** A person's week as its bells name it: its row, the row's version after the act, its Monday and its person. */
export interface TimesheetBellWeek {
    id: string;
    version: number;
    /** `YYYY-MM-DD`. */
    weekStart: string;
    userId: string;
}

/**
 * A week was submitted (A20a; Islestone's decision 269): the people of the
 * settings' recipient list who may approve weeks now, or with no list everybody
 * who may, at most 50. Never the week's own person.
 */
export function ringTimesheetSubmitted(db: PrismaTx, ctx: RequestContext, week: TimesheetBellWeek): void {
    deferAfterCommit(db, ctx.tenantId, () =>
        runInPmContext(ctx, async (after) => {
            const listId = (await TimesheetRepository.settings(after, ctx))?.approvalRecipientListId;
            const approvers = listId
                ? (await resolveListRecipients(after, ctx, { listIds: [listId], projectId: null, may: (p) => p.pm_time.approve })).userIds
                : await PmMemberRepository.holdersOf(after, ctx, null, (p) => p.pm_time.approve, TIMESHEET_LIMITS.approversNotified + 1);
            const told = approvers.filter((id) => id !== week.userId && id !== ctx.userId);
            if (told.length === 0) return;
            const who = (await PmMemberRepository.contactsOf(after, ctx, [week.userId])).get(week.userId)?.name ?? SOMEBODY;
            const linkUrl = tenantPageLink(await resolveTenantSlugForLinks(after, ctx), '/pm/time/timesheets');
            await writePmBells(
                after,
                ctx.tenantId,
                (listId ? told : told.slice(0, TIMESHEET_LIMITS.approversNotified)).map((userId) => ({
                    kind: 'PM_TIMESHEET_SUBMITTED' as const,
                    userId,
                    params: { who, week: week.weekStart },
                    linkUrl,
                    dedupeKey: bellKeys.timesheet(ctx.tenantId, 'PM_TIMESHEET_SUBMITTED', week.id, week.version, userId),
                })),
            );
        }).then(() => undefined),
    );
}

/** What a decision tells the week's person, by outcome. A reopening is a return of an approved week. */
const TIMESHEET_KINDS = { approved: 'PM_TIMESHEET_APPROVED', returned: 'PM_TIMESHEET_RETURNED', reopened: 'PM_TIMESHEET_REOPENED' } as const satisfies Record<string, PmBellKind>;

/**
 * A week was decided: its person, while they still record time here, with an
 * email at once for a return or a reopening unless they chose otherwise
 * (Islestone's decision 276). Never the explanation: it is on the page.
 */
export function ringTimesheetDecided(db: PrismaTx, ctx: RequestContext, week: TimesheetBellWeek, outcome: keyof typeof TIMESHEET_KINDS): void {
    deferAfterCommit(db, ctx.tenantId, () =>
        runInPmContext(ctx, async (after) => {
            const { userId, weekStart } = week;
            const reachable = await PmMemberRepository.activeUserIdsWho(after, ctx, null, [userId], (p) => p.pm_time.track);
            if (!reachable.has(userId)) return;
            const contacts = await PmMemberRepository.contactsOf(after, ctx, [userId, ctx.userId]);
            const by = contacts.get(ctx.userId)?.name ?? null;
            const linkUrl = tenantPageLink(await resolveTenantSlugForLinks(after, ctx), `/pm/time?week=${weekStart}`);
            const type = outcome === 'approved' ? 'PM_TIMESHEET_APPROVED' : 'PM_TIMESHEET_RETURNED';
            const { deliveryOf } = await writePmBells(after, ctx.tenantId, [
                { kind: TIMESHEET_KINDS[outcome], userId, params: { who: by ?? SOMEBODY, week: weekStart }, linkUrl, dedupeKey: bellKeys.timesheet(ctx.tenantId, type, week.id, week.version, userId) },
            ]);
            const to = contacts.get(userId);
            if (outcome === 'approved' || !to || linkUrl === null || deliveryOf(userId, type).email !== 'IMMEDIATE') return;
            await mailTimesheetReturned(after, ctx, week, to, { who: by, reopened: outcome === 'reopened', path: linkUrl });
        }).then(() => undefined),
    );
}

/**
 * Remind these people, who recorded time in the week of `weekStart` and have not
 * submitted it, to do so (the Monday reminder, `./timesheet-reminder.ts`, which
 * reads who they are and that each may still record time). Once per person and
 * week. Answers how many were new.
 */
export async function remindToSubmit(db: PrismaTx, ctx: RequestContext, userIds: readonly string[], weekStart: string): Promise<number> {
    if (userIds.length === 0) return 0;
    const linkUrl = tenantPageLink(await resolveTenantSlugForLinks(db, ctx), `/pm/time?week=${weekStart}`);
    const bells = userIds.map((userId): PmBell => ({
        kind: 'PM_TIMESHEET_REMINDER',
        userId,
        params: { week: weekStart },
        linkUrl,
        dedupeKey: bellKeys.timesheetReminder(ctx.tenantId, weekStart, userId),
    }));
    return (await writePmBells(db, ctx.tenantId, bells)).count;
}

// ─── Time off ─────────────────────────────────────────────────────────────

/** Up to this many dates are named one by one; more are a count and a range. */
const TIME_OFF_DAYS_NAMED = 3;

const TIME_OFF_KINDS = {
    set: { few: 'PM_TIME_OFF_SET', many: 'PM_TIME_OFF_SET_MANY' },
    removed: { few: 'PM_TIME_OFF_REMOVED', many: 'PM_TIME_OFF_REMOVED_MANY' },
} as const satisfies Record<string, { few: PmBellKind; many: PmBellKind }>;

/**
 * Somebody else recorded or removed a person's time off (A21a; Islestone's
 * decision 300): that person, while they may see the Workload page. Who and the
 * dates (`days`, `YYYY-MM-DD`, ascending), NEVER the type: "Sick" is health
 * data. Nobody, when the person changed their own.
 */
export function ringTimeOffChanged(db: PrismaTx, ctx: RequestContext, userId: string, change: keyof typeof TIME_OFF_KINDS, days: readonly string[]): void {
    if (userId === ctx.userId || days.length === 0) return;
    deferAfterCommit(db, ctx.tenantId, () =>
        runInPmContext(ctx, async (after) => {
            const reachable = await PmMemberRepository.activeUserIdsWho(after, ctx, null, [userId], (p) => p.pm_workload.view);
            if (!reachable.has(userId)) return;
            const who = (await PmMemberRepository.contactsOf(after, ctx, [ctx.userId])).get(ctx.userId)?.name ?? SOMEBODY;
            const few = days.length <= TIME_OFF_DAYS_NAMED;
            await writePmBells(after, ctx.tenantId, [
                {
                    kind: TIME_OFF_KINDS[change][few ? 'few' : 'many'],
                    userId,
                    params: few ? { who, days: days.join(', ') } : { who, count: String(days.length), from: days[0]!, to: days.at(-1)! },
                    linkUrl: tenantPageLink(await resolveTenantSlugForLinks(after, ctx), '/pm/workload'),
                    dedupeKey: bellKeys.timeOffChanged(ctx.tenantId, userId, change, ctx.requestId),
                },
            ]);
        }).then(() => undefined),
    );
}

// ─── Calendar sync ────────────────────────────────────────────────────────

/** Why a day a member moved in their calendar was not applied (A18b), each its own sentence. */
const CALENDAR_REFUSALS = {
    STALE: 'PM_CALENDAR_CHANGE_STALE',
    NO_EDIT: 'PM_CALENDAR_CHANGE_NO_EDIT',
    FIELD_HIDDEN: 'PM_CALENDAR_CHANGE_FIELD_HIDDEN',
    ITEM_CLOSED: 'PM_CALENDAR_CHANGE_ITEM_CLOSED',
    START_AFTER_DUE: 'PM_CALENDAR_CHANGE_START_AFTER_DUE',
    PROJECT_ARCHIVED: 'PM_CALENDAR_CHANGE_PROJECT_ARCHIVED',
    MILESTONE: 'PM_CALENDAR_CHANGE_MILESTONE',
} as const satisfies Record<string, PmBellKind>;
export type CalendarChangeRefusal = keyof typeof CALENDAR_REFUSALS;

/**
 * A day the member moved in their own calendar was not applied, and the push
 * puts Islestone's date back (A18b; Islestone's decisions 227 and 230): the
 * member alone, in the app alone, with the item's key or the milestone's name and
 * why. Written with the mark that has the day pushed again. Once per event and
 * day, not per run: a calendar is read every quarter of an hour.
 */
export async function ringCalendarChangeNotApplied(
    db: PrismaTx,
    ctx: RequestContext,
    userId: string,
    change: { reason: CalendarChangeRefusal; label: string; path: string; clientEventId: string; movedTo: string },
): Promise<void> {
    await writePmBells(db, ctx.tenantId, [
        {
            kind: CALENDAR_REFUSALS[change.reason],
            userId,
            params: { label: change.label },
            linkUrl: tenantPageLink(await resolveTenantSlugForLinks(db, ctx), change.path),
            dedupeKey: bellKeys.calendarChange(ctx.tenantId, change.clientEventId, userId, change.movedTo),
        },
    ]);
}

// ─── Files ────────────────────────────────────────────────────────────────

/**
 * An item's own file is available (A31b): its watchers hear "new attachment",
 * never the name, once per uploader, item and hour, so a batch rings once;
 * never the uploader. A comment's file rings nothing of its own: the comment's
 * bell told them.
 */
export function ringAttached(db: PrismaTx, ctx: RequestContext, workItemId: string, uploaderId: string, now: Date): void {
    ringWatchers(db, ctx, workItemId, 'attached', watchPhrase('attached'), { eventId: `${uploaderId}:${now.toISOString().slice(0, 13)}`, skip: [uploaderId] });
}

/** How many Owners hear of a file whose uploader left. */
const OWNERS_TOLD = 50;

/**
 * The malware check holds a file (A31b; Islestone's decisions 462 and 463): in
 * the bell alone, to whoever uploaded it, or to the module's Owners once that
 * person left. Never the file's name; one on a page (A32a) says "a page", never
 * its title. A file whose item or page is gone rings nobody: nobody can open it
 * to see why.
 */
export function ringFileHeld(db: PrismaTx, ctx: RequestContext, check: 'QUARANTINED' | 'UNCHECKED', file: { id: string; uploadedByUserId: string }): void {
    const type = `PM_FILE_${check}` as const;
    deferAfterCommit(db, ctx.tenantId, () =>
        runInPmContext(ctx, async (after) => {
            const place = await FileRepository.placeOfFile(after, ctx, file.id);
            const [item] = place?.workItemId ? await WorkItemRepository.listForFanOut(after, ctx, [place.workItemId]) : [];
            const page = place?.pageId ? await pageForBells(after, ctx, place.pageId, null) : null;
            const record = place?.checkResultId ? await ChecklistRecordRepository.recordAndProjectOfResult(after, ctx, place.checkResultId) : null;
            const about = item ?? page ?? record;
            if (!about) return;
            const toUploader = (await PmMemberRepository.activeUserIds(after, ctx, about.projectId, [file.uploadedByUserId])).has(file.uploadedByUserId);
            const told = toUploader ? [file.uploadedByUserId] : await PmMemberRepository.holdersOf(after, ctx, about.projectId, (p) => p.pm_admin.allow_files, OWNERS_TOLD);
            if (page) {
                const kind: PmBellKind = toUploader ? `${type}_PAGE` : `${type}_PAGE_OWNERS`;
                await writePmBells(after, ctx.tenantId, told.map((userId) => ({ kind, userId, params: {}, linkUrl: page.path, dedupeKey: bellKeys.fileHeldOnPage(ctx.tenantId, type, page.id, file.id, userId) })));
            } else if (record) {
                const kind: PmBellKind = toUploader ? `${type}_RECORD` : `${type}_RECORD_OWNERS`;
                const linkUrl = tenantPageLink(await resolveTenantSlugForLinks(after, ctx), `/pm/checklists/records/${encodeURIComponent(record.id)}`);
                await writePmBells(after, ctx.tenantId, told.map((userId) => ({ kind, userId, params: {}, linkUrl, dedupeKey: bellKeys.fileHeldOnRecord(ctx.tenantId, type, record.id, file.id, userId) })));
            } else if (item) {
                const { label, linkUrl } = itemWords(item, await resolveTenantSlugForLinks(after, ctx));
                const kind: PmBellKind = toUploader ? type : `${type}_OWNERS`;
                await writePmBells(after, ctx.tenantId, told.map((userId) => ({ kind, userId, params: { label }, linkUrl, dedupeKey: bellKeys.fileHeld(ctx.tenantId, type, item.id, file.id, userId) })));
            }
        }).then(() => undefined),
    );
}

// ─── Checklists ───────────────────────────────────────────────────────────

/** Where a checklist record opens. */
const recordLink = (slug: string | null, recordId: string) => tenantPageLink(slug, `/pm/checklists/records/${encodeURIComponent(recordId)}`);

/** A bell about one sign-off, to one person. */
const signOffBell = (ctx: RequestContext, slug: string | null, fact: SignOffFacts, says: 'ready' | 'needsSigner', userId: string): PmBell => ({
    kind: says === 'ready' ? 'PM_CHECKLIST_SIGN_OFF_REQUESTED' : 'PM_CHECKLIST_SIGN_OFF_NEEDS_SIGNER',
    userId,
    params: { section: fact.sectionTitle, record: checklistRecordLabel({ ...fact, name: fact.recordName }) },
    linkUrl: recordLink(slug, fact.recordId),
    dedupeKey: bellKeys.signOff(ctx.tenantId, fact.recordId, fact.id, says, userId),
});

/**
 * These sections of a checklist record became ready to sign (A33d; Islestone's
 * decision 475): each one's named signer hears it, and by email at once unless
 * they chose otherwise, while the sign-off is still theirs to give and they
 * still read the record. Nobody, for a section their own act made ready;
 * `unattended`: a file's check did, whoever asked for it.
 */
export function ringSignOffs(db: PrismaTx, ctx: RequestContext, signOffIds: readonly string[], unattended = false): void {
    if (signOffIds.length === 0) return;
    deferAfterCommit(db, ctx.tenantId, () =>
        runInPmContext(ctx, async (after) => {
            const asked = (await ChecklistRecordRepository.openSignOffs(after, ctx, signOffIds)).filter((f) => f.signerUserId !== null && (unattended || f.signerUserId !== ctx.userId));
            if (asked.length === 0) return;
            const signers = asked.map((f) => f.signerUserId!);
            // One record's sign-offs, so one project's readers.
            const readers = await PmMemberRepository.checklistReadersAmong(after, ctx, asked[0]!.projectId, signers, false);
            const told = asked.filter((f) => readers.has(f.signerUserId!));
            const slug = await resolveTenantSlugForLinks(after, ctx);
            const { deliveryOf } = await writePmBells(after, ctx.tenantId, told.map((f) => signOffBell(ctx, slug, f, 'ready', f.signerUserId!)));
            const mailed = told.filter((f) => deliveryOf(f.signerUserId!, 'PM_CHECKLIST_SIGN_OFF_REQUESTED').email === 'IMMEDIATE');
            const contacts = mailed.length > 0 ? await PmMemberRepository.contactsOf(after, ctx, mailed.map((f) => f.signerUserId!)) : new Map();
            for (const f of mailed) {
                const [to, path] = [contacts.get(f.signerUserId!), recordLink(slug, f.recordId)];
                // guardrail-allow: n+1 — one outbox row per section newly ready; a write readies one or two.
                if (to && path !== null) await mailSignOffRequested(after, ctx, { signOffId: f.id, section: f.sectionTitle, record: checklistRecordLabel({ ...f, name: f.recordName }), path }, to);
            }
        }).then(() => undefined),
    );
}

/**
 * Sign-offs left with nobody to give them (A33d; Islestone's decisions 540 and
 * 541), once a member's removal has committed: whoever may name another hears it,
 * the record's starter while they still read it, or else the module's Owners.
 * In the bell alone. Answers how many bells were new.
 */
export async function tellSignOffsWithoutSigner(db: PrismaTx, ctx: RequestContext): Promise<number> {
    const facts = await ChecklistRecordRepository.signOffsWithoutSigner(db, ctx);
    if (facts.length === 0) return 0;
    const starters = new Map<string, Set<string>>();
    for (const projectId of new Set(facts.map((f) => f.projectId))) {
        // guardrail-allow: n+1 — one read a project, of the records one member signed for.
        starters.set(projectId, await PmMemberRepository.checklistReadersAmong(db, ctx, projectId, facts.filter((f) => f.projectId === projectId).map((f) => f.startedByUserId), false));
    }
    const orphaned = facts.some((f) => !starters.get(f.projectId)!.has(f.startedByUserId));
    const owners = orphaned ? [...(await PmMemberRepository.sightOfHolders(db, ctx, (p) => p.pm_admin.allow_files, OWNERS_TOLD))] : [];
    const ownersOf = (projectId: string) => owners.flatMap(([userId, sight]) => (seesProject(sight, projectId) ? [userId] : []));
    const slug = await resolveTenantSlugForLinks(db, ctx);
    const bells = facts.flatMap((f) => (starters.get(f.projectId)!.has(f.startedByUserId) ? [f.startedByUserId] : ownersOf(f.projectId)).map((userId) => signOffBell(ctx, slug, f, 'needsSigner', userId)));
    return (await writePmBells(db, ctx.tenantId, bells)).count;
}

/** A completed record as its people are told of it: what it is, and what its checks came to. */
export interface CompletedRecordNotice {
    recordId: string;
    name: string | null;
    checklistName: string;
    projectName: string;
    counts: { passed: number; failed: number; notApplicable: number; opened: number };
}

/**
 * A checklist record was completed (A33e; Islestone's decision 475): each of
 * `people`, whom the caller resolved in this transaction, hears it once ever, in
 * the bell and by email at once unless they chose otherwise. Answers how many
 * emails were queued.
 */
export async function tellRecordCompleted(db: PrismaTx, ctx: RequestContext, done: CompletedRecordNotice, people: readonly string[]): Promise<number> {
    if (people.length === 0) return 0;
    const slug = await resolveTenantSlugForLinks(db, ctx);
    const [path, record] = [recordLink(slug, done.recordId), checklistRecordLabel(done)];
    const { passed, failed, notApplicable, opened } = done.counts;
    const params = { record, passed: String(passed), failed: String(failed), notApplicable: String(notApplicable), opened: String(opened) };
    const { deliveryOf } = await writePmBells(db, ctx.tenantId, people.map((userId) => ({ kind: 'PM_CHECKLIST_RECORD_COMPLETED', userId, params, linkUrl: path, dedupeKey: bellKeys.recordCompleted(ctx.tenantId, done.recordId, userId) })));
    const mailed = people.filter((id) => deliveryOf(id, 'PM_CHECKLIST_RECORD_COMPLETED').email === 'IMMEDIATE');
    if (path === null || mailed.length === 0) return 0;
    const contacts = await PmMemberRepository.contactsOf(db, ctx, mailed);
    let emails = 0;
    for (const userId of mailed) {
        const to = contacts.get(userId);
        // guardrail-allow: n+1 — one outbox row a person: a list holds a bounded number, and a record its signers.
        if (to && (await mailRecordCompleted(db, ctx, { recordId: done.recordId, userId, record, counts: done.counts, path }, to))) emails += 1;
    }
    return emails;
}

// ─── Status reports ───────────────────────────────────────────────────────

/** A status report as a bell and an email name it: its name, its project and its days, never a person, a text or a figure of it. */
export interface StatusReportNotice {
    reportId: string;
    name: string;
    project: { name: string; keyPrefix: string };
    period: StatusReportPeriod;
    /** `DRAFTED`: it waits for its writer. `CORRECTED`: it replaces the one filed on this day. */
    what: 'DRAFTED' | 'FILED' | { correctedOf: string };
    /** The sections whose text a model drafted (7.4d); the email names them. */
    draftedByModel?: readonly StatusReportSectionKey[];
}

/**
 * Tell `people`, whom the caller resolved in this transaction, of a status report
 * (7.4c), as a completed checklist record's are told: each once ever, in the bell and
 * by email at once unless they chose otherwise. Answers how many emails were queued.
 */
export async function tellStatusReport(db: PrismaTx, ctx: RequestContext, report: StatusReportNotice, people: readonly string[]): Promise<number> {
    if (people.length === 0) return 0;
    const path = tenantPageLink(await resolveTenantSlugForLinks(db, ctx), statusReportPath(report.project.keyPrefix, report.reportId));
    const corrected = typeof report.what === 'object' ? report.what.correctedOf : null;
    const kind = corrected !== null ? 'PM_STATUS_REPORT_CORRECTED' : report.what === 'DRAFTED' ? 'PM_STATUS_REPORT_DRAFTED' : 'PM_STATUS_REPORT_FILED';
    const type = kind === 'PM_STATUS_REPORT_DRAFTED' ? kind : 'PM_STATUS_REPORT_FILED';
    const key = type === 'PM_STATUS_REPORT_DRAFTED' ? bellKeys.statusReportDrafted : bellKeys.statusReportFiled;
    const params = { report: report.name, project: report.project.name, ...report.period, ...(corrected !== null ? { date: corrected } : {}) };
    const { deliveryOf } = await writePmBells(db, ctx.tenantId, people.map((userId) => ({ kind, userId, params, linkUrl: path, dedupeKey: key(ctx.tenantId, report.reportId, userId) })));
    const mailed = people.filter((id) => deliveryOf(id, type).email === 'IMMEDIATE');
    if (path === null || mailed.length === 0) return 0;
    const contacts = await PmMemberRepository.contactsOf(db, ctx, mailed);
    const said = { label: `${report.name} (${report.project.name})`, title: PM_BELLS[kind].title, message: fillSentence(PM_BELLS[kind].body, params), path, draftedByModel: report.draftedByModel ?? [] };
    let emails = 0;
    for (const userId of mailed) {
        const to = contacts.get(userId);
        // guardrail-allow: n+1 — one outbox row a person: a recipient list holds a bounded number.
        if (to && (await mailStatusReport(db, ctx, type, { ...said, reportId: report.reportId, userId }, to))) emails += 1;
    }
    return emails;
}

// ─── Automation rules ─────────────────────────────────────────────────────

/** At most this many of those who manage rules hear about one (Islestone's decision 622). */
const RULE_MANAGERS_TOLD = 50;

const RULE_HELD_KINDS = {
    REPEATED_FAILURES: 'PM_AUTOMATION_RULE_HELD_FAILURES',
    PROJECT_ARCHIVED: 'PM_AUTOMATION_RULE_HELD_PROJECT',
    SETTING_GONE: 'PM_AUTOMATION_RULE_HELD_SETTING',
} as const satisfies Record<AutomationRuleHold, PmBellKind>;
/** The failures that say more than the hold's own words. */
const RULE_HELD_FOR: Readonly<Partial<Record<AutomationRuleHold, Readonly<Record<string, PmBellKind>>>>> = {
    REPEATED_FAILURES: { PERSON_WITHOUT_SEAT: 'PM_AUTOMATION_RULE_HELD_SEAT' },
    SETTING_GONE: { DELEGATE_ASKER_GONE: 'PM_AUTOMATION_RULE_HELD_ASKER' },
};

/** The Automations page, open on one rule or not. */
const rulesLink = (slug: string | null, ruleId: string | null) => tenantPageLink(slug, `/pm/automations${ruleId ? `?rule=${encodeURIComponent(ruleId)}` : ''}`);

/** A rule as its bells name it: `projectId` null is a rule of the workspace. */
type RuleRef = { id: string; name: string; projectId: string | null };

/** A bell about a rule, or about all of them (null), to those who manage them and see its project: nobody owns a rule (Islestone's decision 617). Once per `key` and person. */
async function tellRuleManagers(db: PrismaTx, ctx: RequestContext, rule: RuleRef | null, kind: PmBellKind, params: Readonly<Record<string, string>>, key: (userId: string) => string): Promise<number> {
    const told = await PmMemberRepository.holdersOf(db, ctx, rule?.projectId ?? null, (p) => p.pm_automations.manage, RULE_MANAGERS_TOLD);
    if (told.length === 0) return 0;
    const linkUrl = rulesLink(await resolveTenantSlugForLinks(db, ctx), rule?.id ?? null);
    return (await writePmBells(db, ctx.tenantId, told.map((userId) => ({ kind, userId, params, linkUrl, dedupeKey: key(userId) })))).count;
}

/**
 * The engine put a rule on hold (A35c; Islestone's decision 623): why, in the bell alone.
 * `version` is the rule's before the hold, `failure` the code of the execution that held
 * it: of what a rule needs that is gone, a person's right to hand work over is no
 * setting, so it is said as itself (6.3d); so is a seat that somebody it names lacks (8.1d).
 */
export function ringRuleHeld(db: PrismaTx, ctx: RequestContext, rule: RuleRef & { version: number }, reason: AutomationRuleHold, failure: string | null): void {
    const said = failure === null ? undefined : RULE_HELD_FOR[reason]?.[failure];
    const kind = said ?? RULE_HELD_KINDS[reason];
    deferAfterCommit(db, ctx.tenantId, () =>
        runInPmContext(ctx, (after) => tellRuleManagers(after, ctx, rule, kind, { rule: rule.name }, (userId) => bellKeys.ruleHeld(ctx.tenantId, rule.id, rule.version, userId))).then(() => undefined),
    );
}

/**
 * A rule, or all of them together (`rule` null), reached the hour's limit (A35c; Islestone's decision 622): told once an hour, which the caller has claimed.
 * With `agents`, the smaller limit on items that rules hand to agents (H7), in words and under a key of its own: the rules go on with everything else.
 */
export function ringLimitReached(db: PrismaTx, ctx: RequestContext, rule: RuleRef | null, hourStart: Date, agents?: { readonly limit: number }): void {
    const [kind, params]: [PmBellKind, Record<string, string>] = rule
        ? [agents ? 'PM_AUTOMATION_AGENT_LIMIT_RULE' : 'PM_AUTOMATION_LIMIT_RULE', { rule: rule.name }]
        : [agents ? 'PM_AUTOMATION_AGENT_LIMIT_WORKSPACE' : 'PM_AUTOMATION_LIMIT_WORKSPACE', {}];
    const said = agents ? { ...params, limit: String(agents.limit) } : params;
    const key = agents ? bellKeys.agentLimitReached : bellKeys.limitReached;
    const hour = hourStart.toISOString().slice(0, 13);
    deferAfterCommit(db, ctx.tenantId, () =>
        runInPmContext(ctx, (after) => tellRuleManagers(after, ctx, rule, kind, said, (userId) => key(ctx.tenantId, rule?.id ?? 'workspace', hour, userId))).then(() => undefined),
    );
}

/** The rules named one by one in the bell about whoever made them. */
const AUTHOR_RULES_NAMED = 3;

/**
 * Whoever made these rules left the workspace (A35c; Islestone's decision 631): the
 * rules keep running, and those who manage rules are asked to look at them, each at
 * the rules whose project they see. Called after the removal's commit. Answers how
 * many bells were new.
 */
export async function tellRuleAuthorLeft(db: PrismaTx, ctx: RequestContext, leaverId: string, left: ReadonlyArray<Pick<RuleRef, 'name' | 'projectId'>>): Promise<number> {
    if (left.length === 0) return 0;
    const managers = await PmMemberRepository.sightOfHolders(db, ctx, (p) => p.pm_automations.manage, RULE_MANAGERS_TOLD);
    if (managers.size === 0) return 0;
    const linkUrl = rulesLink(await resolveTenantSlugForLinks(db, ctx), null);
    const bells = [...managers].flatMap(([userId, sight]): PmBell[] => {
        const seen = left.filter((r) => r.projectId === null || seesProject(sight, r.projectId));
        if (seen.length === 0) return [];
        const rules = seen.slice(0, AUTHOR_RULES_NAMED).map((r) => `"${r.name}"`).join(', ');
        const more = seen.length - AUTHOR_RULES_NAMED;
        const said = { userId, linkUrl, dedupeKey: bellKeys.ruleAuthorLeft(ctx.tenantId, leaverId, userId) };
        return [more > 0 ? { kind: 'PM_AUTOMATION_AUTHOR_LEFT_MORE', params: { rules, count: String(more) }, ...said } : { kind: 'PM_AUTOMATION_AUTHOR_LEFT', params: { rules }, ...said }];
    });
    return (await writePmBells(db, ctx.tenantId, bells)).count;
}

/** A rule's notice as its action worked it out. */
export interface AutomationNotice {
    rule: string;
    executionId: string;
    words: string;
    /** What the notice is about, where it opens, and what a person must be able to read to be told. */
    about: { what: NoticeAbout; id: string; path: string | null; projectId: string | null; may: (p: PmPermissionSet) => boolean };
    userIds: readonly string[];
    recipientListIds: readonly string[];
}

/**
 * Send an automation rule's notice (A35c; Islestone's decisions 79 and 624) to the
 * people and lists its rule names: each once, an ACTIVE member who may read what the
 * event is about now, by their own choice for these notices. Never an item's
 * description or a comment's text. Answers how many bells and emails were new, so a
 * repeated execution tells nobody twice.
 */
export async function sendAutomationNotice(db: PrismaTx, ctx: RequestContext, notice: AutomationNotice): Promise<{ notified: number; mailed: number }> {
    const { rule, executionId, words, about } = notice;
    const { userIds } = await resolveListRecipients(db, ctx, { listIds: notice.recipientListIds, projectId: about.projectId, alsoUserIds: notice.userIds, may: about.may });
    const told = about.what === 'page' ? [...(await PmMemberRepository.pageReadersAmong(db, ctx, about.projectId, userIds, false))] : userIds;
    if (told.length === 0) return { notified: 0, mailed: 0 };
    const slug = await resolveTenantSlugForLinks(db, ctx);
    const linkUrl = about.path === null ? null : tenantPageLink(slug, about.path);
    const { count, deliveryOf } = await writePmBells(
        db,
        ctx.tenantId,
        told.map((userId) => ({ kind: 'PM_AUTOMATION_NOTICE' as const, userId, params: { rule, words }, linkUrl, dedupeKey: bellKeys.automationNotice(ctx.tenantId, about.what, about.id, executionId, userId) })),
    );
    const atOnce = told.filter((userId) => deliveryOf(userId, 'PM_AUTOMATION_NOTICE').email === 'IMMEDIATE');
    const link = linkUrl === null ? pmHomeLink(slug) : appLink(linkUrl);
    if (atOnce.length === 0 || link === null) return { notified: count, mailed: 0 };
    const contacts = await PmMemberRepository.contactsOf(db, ctx, atOnce);
    const opens = linkUrl === null || about.what === 'ruleWords' ? null : about.what === 'page' ? 'page' : 'item';
    let mailed = 0;
    for (const to of contacts.values()) {
        // guardrail-allow: n+1 — one outbox row per person told, deduplicated per address and execution.
        if (await mailAutomationNotice(db, ctx, { executionId, rule, words }, to, { link, opens })) mailed += 1;
    }
    return { notified: count, mailed };
}

// ─── Webhooks ─────────────────────────────────────────────────────────────

/** At most this many of those who manage webhooks hear about one (Islestone's `WEBHOOK_MANAGERS_NOTIFIED`). */
const INTEGRATION_MANAGERS_TOLD = 50;

const WEBHOOK_HELD_KINDS = {
    REPEATED_FAILURES: 'PM_WEBHOOK_HELD_FAILURES',
    PROJECT_ARCHIVED: 'PM_WEBHOOK_HELD_PROJECT',
    URL_REFUSED: 'PM_WEBHOOK_HELD_URL',
} as const satisfies Record<WebhookHold, PmBellKind>;

/**
 * A webhook was put on hold (A37d; Islestone's decision 656): why, in the bell
 * alone, to those who manage webhooks and see its project, since nobody owns one. Once per hold and
 * person. Its name and host, never the rest of its address.
 */
export function ringWebhookHeld(db: PrismaTx, ctx: RequestContext, webhook: { id: string; name: string; urlHost: string; projectId: string | null }, reason: WebhookHold, heldAt: Date): void {
    deferAfterCommit(db, ctx.tenantId, () =>
        runInPmContext(ctx, async (after) => {
            const told = await PmMemberRepository.holdersOf(after, ctx, webhook.projectId, (p) => p.pm_integrations.manage, INTEGRATION_MANAGERS_TOLD);
            if (told.length === 0) return;
            const linkUrl = tenantPageLink(await resolveTenantSlugForLinks(after, ctx), `/admin/pm/webhooks/${encodeURIComponent(webhook.id)}`);
            const params = { webhook: webhook.name, host: webhook.urlHost };
            await writePmBells(after, ctx.tenantId, told.map((userId) => ({ kind: WEBHOOK_HELD_KINDS[reason], userId, params, linkUrl, dedupeKey: bellKeys.webhookHeld(ctx.tenantId, webhook.id, heldAt, userId) })));
        }).then(() => undefined),
    );
}

/**
 * Slack stopped a connection (A38b): the app was taken out of the Slack
 * workspace, or its token refused. In the bell alone, to those who manage
 * integrations, naming the Slack workspace. Once each time it stops.
 */
export function ringChatConnectionStopped(db: PrismaTx, ctx: RequestContext, connection: { id: string; name: string }, stoppedAt: Date): void {
    deferAfterCommit(db, ctx.tenantId, () =>
        runInPmContext(ctx, async (after) => {
            const told = await PmMemberRepository.holdersOf(after, ctx, null, (p) => p.pm_integrations.manage, INTEGRATION_MANAGERS_TOLD);
            if (told.length === 0) return;
            const linkUrl = tenantPageLink(await resolveTenantSlugForLinks(after, ctx), '/admin/pm/chat');
            await writePmBells(after, ctx.tenantId, told.map((userId) => ({ kind: 'PM_CHAT_CONNECTION_STOPPED', userId, params: { slack: connection.name }, linkUrl, dedupeKey: bellKeys.chatConnectionStopped(ctx.tenantId, connection.id, stoppedAt, userId) })));
        }).then(() => undefined),
    );
}

/**
 * Rules' posts to a Slack channel stopped (A38e; Islestone's decision 712 and its
 * map's rule 22): in the bell alone, to those who manage integrations. The
 * channel is not named, since a private one's name is its members' own.
 */
export function ringChatChannelStopped(db: PrismaTx, ctx: RequestContext, channel: { id: string; why: 'NOT_IN_CHANNEL' | 'CHANNEL_NOT_FOUND' | 'ARCHIVED' | 'SHARED_OUTSIDE' }, stoppedAt: Date): void {
    const kind = CHANNEL_STOP_BELL[channel.why];
    deferAfterCommit(db, ctx.tenantId, () =>
        runInPmContext(ctx, async (after) => {
            const told = await PmMemberRepository.holdersOf(after, ctx, null, (p) => p.pm_integrations.manage, INTEGRATION_MANAGERS_TOLD);
            if (told.length === 0) return;
            const linkUrl = tenantPageLink(await resolveTenantSlugForLinks(after, ctx), '/admin/pm/chat');
            await writePmBells(after, ctx.tenantId, told.map((userId) => ({ kind, userId, params: {}, linkUrl, dedupeKey: bellKeys.chatChannelStopped(ctx.tenantId, channel.id, stoppedAt, userId) })));
        }).then(() => undefined),
    );
}

const CHANNEL_STOP_BELL = {
    NOT_IN_CHANNEL: 'PM_CHAT_CHANNEL_REMOVED',
    CHANNEL_NOT_FOUND: 'PM_CHAT_CHANNEL_REMOVED_GONE',
    ARCHIVED: 'PM_CHAT_CHANNEL_REMOVED_ARCHIVED',
    SHARED_OUTSIDE: 'PM_CHAT_CHANNEL_REMOVED_SHARED',
} as const;

// ─── Imports ──────────────────────────────────────────────────────────────

/**
 * An import ended (A39a; Islestone's decision 734): one bell to who started it
 * and one to who resumed it last, the only bell an import rings. Counts or a
 * code, never a value of the source. A failure rings again when a resumed import
 * fails again. Never throws: the import's end is committed already.
 */
export async function ringImportEnded(
    ctx: RequestContext,
    ended: { importId: string; userIds: readonly string[]; outcome: { kind: 'COMPLETED'; created: number; updated: number; refused: number } | { kind: 'FAILED'; code: string } },
    now: Date = new Date(),
): Promise<void> {
    const { importId, outcome } = ended;
    const kind = `PM_IMPORT_${outcome.kind}` as const;
    const params: Record<string, string> =
        outcome.kind === 'COMPLETED' ? { created: String(outcome.created), updated: String(outcome.updated), refused: String(outcome.refused) } : { code: outcome.code };
    const once = outcome.kind === 'COMPLETED' ? 'done' : `${outcome.code}-${now.getTime()}`;
    try {
        await runInPmContext(ctx, async (db) => {
            const people = await PmMemberRepository.activeUserIds(db, ctx, null, [...new Set(ended.userIds)]);
            const linkUrl = tenantPageLink(await resolveTenantSlugForLinks(db, ctx), `/admin/pm/import/${importId}`);
            await writePmBells(db, ctx.tenantId, [...people].map((userId) => ({ kind, userId, params, linkUrl, dedupeKey: bellKeys.importEnded(ctx.tenantId, kind, importId, userId, once) })));
        });
    } catch (err) {
        logger.warn('failed to ring the end of an import', { component: 'pm-imports', importId, error: err instanceof Error ? err.name : 'unknown' });
    }
}
