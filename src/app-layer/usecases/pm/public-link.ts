/**
 * Public links as the people of a workspace manage them (Islestone module 8.4e; plan 4.3
 * of phase 8): a project's roadmap, or one page, shown to anyone with an address, until a
 * day somebody chose.
 *
 *   - THE SWITCH. A workspace has none until an Owner of the module turns them on.
 *     Turning them off ends every link there is.
 *   - ONE LINK for a project and one for a page. Making another takes the first one's
 *     place, so an address that got into the wrong hands is changed by one act.
 *   - THE ADDRESS IS SHOWN ONCE. 32 random bytes, of which the workspace keeps the
 *     SHA-256 alone: nobody can read it again, not here, not in an export, not in the
 *     audit log, which names links by their ids.
 *   - IT ENDS, always, at most a year from today.
 *   - WHAT CAN HAVE ONE: a project that is not archived and not private, and a text page
 *     of such a project or of the workspace. A canvas has none: it is drawn from the
 *     module's own records.
 *
 * What an address shows, and to whom, is `public-link-read.ts`. What ends a link besides
 * its last day is `public-link-end.ts`.
 */
import { createHash, randomBytes } from 'node:crypto';

import { fromEpochDay, toEpochDay, todayIn, type EpochDay } from '@/app-layer/domain/pm/schedule/calendar';
import { logEvent } from '@/app-layer/events/audit';
import { appLink } from '@/app-layer/notifications/app-link';
import { isOpenProject, seesProjectOrNone, visibleProjects } from '@/app-layer/policies/pm/project-visibility';
import { assertCanReadPublicLinks, assertCanReadSubject, assertCanShareWithAnyone, assertCanSwitchPublicLinks, mayShareWithAnyone, maySwitchPublicLinks } from '@/app-layer/policies/pm/public-link';
import { PageRepository } from '@/app-layer/repositories/pm/PageRepository';
import { PmMemberRepository } from '@/app-layer/repositories/pm/PmMemberRepository';
import { ProjectRepository } from '@/app-layer/repositories/pm/ProjectRepository';
import { PublicLinkRepository, type ListedPublicLinkRow, type PublicLinkRow, type PublicLinkSubject } from '@/app-layer/repositories/pm/PublicLinkRepository';
import type { RequestContext } from '@/app-layer/types';
import { lockActiveMaker } from '@/app-layer/usecases/active-maker';
import type { PrismaTx } from '@/lib/db-context';
import { badRequest, ConflictError, forbidden, notFound } from '@/lib/errors/types';
import { isCalendarDate, todayClock } from '@/lib/pm/clock';
import { runInPmContext, runInPmReadContext } from '@/lib/pm/db-context';
import { PUBLIC_LINK_DEFAULT_DAYS, PUBLIC_LINK_MAX_DAYS, PUBLIC_LINKS_PER_WORKSPACE } from '@/lib/pm/public-links/config';
import { publicSharePath } from '@/lib/pm/public-links/paths';
import { isPmPublicLinksOpen } from '@/lib/pm/public-links/switch';
import type { ListedPublicLink, MadePublicLink, PublicLinkData, PublicLinkSettingsData, PublicLinkState } from '@/lib/pm/public-links/types';

import { loadReadablePage } from './page';
import { endPublicLinks } from './public-link-end';
import { resolveWorkingCalendars } from './working-calendar';

const DAY = 86_400_000;

/** Today in the workspace's own calendar: the day a link's last day is compared with, for whoever makes it and for whoever opens it. */
export async function publicLinkToday(db: PrismaTx, ctx: Pick<RequestContext, 'tenantId'>): Promise<EpochDay> {
    const zone = (await resolveWorkingCalendars(db, ctx, [])).workspace.timeZone;
    return todayIn(zone, todayClock(zone));
}

/** A day as a date-only column holds it. */
export const dateOf = (day: EpochDay): Date => new Date(day * DAY);
const textOf = (day: Date): string => fromEpochDay(toEpochDay(day));

/** The only thing kept of an address. */
export const publicTokenHash = (token: string): string => createHash('sha256').update(token).digest('hex');

function assertOffered(): void {
    if (!isPmPublicLinksOpen()) throw notFound('Public links are not available.');
}

const switchedOff = () => new ConflictError('Public links are turned off for this workspace.', { reason: 'PUBLIC_LINKS_OFF' });

function toData(row: PublicLinkRow, names: ReadonlyMap<string, { name: string | null }>): PublicLinkData {
    return {
        lastDay: textOf(row.lastDay),
        madeAt: row.createdAt.toISOString(),
        madeBy: names.get(row.createdByUserId)?.name ?? null,
        lastOpenedOn: row.lastOpenedOn ? textOf(row.lastOpenedOn) : null,
    };
}

// ─── What a link would show, as it is now ─────────────────────────────────

interface Subject {
    readonly projectId: string | null;
    readonly archived: boolean;
    /** A page's kind; null for a project's roadmap. */
    readonly kind: 'TEXT' | 'CANVAS' | null;
}

/** What the caller sees of it; a 404 for what they do not. */
async function loadSubject(db: PrismaTx, ctx: RequestContext, of: PublicLinkSubject): Promise<Subject> {
    const v = await visibleProjects(ctx, db);
    if ('pageId' in of) {
        const { page, scope } = await loadReadablePage(db, ctx, v, of.pageId);
        return { projectId: page.projectId, archived: scope.kind === 'project' && scope.archived, kind: page.kind };
    }
    const project = await ProjectRepository.getVisible(db, ctx, v, of.projectId);
    if (!project) throw notFound('Project not found');
    return { projectId: project.id, archived: project.archivedAt !== null, kind: null };
}

/** Why a link may not be made to it, or null. */
async function refusalFor(db: PrismaTx, ctx: RequestContext, subject: Subject): Promise<(() => Error) | null> {
    if (subject.kind === 'CANVAS') return () => badRequest('Only a text page can have a public link.', { reason: 'NOT_A_TEXT_PAGE' });
    if (subject.archived) return () => new ConflictError('An archived project cannot have a public link.', { reason: 'PROJECT_ARCHIVED' });
    if (!(await isOpenProject(db, ctx.tenantId, subject.projectId))) return () => new ConflictError('A private project cannot have a public link.', { reason: 'PROJECT_PRIVATE' });
    return null;
}

/**
 * What a project's page and a page's own page show of its link: that anyone can open it
 * and until when, to everybody who reads it; and whether the reader may make or end one.
 * Null where the workspace has no public links and this has none, and for a guest
 * (8.4f), who is told nothing of how the workspace shares.
 */
export async function getPublicLinkState(ctx: RequestContext, of: PublicLinkSubject): Promise<PublicLinkState | null> {
    if (!isPmPublicLinksOpen() || ctx.projectGuest) return null;
    await assertCanReadSubject(ctx, of);
    return runInPmReadContext(ctx, async (db) => {
        if (!(await PublicLinkRepository.settings(db, ctx))?.linksOn) return null;
        const subject = await loadSubject(db, ctx, of);
        const today = await publicLinkToday(db, ctx);
        const row = await PublicLinkRepository.openLinkOf(db, ctx, of, dateOf(today));
        const mayShare = mayShareWithAnyone(ctx) && (await refusalFor(db, ctx, subject)) === null;
        if (!row && !mayShare) return null;
        return {
            link: row && toData(row, await PmMemberRepository.partiesOf(db, ctx, [row.createdByUserId])),
            mayShare,
            days: mayShare ? { today: fromEpochDay(today), suggested: fromEpochDay(today + PUBLIC_LINK_DEFAULT_DAYS), latest: fromEpochDay(today + PUBLIC_LINK_MAX_DAYS) } : null,
        };
    });
}

// ─── Making and ending ────────────────────────────────────────────────────

/** The last day somebody asked for, when it is a day from today to a year from today. */
function checkedLastDay(raw: string, today: EpochDay): EpochDay {
    if (!isCalendarDate(raw)) throw badRequest('Choose the last day the link opens.', { reason: 'LAST_DAY_INVALID' });
    const day = toEpochDay(raw);
    if (day < today) throw badRequest('The last day has passed.', { reason: 'LAST_DAY_PASSED' });
    if (day > today + PUBLIC_LINK_MAX_DAYS) throw badRequest(`A public link opens for at most ${PUBLIC_LINK_MAX_DAYS} days.`, { reason: 'LAST_DAY_TOO_FAR' });
    return day;
}

/**
 * Make the link of a project's roadmap or of a page, in the place of the one it has. The
 * address is in this answer and nowhere else.
 */
export async function makePublicLink(ctx: RequestContext, of: PublicLinkSubject, input: { lastDay: string }): Promise<MadePublicLink> {
    assertOffered();
    await assertCanShareWithAnyone(ctx, of);
    const token = randomBytes(32).toString('base64url');
    return runInPmContext(ctx, async (db) => {
        // What the caller may not see is a 404 before anything else is said of it.
        const seen = await loadSubject(db, ctx, of);
        // Whoever is leaving the workspace opens no door behind them, however their membership ends.
        await lockActiveMaker(db, ctx);
        if (!(await PmMemberRepository.lockMembership(db, ctx, ctx.userId))) throw forbidden('You are no longer a member of this workspace.');
        if (!(await PublicLinkRepository.lockSwitchedOn(db, ctx))) throw switchedOff();
        if (seen.projectId) await PublicLinkRepository.lockProject(db, ctx, seen.projectId);
        if ('pageId' in of) await PageRepository.lockForWrite(db, ctx, [of.pageId]);
        // Read again under the locks: archived, deleted, moved or made private a moment ago is refused.
        const subject = await loadSubject(db, ctx, of);
        if (subject.projectId !== seen.projectId) throw new ConflictError('This page was moved while you were sharing it. Try again.', { reason: 'PAGE_MOVED' });
        const refusal = await refusalFor(db, ctx, subject);
        if (refusal) throw refusal();

        const today = await publicLinkToday(db, ctx);
        const lastDay = checkedLastDay(input.lastDay, today);
        await PublicLinkRepository.removePast(db, ctx, dateOf(today));
        const before = await PublicLinkRepository.openLinkOf(db, ctx, of, dateOf(today));
        if (before) await endPublicLinks(db, ctx, { id: before.id }, 'REPLACED');
        if ((await PublicLinkRepository.count(db, ctx)) >= PUBLIC_LINKS_PER_WORKSPACE) {
            throw new ConflictError(`A workspace has at most ${PUBLIC_LINKS_PER_WORKSPACE} public links. End one first.`, { reason: 'TOO_MANY_PUBLIC_LINKS' });
        }
        const row = await PublicLinkRepository.create(db, ctx, of, { tokenHash: publicTokenHash(token), lastDay: dateOf(lastDay) });
        await logEvent(db, ctx, {
            action: 'PUBLIC_LINK_MADE',
            entityType: 'PublicLink',
            entityId: row.id,
            details: `Made a public link to ${'pageId' in of ? 'a page' : "a project's roadmap"}`,
            detailsJson: { category: 'entity_lifecycle', entityName: 'PublicLink', operation: 'created', summary: 'PUBLIC_LINK_MADE' },
            // What it shows by id, and never the address or anything it could be found from.
            metadata: { ...of, lastDay: fromEpochDay(lastDay) },
        });
        return { link: toData(row, await PmMemberRepository.partiesOf(db, ctx, [row.createdByUserId])), address: appLink(publicSharePath(token)) };
    });
}

/** End the link of a project's roadmap or of a page. Allowed whatever is switched on or off: closing a door never waits for anything. */
export async function endPublicLink(ctx: RequestContext, of: PublicLinkSubject): Promise<{ ended: boolean }> {
    await assertCanShareWithAnyone(ctx, of);
    return runInPmContext(ctx, async (db) => {
        await loadSubject(db, ctx, of);
        const row = await PublicLinkRepository.openLinkOf(db, ctx, of, dateOf(await publicLinkToday(db, ctx)));
        return { ended: row !== null && (await endPublicLinks(db, ctx, { id: row.id }, 'BY_HAND')).length === 1 };
    });
}

// ─── The workspace's list and switch ──────────────────────────────────────

const pathOf = (row: ListedPublicLinkRow): string => (row.pageId ? `/pm/pages/${row.pageId}` : `/pm/projects/${row.project!.keyPrefix}`);

async function settingsData(db: PrismaTx, ctx: RequestContext): Promise<PublicLinkSettingsData> {
    const settings = await PublicLinkRepository.settings(db, ctx);
    const v = await visibleProjects(ctx, db);
    // A project that is private has no link; this is for the moment between the two.
    const rows = (await PublicLinkRepository.listOpen(db, ctx, dateOf(await publicLinkToday(db, ctx)))).filter((r) => seesProjectOrNone(v, r.projectId ?? r.page?.projectId ?? null));
    const names = await PmMemberRepository.partiesOf(db, ctx, rows.map((r) => r.createdByUserId));
    return {
        linksOn: settings?.linksOn === true,
        version: settings?.version ?? 0,
        mayChange: maySwitchPublicLinks(ctx),
        links: rows.map((r): ListedPublicLink => ({ id: r.id, shows: r.pageId ? 'page' : 'roadmap', name: r.page?.title ?? r.project?.name ?? '', path: pathOf(r), ...toData(r, names) })),
    };
}

/** Whether the workspace has public links, and what is public now. */
export async function getPublicLinkSettings(ctx: RequestContext): Promise<PublicLinkSettingsData> {
    assertOffered();
    await assertCanReadPublicLinks(ctx);
    return runInPmReadContext(ctx, (db) => settingsData(db, ctx));
}

/** Turn public links on for the workspace, or off, which ends every one of them. */
export async function setPublicLinksOn(ctx: RequestContext, linksOn: boolean, expectedVersion?: number): Promise<PublicLinkSettingsData> {
    assertOffered();
    await assertCanSwitchPublicLinks(ctx);
    return runInPmContext(ctx, async (db) => {
        const before = await PublicLinkRepository.settings(db, ctx);
        const version = expectedVersion ?? before?.version ?? 0;
        if (version === (before?.version ?? 0) && linksOn === (before?.linksOn === true)) return settingsData(db, ctx);
        if (version !== (before?.version ?? 0) || (await PublicLinkRepository.setSwitch(db, ctx, version, linksOn)) !== 1) {
            throw new ConflictError('This changed since you read it.', { reason: 'VERSION_CONFLICT', current: await settingsData(db, ctx) });
        }
        const ended = linksOn ? 0 : (await endPublicLinks(db, ctx, 'ALL', 'SWITCHED_OFF')).length;
        await logEvent(db, ctx, {
            action: 'PUBLIC_LINK_SETTINGS_CHANGED',
            entityType: 'TenantPublicLinkSettings',
            entityId: ctx.tenantId,
            details: linksOn ? 'Public links turned on' : 'Public links turned off',
            detailsJson: { category: 'entity_lifecycle', entityName: 'TenantPublicLinkSettings', operation: before ? 'updated' : 'created', changedFields: ['linksOn'], before: { linksOn: before?.linksOn === true }, after: { linksOn } },
            ...(linksOn ? {} : { metadata: { ended } }),
        });
        return settingsData(db, ctx);
    });
}
