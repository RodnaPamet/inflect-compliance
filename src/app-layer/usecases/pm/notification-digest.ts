/**
 * One workspace's daily digest (Islestone module A12e; Islestone's
 * `src/app-layer/jobs/notification-digest.ts`, same licensor; its owner
 * decision 133), run by the `pm-notification-digest` job in the morning, after
 * the due reminders, as the workspace's system user, which acts for nobody.
 *
 * One email a day to each member with something they take DAILY: their open
 * items overdue, due today or due within `DUE_SOON_DAYS`, assigned to them or
 * waiting on them, when their choice for due dates is the digest; and the
 * bells of their other daily types still unread, not done, and rung in the last 24
 * hours. The due bells are never listed twice: the due section stands for them.
 *
 * Everything is asked again when the digest is built, never trusted from the
 * bell: the person is an ACTIVE member with a role in the module; each item is
 * live, in a live, unarchived project their role sees; a bell about a page goes
 * only to somebody who still reads it (A26a), and one about a checklist record
 * likewise (A32d); a bell about a request
 * goes only to somebody who still reads intake, one about a submitted
 * timesheet to whoever still approves weeks, one about the reader's own week
 * while they still record time (A20a), an automation rule's notice as the item or
 * the page it is about, if any (A35c), a bell that speaks of a private project in
 * any other way to those who see the project (8.4b), and a bell whose record is gone
 * is dropped. The email carries keys, titles, dates and the bells' own
 * sentences, never a description or a comment.
 *
 * Members are read in pages, each page's bells and items in one read each. A
 * second run the same day mails nobody twice (`enqueueEmail`'s key names the
 * address and the day).
 */
import { bellSubject } from '@/app-layer/domain/pm/bell-key';
import { DUE_SOON_DAYS } from '@/app-layer/domain/pm/work-item-due';
import { formatKey } from '@/app-layer/domain/pm/work-item-key';
import { appLink } from '@/app-layer/notifications/app-link';
import { enqueueEmail } from '@/app-layer/notifications/enqueue';
import { readPreferenceCeiling } from '@/app-layer/notifications/pm/deliveries';
import { pmHomeLink, pmPreferencesLink } from '@/app-layer/notifications/pm/mail';
import { resolveTenantSlugForLinks, tenantPageLink } from '@/app-layer/notifications/tenant-link';
import { seesProject, type ProjectVisibility } from '@/app-layer/policies/pm/project-visibility';
import { readsStatusReports } from '@/app-layer/policies/pm/status-report';
import { ChecklistRecordRepository } from '@/app-layer/repositories/pm/ChecklistRecordRepository';
import { PageRepository } from '@/app-layer/repositories/pm/PageRepository';
import { PmInboxRepository } from '@/app-layer/repositories/pm/PmInboxRepository';
import { PmMemberRepository } from '@/app-layer/repositories/pm/PmMemberRepository';
import { PmNotificationPreferenceRepository } from '@/app-layer/repositories/pm/PmNotificationPreferenceRepository';
import { StatusReportRepository } from '@/app-layer/repositories/pm/StatusReportRepository';
import { WorkItemRepository } from '@/app-layer/repositories/pm/WorkItemRepository';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import type { DueGroup } from '@/lib/modules/pm/notice-emails';
import { DUE_TYPE, PREFERENCE_TYPES, resolveDelivery, type BellAbout, type PreferenceType } from '@/lib/modules/pm/notification-preferences';
import { runInPmContext } from '@/lib/pm/db-context';

import { asksItsRecord, projectsOfBells } from './bell-projects';
import { dueToday } from './bells';

/** Members read and mailed in one transaction. */
export const DIGEST_MEMBER_PAGE = 200;
/** Lines of each section; the rest are counted. */
export const DIGEST_SECTION_CAP = 50;
const DAY_MS = 86_400_000;

interface Reader {
    userId: string;
    name: string;
    email: string;
    due: boolean;
    bellTypes: ReadonlySet<PreferenceType>;
    visibility: ProjectVisibility;
    /** Whether they may still read what a bell not about an item is about (a page, a checklist record, a status report: any, before its project is asked). */
    reads: Readonly<Record<Exclude<BellAbout, 'workItem'>, boolean>>;
}

const sees = (r: Reader, projectId: string) => seesProject(r.visibility, projectId);

/** When a date-only due date falls, from today. */
export function dueGroup(dueDate: Date, today: Date): DueGroup {
    const days = Math.round((dueDate.getTime() - today.getTime()) / DAY_MS);
    return days < 0 ? 'OVERDUE' : days === 0 ? 'TODAY' : 'SOON';
}

export async function mailWorkspaceDigests(ctx: RequestContext, now: Date = new Date(), pageSize = DIGEST_MEMBER_PAGE): Promise<{ members: number; digests: number }> {
    const result = { members: 0, digests: 0 };
    let after: string | null = null;
    for (;;) {
        const from: string | null = after;
        // guardrail-allow: n+1 — one bounded page of members a pass, its reads batched.
        const page = await runInPmContext(ctx, async (db) => {
            const ceiling = await readPreferenceCeiling(db, ctx.tenantId);
            // Email switched off for the workspace: nobody is mailed, nothing is read.
            if (!ceiling.emailEnabled) return { scanned: 0, last: null, digests: 0 };
            const members = await PmMemberRepository.rolePage(db, ctx, from, pageSize);
            const stored = new Map((await PmNotificationPreferenceRepository.listFor(db, ctx.tenantId, members.people.map((p) => p.userId))).map((r) => [`${r.userId}:${r.type}`, r]));
            const readers = members.people.flatMap((p): Reader[] => {
                const daily = PREFERENCE_TYPES.filter((type) => resolveDelivery(type, stored.get(`${p.userId}:${type}`) ?? null, ceiling).email === 'DAILY');
                if (!p.email || daily.length === 0) return [];
                return [
                    {
                        userId: p.userId,
                        name: p.name ?? p.email,
                        email: p.email,
                        due: daily.includes(DUE_TYPE),
                        bellTypes: new Set(daily.filter((t) => t !== DUE_TYPE)),
                        visibility: p.visibility,
                        reads: { page: p.permissions.pm_pages.view, checklistRecord: p.permissions.pm_checklists.view, statusReport: readsStatusReports(p.permissions), intakeRequest: p.permissions.pm_intake.view, timesheet: p.permissions.pm_time.approve, ownWeek: p.permissions.pm_time.track, ownTimeOff: p.permissions.pm_workload.view, ownCalendar: p.permissions.pm_work_items.view, ownReply: p.permissions.pm_work_items.view, automationRules: p.permissions.pm_automations.manage, ruleWords: true, webhook: p.permissions.pm_integrations.manage, chatConnection: p.permissions.pm_integrations.manage, import: p.permissions.pm_admin.manage },
                    },
                ];
            });
            return { scanned: members.scanned, last: members.last, digests: await mailPage(db, ctx, readers, now) };
        });
        result.members += page.scanned;
        result.digests += page.digests;
        if (page.scanned < pageSize || page.last === null) return result;
        after = page.last;
    }
}

async function mailPage(db: PrismaTx, ctx: RequestContext, readers: readonly Reader[], now: Date): Promise<number> {
    if (readers.length === 0) return 0;
    const today = dueToday(now);
    const slug = await resolveTenantSlugForLinks(db, ctx);
    const home = pmHomeLink(slug);
    if (home === null) return 0;

    const take = (people: number) => people * (DIGEST_SECTION_CAP + 1);
    const ringing = readers.filter((r) => r.bellTypes.size > 0);
    const bells = await PmInboxRepository.unreadSince(db, ctx, {
        userIds: ringing.map((r) => r.userId),
        types: [...new Set(ringing.flatMap((r) => [...r.bellTypes]))],
        since: new Date(now.getTime() - DAY_MS),
        until: now,
        take: take(ringing.length),
    });
    const idsAbout = (about: BellAbout) => [...new Set(bells.flatMap((b) => { const s = bellSubject(b); return s?.about === about ? [s.id] : []; }))];
    const projectOf = await WorkItemRepository.projectsOfLiveItems(db, ctx, idsAbout('workItem'));
    // Live pages of the workspace's tree and of live projects; whether each reader sees the project is asked below.
    const pageOf = new Map((await PageRepository.refsByIds(db, ctx, { kind: 'ALL' }, idsAbout('page'))).map((p) => [p.id, p]));
    const recordOf = new Map((await ChecklistRecordRepository.refsByIds(db, ctx, { kind: 'ALL' }, idsAbout('checklistRecord'))).map((r) => [r.id, r.projectId]));
    const reportOf = new Map((await StatusReportRepository.refsByIds(db, ctx, { kind: 'ALL' }, idsAbout('statusReport'))).map((r) => [r.id, r.projectId]));
    // Of the other kinds only the project is asked, and only for somebody who does not see every one.
    const projectsOf = ringing.every((r) => r.visibility.kind === 'ALL') ? new Map<string, ReadonlySet<string>>() : await projectsOfBells(db, ctx, bells.filter((b) => !asksItsRecord(b)));
    const dueReaders = readers.filter((r) => r.due).map((r) => r.userId);
    const items = await WorkItemRepository.digestDueItems(db, ctx, dueReaders, new Date(today.getTime() + DUE_SOON_DAYS * DAY_MS), take(dueReaders.length));

    let digests = 0;
    for (const reader of readers) {
        const mine = bells.filter((b) => {
            const subject = b.userId === reader.userId && reader.bellTypes.has(b.type as PreferenceType) ? bellSubject(b) : null;
            if (!subject) return false;
            if (subject.about === 'page') {
                const page = pageOf.get(subject.id);
                return page !== undefined && reader.reads.page && (page.projectId === null || sees(reader, page.projectId));
            }
            if (subject.about !== 'workItem' && !reader.reads[subject.about]) return false;
            if (subject.about !== 'workItem' && subject.about !== 'checklistRecord' && subject.about !== 'statusReport') return [...(projectsOf.get(b.dedupeKey!) ?? [])].every((id) => sees(reader, id));
            const projectId = { workItem: projectOf, checklistRecord: recordOf, statusReport: reportOf }[subject.about].get(subject.id);
            return projectId !== undefined && sees(reader, projectId);
        });
        const due = reader.due ? items.filter((i) => (i.assigneeId === reader.userId || i.waitingOnUserId === reader.userId) && sees(reader, i.projectId)) : [];
        if (mine.length === 0 && due.length === 0) continue;
        // guardrail-allow: n+1 — one outbox row per person with a digest, deduplicated per address and day.
        const written = await enqueueEmail(db, {
            tenantId: ctx.tenantId,
            type: 'PM_NOTIFICATION_DIGEST',
            toEmail: reader.email,
            entityId: `digest:${today.toISOString().slice(0, 10)}`,
            payload: {
                module: 'PM',
                fields: {
                    name: reader.name,
                    homeLink: home,
                    preferencesLink: pmPreferencesLink(slug),
                    due: due.slice(0, DIGEST_SECTION_CAP).map((i) => {
                        const key = formatKey(i.project.keyPrefix, i.number);
                        return {
                            key,
                            title: i.title,
                            dueDate: i.dueDate!.toISOString().slice(0, 10),
                            group: dueGroup(i.dueDate!, today),
                            waitingOnYou: i.waitingOnUserId === reader.userId && i.assigneeId !== reader.userId ? 'yes' : null,
                            link: appLink(tenantPageLink(slug, `/pm/work-items/${encodeURIComponent(key)}`)!),
                        };
                    }),
                    moreDue: String(Math.max(0, due.length - DIGEST_SECTION_CAP)),
                    bells: mine.slice(0, DIGEST_SECTION_CAP).map((b) => ({ type: b.type, title: b.title, message: b.message, link: b.linkUrl ? appLink(b.linkUrl) : null })),
                    moreBells: String(Math.max(0, mine.length - DIGEST_SECTION_CAP)),
                },
            },
            sourceModules: ['PM'],
            requestId: ctx.requestId,
        });
        if (written) digests += 1;
    }
    return digests;
}
