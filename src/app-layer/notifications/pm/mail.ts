/**
 * The PM module's emails to its members (Islestone module A12e; Islestone's
 * `enqueueAssignedEmail`, `enqueueWaitingOnEmail` and the email halves of
 * `emitMentionBells` and `emitReviewNotices` in `work-item-shared.ts`, same
 * licensor; its owner decisions 130, 132, 133 and 161), on Platform's outbox
 * (`enqueueEmail`).
 *
 * An email at once goes only to a person whose choice for that type, under
 * the workspace's settings, is IMMEDIATE: the default for an assignment,
 * "waiting on", a mention, a review asked of them, an item returned and an agent's question. A DAILY choice leaves the bell to the digest.
 * Several items assigned to one person by one action are one email. An email
 * about a comment also carries its text and where a reply to it goes, while the
 * deployment opens comment by email (A38a; Islestone's decision 714).
 *
 * A returned timesheet (A20a) is the person's own, a page's mention (A26a) is
 * about no item, a sign-off asked (A33d) and a completion (A33e) are about a checklist record, a
 * status report's (7.4c) are about the report, and an automation rule's notice (A35c) says the rule's words, so each goes one by one.
 *
 * Every row names the module (`sourceModules`), so the outbox sends it only
 * while the workspace still holds it.
 */
import { createHash } from 'node:crypto';

import type { RequestContext } from '@/app-layer/types';
import { appLink } from '@/app-layer/notifications/app-link';
import { enqueueEmail } from '@/app-layer/notifications/enqueue';
import { tenantPageLink } from '@/app-layer/notifications/tenant-link';
import type { PrismaTx } from '@/lib/db-context';
import type { ModuleEmailLine } from '@/lib/modules/email-templates';
import type { CommentEmailText } from '@/lib/pm/comment-email/comment-text';

import type { DeliveryOf } from './deliveries';

export interface MailContact {
    name: string | null;
    email: string;
}

/** One thing a person is told of at once: an item is theirs, waits on them, mentions them, has a new comment, asks for their review, was returned to them, or an agent works on it. */
export interface PmMailNotice {
    kind: 'PM_WORK_ITEM_ASSIGNED' | 'PM_WORK_ITEM_WAITING_ON' | 'PM_WORK_ITEM_MENTIONED' | 'PM_WORK_ITEM_COMMENTED' | 'PM_WORK_ITEM_REVIEW_REQUESTED' | 'PM_WORK_ITEM_REVIEW_RETURNED' | 'PM_DELEGATE_STARTED' | 'PM_DELEGATE_QUESTION' | 'PM_DELEGATE_ENDED';
    userId: string;
    item: { id: string; key: string; title: string; typeName: string | null };
    /** Where the item opens, from the site's root; null when the workspace has no address. */
    path: string | null;
    /** Who did it; null when a job or a key did, or when they gave no name. */
    who: string | null;
    /** The comment, or a mention's; null for the description. */
    commentId?: string | null;
    /** The comment's text, and the person's own reply address (A38a); absent while the deployment keeps comment by email closed. */
    comment?: CommentEmailText;
    replyTo?: string;
    /** A review's step: its name is said, a response's text never (Islestone's decision 157). */
    step?: { id: string; name: string };
    /** An agent session's event (6.3b), as its key names it, and its bell's own title and sentence, which the email says in the workspace's language. */
    session?: { event: string; title: string; message: string };
}

/** The module's home, where a person's own work is. */
export const pmHomeLink = (slug: string | null): string | null => {
    const path = tenantPageLink(slug, '/pm');
    return path === null ? null : appLink(path);
};

/** The person's own notification preferences (A12e). */
export const pmPreferencesLink = (slug: string | null): string | null => {
    const path = tenantPageLink(slug, '/pm/inbox/notification-preferences');
    return path === null ? null : appLink(path);
};

const itemLabel = ({ key, title, typeName }: PmMailNotice['item']) => `[${key}] ${title}${typeName ? ` (${typeName})` : ''}`;

/** Enqueue the emails of one transaction's notices, to the people who take them at once. Answers how many were new. */
export async function mailPmNotices(db: PrismaTx, ctx: RequestContext, notices: readonly PmMailNotice[], deliveryOf: DeliveryOf, contacts: ReadonlyMap<string, MailContact>, slug: string | null): Promise<number> {
    const due = notices.filter((n) => n.path !== null && deliveryOf(n.userId, n.kind).email === 'IMMEDIATE' && contacts.get(n.userId)?.email);
    // One email per person for everything one action assigned them; one each for the rest.
    const groups = new Map<string, PmMailNotice[]>();
    for (const n of due) {
        const key = n.kind === 'PM_WORK_ITEM_ASSIGNED' ? `${n.kind}:${n.userId}` : `${n.kind}:${n.userId}:${n.item.id}:${n.commentId ?? n.step?.id ?? n.session?.event ?? ''}`;
        groups.set(key, [...(groups.get(key) ?? []), n]);
    }
    let enqueued = 0;
    for (const group of groups.values()) {
        const [first] = group as [PmMailNotice, ...PmMailNotice[]];
        const to = contacts.get(first.userId)!;
        const several = group.length > 1;
        const home = pmHomeLink(slug);
        // guardrail-allow: n+1 — one outbox row per person told, deduplicated per address, event and day.
        const written = await enqueueEmail(db, {
            tenantId: ctx.tenantId,
            type: first.kind,
            toEmail: to.email,
            entityId: several
                ? `bulk:${createHash('sha256').update(group.map((n) => n.item.id).sort().join(',')).digest('hex').slice(0, 32)}`
                : first.kind === 'PM_WORK_ITEM_MENTIONED' || first.kind === 'PM_WORK_ITEM_COMMENTED'
                  ? `${first.item.id}:${first.commentId ?? 'description'}`
                  : first.step
                    ? `${first.item.id}:${first.step.id}`
                    : first.session
                      ? `${first.item.id}:${first.session.event}`
                      : first.item.id,
            payload: {
                module: 'PM',
                fields: {
                    name: to.name || to.email,
                    who: first.who,
                    ...(several && home
                        ? { items: group.map((n): ModuleEmailLine => ({ label: itemLabel(n.item) })), link: home }
                        : { label: itemLabel(first.item), link: appLink(first.path!) }),
                    ...(first.kind === 'PM_WORK_ITEM_MENTIONED' ? { where: first.commentId ? 'comment' : 'description' } : {}),
                    ...(first.step ? { step: first.step.name } : {}),
                    ...(first.session ? { title: first.session.title, message: first.session.message } : {}),
                    ...(first.comment ? { commentHtml: first.comment.html, commentText: first.comment.text, replyable: first.replyTo ? 'yes' : null } : {}),
                },
            },
            sourceModules: ['PM'],
            requestId: ctx.requestId,
            replyTo: first.replyTo,
        });
        if (written) enqueued += 1;
    }
    return enqueued;
}

/** A timesheet returned, or reopened once approved, to its person at once (A20a): the week and who, never the explanation. */
export async function mailTimesheetReturned(
    db: PrismaTx,
    ctx: RequestContext,
    week: { id: string; version: number; weekStart: string },
    to: MailContact,
    { who, reopened, path }: { who: string | null; reopened: boolean; path: string },
): Promise<void> {
    await enqueueEmail(db, {
        tenantId: ctx.tenantId,
        type: 'PM_TIMESHEET_RETURNED',
        toEmail: to.email,
        entityId: `${week.id}:${week.version}`,
        payload: { module: 'PM', fields: { name: to.name || to.email, who, week: week.weekStart, reopened: reopened ? 'yes' : null, link: appLink(path) } },
        sourceModules: ['PM'],
        requestId: ctx.requestId,
    });
}

/** A mention on a page or in a comment on it, to one person at once (A26a): who, and the page's title, never the text (Islestone's decision 130). */
export async function mailPageMentioned(db: PrismaTx, ctx: RequestContext, page: { id: string; title: string }, to: MailContact, { who, path, source }: { who: string | null; path: string; source: string }): Promise<void> {
    await enqueueEmail(db, {
        tenantId: ctx.tenantId,
        type: 'PM_PAGE_MENTIONED',
        toEmail: to.email,
        entityId: `page:${page.id}:${source}`,
        payload: { module: 'PM', fields: { name: to.name || to.email, who, label: page.title, link: appLink(path) } },
        sourceModules: ['PM'],
        requestId: ctx.requestId,
    });
}

/** A checklist section ready for one person's sign-off, to them at once (A33d; Islestone's decision 475): the section and the record, never a remark, a check or its guidance. */
export async function mailSignOffRequested(db: PrismaTx, ctx: RequestContext, asked: { signOffId: string; section: string; record: string; path: string }, to: MailContact): Promise<void> {
    await enqueueEmail(db, {
        tenantId: ctx.tenantId,
        type: 'PM_CHECKLIST_SIGN_OFF_REQUESTED',
        toEmail: to.email,
        entityId: `signOff:${asked.signOffId}`,
        payload: { module: 'PM', fields: { name: to.name || to.email, label: asked.section, record: asked.record, link: appLink(asked.path) } },
        sourceModules: ['PM'],
        requestId: ctx.requestId,
    });
}

/** What a completed record's email is about, in the outbox row's key: the record and its reader, whom the outbox asks about again as it leaves. */
const recordEmailEntity = (recordId: string, userId: string) => `record:${recordId}:${userId}`;
const RECORD_EMAIL = /:record:([\w-]{1,64}):([\w-]{1,64}):\d{4}-\d{2}-\d{2}$/;

/** The record and the reader a completed record's queued email names, or null. */
export function recordEmailOf(dedupeKey: string): { recordId: string; userId: string } | null {
    const found = RECORD_EMAIL.exec(dedupeKey);
    return found ? { recordId: found[1]!, userId: found[2]! } : null;
}

/** A completed checklist record, to one of its people at once (A33e; Islestone's decision 475): the record and what its checks came to, never a check, a remark or a person. Its PDF joins it as it leaves. */
export async function mailRecordCompleted(
    db: PrismaTx,
    ctx: RequestContext,
    done: { recordId: string; userId: string; record: string; counts: Readonly<Record<'passed' | 'failed' | 'notApplicable' | 'opened', number>>; path: string },
    to: MailContact,
): Promise<boolean> {
    const { passed, failed, notApplicable, opened } = done.counts;
    return Boolean(
        await enqueueEmail(db, {
            tenantId: ctx.tenantId,
            type: 'PM_CHECKLIST_RECORD_COMPLETED',
            toEmail: to.email,
            entityId: recordEmailEntity(done.recordId, done.userId),
            payload: {
                module: 'PM',
                fields: { name: to.name || to.email, label: done.record, passed: String(passed), failed: String(failed), notApplicable: String(notApplicable), opened: String(opened), link: appLink(done.path) },
            },
            sourceModules: ['PM'],
            requestId: ctx.requestId,
        }),
    );
}

/** What a status report's email is about, in the outbox row's key: the report and its reader, whom the outbox asks about again as it leaves. */
const STATUS_REPORT_EMAIL = /:statusReport:([\w-]{1,64}):([\w-]{1,64}):\d{4}-\d{2}-\d{2}$/;

/** The report and the reader a status report's queued email names, or null. */
export function statusReportEmailOf(dedupeKey: string): { reportId: string; userId: string } | null {
    const found = STATUS_REPORT_EMAIL.exec(dedupeKey);
    return found ? { reportId: found[1]!, userId: found[2]! } : null;
}

/**
 * A status report's draft that waits for its writer, or a filed report, to one
 * person at once (7.4c): its bell's own title and sentence, the sections a model
 * drafted (7.4d) and a link, never a text or a figure of it, and no file: nothing keeps
 * a report's PDF, so there is none whose malware check an email could rely on, as a
 * checklist record's does.
 */
export async function mailStatusReport(
    db: PrismaTx,
    ctx: RequestContext,
    type: 'PM_STATUS_REPORT_DRAFTED' | 'PM_STATUS_REPORT_FILED',
    said: { reportId: string; userId: string; label: string; title: string; message: string; path: string; draftedByModel: readonly string[] },
    to: MailContact,
): Promise<boolean> {
    return Boolean(
        await enqueueEmail(db, {
            tenantId: ctx.tenantId,
            type,
            toEmail: to.email,
            entityId: `statusReport:${said.reportId}:${said.userId}`,
            payload: { module: 'PM', fields: { name: to.name || to.email, label: said.label, title: said.title, message: said.message, link: appLink(said.path), ...(said.draftedByModel.length > 0 ? { draftedByModel: said.draftedByModel.join(' ') } : {}) } },
            sourceModules: ['PM'],
            requestId: ctx.requestId,
        }),
    );
}

/** An automation rule's notice to one person at once (A35c; Islestone's decision 624): the rule's name and the words it was given, and where to look. */
export async function mailAutomationNotice(
    db: PrismaTx,
    ctx: RequestContext,
    notice: { executionId: string; rule: string; words: string },
    to: MailContact,
    { link, opens }: { link: string; opens: 'item' | 'page' | null },
): Promise<boolean> {
    return Boolean(
        await enqueueEmail(db, {
            tenantId: ctx.tenantId,
            type: 'PM_AUTOMATION_NOTICE',
            toEmail: to.email,
            entityId: `automation:${notice.executionId}`,
            payload: { module: 'PM', fields: { name: to.name || to.email, rule: notice.rule, words: notice.words, opens, link } },
            sourceModules: ['PM'],
            requestId: ctx.requestId,
        }),
    );
}
