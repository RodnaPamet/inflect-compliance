/**
 * The guests of a project (Islestone module 8.4g; plan 4.4 of phase 8; Islestone's
 * roadmap 8.4, same licensor): people of other companies are invited to one project at
 * one level, given another level, and their access is ended.
 *
 * WHO. Whoever decides who sees a project (`pm_projects.manage_members`), sees this one,
 * and is a person (`policies/pm/guests.ts`). Somebody who does not see the project is
 * answered as if it did not exist, before anything else is asked.
 *
 * ONE INVITATION AN ADDRESS. It is Platform's (`usecases/module-guests.ts`), bound to the
 * address, for one use, for seven days. A second project for somebody who has not
 * answered yet is added to the one that waits, under a new link; somebody who is a guest
 * already gets the project at once and no invitation; somebody of the workspace is
 * refused, for they are no guest. What an invitation opens is asked again when it is
 * used (`guest-invitation.ts`).
 *
 * WHAT IT ENDS IS SAID FIRST, by {@link guestEnds}, which the act asks again while it
 * holds the project. The project is closed to the guest in the act itself, since every
 * read asks for their row; what they hold there is taken off by the job
 * (`project-outsiders.ts`). WITH THEIR LAST PROJECT THEY LEAVE THE WORKSPACE, in the same
 * transaction, by the function that removes a member: a guest of nothing has no business
 * in it. Removing them on the Members page is that same function, and ends every project.
 *
 * THEIR FIRM (8.4h, `firms.ts`) may be said as they are invited. It is one record of the
 * workspace, so for somebody who is a guest already it replaces the one they were from in
 * every project; where none is said, nothing changes.
 *
 * TURNS. Whatever changes who is a guest of a workspace takes `holdGuests` first, then the
 * project's row. So two invitations to one address, one to the last free place, and an
 * end beside a new project each read what the other left.
 *
 * A WRITE OF THEIRS THAT IS UNDER WAY as the level is lowered or their access ends finishes
 * as if it had come a moment earlier: it read their place before, and nothing makes it
 * wait. The next request reads what is true then. That is on purpose: a lock would be one
 * on every write of everybody, and what such a write leaves is what they could have sent a
 * second earlier (`docs/pm/guests.md`, "Another level, and the end").
 */
import { logEvent } from '@/app-layer/events/audit';
import { assertCanManageGuests, mayManageGuests } from '@/app-layer/policies/pm/guests';
import { visibleProjects } from '@/app-layer/policies/pm/project-visibility';
import { assertCanReadWorkConfig } from '@/app-layer/policies/pm/work-config';
import { FirmRepository } from '@/app-layer/repositories/pm/FirmRepository';
import { GuestRepository } from '@/app-layer/repositories/pm/GuestRepository';
import { PageRepository } from '@/app-layer/repositories/pm/PageRepository';
import { PmMemberRepository } from '@/app-layer/repositories/pm/PmMemberRepository';
import { ProjectAccessRepository, type GuestPlace } from '@/app-layer/repositories/pm/ProjectAccessRepository';
import { ProjectHoldingsRepository } from '@/app-layer/repositories/pm/ProjectHoldingsRepository';
import { ProjectRepository } from '@/app-layer/repositories/pm/ProjectRepository';
import type { RequestContext } from '@/app-layer/types';
import { countGuestsHere, endGuestMembership, readGuestTerms, withdrawProjectGuestInviteInTx, writeProjectGuestInviteInTx } from '@/app-layer/usecases/module-guests';
import type { PrismaTx } from '@/lib/db-context';
import { badRequest, ConflictError, notFound } from '@/lib/errors/types';
import type { PmGuestLevel } from '@/lib/modules/pm/contract/guest-routes';
import { runInPmContext, runInPmReadContext } from '@/lib/pm/db-context';
import { GUESTS_PER_PROJECT, guestAllowance } from '@/lib/pm/guests/config';
import { isPmGuestsOpen } from '@/lib/pm/guests/switch';
import type { GuestEnds, ProjectGuestsData } from '@/lib/pm/guests/types';
import { addedUp } from '@/lib/pm/projects/access';

import { auditWords } from './audit-words';
import { syncCalendars } from './calendar-sync-enqueue';
import { offeredFirmInTx, setFirmOfPersonInTx } from './firms';
import { offersThatOpen } from './guest-invitation';
import { askAccessCleanup, tellSightChanged } from './project-outsiders';

/** What an email about a guest's place names, for whoever sends it once the act has committed. */
export interface GuestNews {
    to: string;
    /** Who did it; null when they gave no name. */
    by: string | null;
    projectName: string;
    keyPrefix: string;
    level: PmGuestLevel;
}

type Project = NonNullable<Awaited<ReturnType<typeof ProjectRepository.getVisible>>>;

function assertOpen(): void {
    if (!isPmGuestsOpen()) throw notFound('Guests are not available.');
}

const switchedOff = () => new ConflictError('Guests are turned off for this workspace.', { reason: 'GUESTS_OFF' });
const notHere = () => notFound('This person is not a guest of the project.');

/** The project as the caller sees it, or a 404 that says no more than that. */
async function load(db: PrismaTx, ctx: RequestContext, projectId: string): Promise<Project> {
    const project = await ProjectRepository.getVisible(db, ctx, await visibleProjects(ctx, db), projectId);
    if (!project) throw notFound('Project not found');
    return project;
}

/** The project, held against whoever else changes who sees it, read again as the caller sees it now. */
async function hold(db: PrismaTx, ctx: RequestContext, projectId: string): Promise<Project> {
    await load(db, ctx, projectId);
    await ProjectAccessRepository.holdGuests(db, ctx.tenantId);
    if (!(await ProjectAccessRepository.hold(db, ctx, projectId))) throw notFound('Project not found');
    return load(db, ctx, projectId);
}

// ─── Reading ────────────────────────────────────────────────────────────────

/**
 * The guests of a project. Everybody of the workspace who sees the project is told who
 * they are, by name; their addresses and the invitations that wait are for whoever may
 * change them.
 */
export async function getProjectGuests(ctx: RequestContext, projectId: string): Promise<ProjectGuestsData> {
    await assertCanReadWorkConfig(ctx);
    return runInPmReadContext(ctx, async (db) => {
        return shown(db, ctx, await load(db, ctx, projectId));
    });
}

async function shown(db: PrismaTx, ctx: RequestContext, project: Project): Promise<ProjectGuestsData> {
    const projectId = project.id;
    const settings = await GuestRepository.settings(db, ctx);
    const on = isPmGuestsOpen() && settings?.guestsOn === true;
    const canManage = mayManageGuests(ctx);
    const places = await ProjectAccessRepository.guestsOf(db, ctx, projectId);
    const people = await PmMemberRepository.contactsOf(db, ctx, [...places.map((p) => p.userId), ...places.map((p) => p.addedById)]);
    const standing = await PmMemberRepository.partiesOf(db, ctx, places.map((p) => p.userId));
    const waiting = canManage ? await GuestRepository.waitingIn(db, ctx, projectId, new Date()) : [];
    const open = new Set((await offersThatOpen(db, ctx, settings, waiting)).map((o) => o.inviteId));
    const firmOf = await FirmRepository.firmNamesOfPeople(db, ctx, places.map((p) => p.userId));
    const levels = canManage && on && project.archivedAt === null ? settings.levels : [];
    const firms = canManage ? await FirmRepository.list(db, ctx) : [];
    return {
        projectId,
        on,
        guests: places.map((p) => ({
            userId: p.userId,
            name: people.get(p.userId)?.name ?? null,
            email: canManage ? people.get(p.userId)?.email ?? null : null,
            level: p.level,
            firm: firmOf.get(p.userId) ?? null,
            since: p.createdAt.toISOString(),
            addedBy: people.get(p.addedById)?.name ?? null,
            isAway: standing.get(p.userId)?.active === false,
        })),
        waiting: waiting.map((w) => ({ inviteId: w.inviteId, email: w.email, level: w.level, firm: firms.find((f) => f.id === w.firmId)?.name ?? null, expiresAt: w.expiresAt.toISOString(), opens: open.has(w.inviteId) })),
        canManage,
        levels,
        firms: levels.length > 0 ? firms.filter((f) => !f.retired) : [],
    };
}

// ─── Inviting ───────────────────────────────────────────────────────────────

export type InvitedGuest = { news: GuestNews; guests: ProjectGuestsData } & ({ did: 'INVITED'; url: string; expiresAt: Date } | { did: 'ADDED' });

/** Let a person of another company into a project. `url` is the invitation's link, given here once; the caller sends it. */
export async function inviteProjectGuest(ctx: RequestContext, projectId: string, { email, level, firmId }: { email: string; level: PmGuestLevel; firmId?: string }): Promise<InvitedGuest> {
    assertOpen();
    await assertCanManageGuests(ctx, projectId);
    const terms = await readGuestTerms(ctx);
    const now = new Date();
    return runInPmContext(ctx, async (db) => {
        const project = await hold(db, ctx, projectId);
        if (project.archivedAt !== null) throw new ConflictError('An archived project takes no guests.', { reason: 'PROJECT_ARCHIVED' });
        const settings = await GuestRepository.holdSettings(db, ctx);
        if (!settings?.guestsOn) throw switchedOff();
        if (!settings.levels.includes(level)) throw levelNotGiven();
        if (firmId) await offeredFirmInTx(db, ctx, firmId);

        const guests = await ProjectAccessRepository.guestsOf(db, ctx, projectId);
        const waiting = await GuestRepository.waitingIn(db, ctx, projectId, now);
        const written = await writeProjectGuestInviteInTx(db, ctx, email, now);
        const news = await newsOf(db, ctx, project, email, level);
        const full = () => new ConflictError('This project has as many guests as one may have: 50, waiting invitations among them.', { reason: 'PROJECT_GUESTS_LIMIT', max: GUESTS_PER_PROJECT });

        if (written.standing === 'GUEST') {
            const { userId } = written;
            if (guests.some((g) => g.userId === userId)) throw new ConflictError('This person is a guest of the project already. Change what they may do on the list.', { reason: 'PROJECT_GUEST_HERE_ALREADY' });
            if (guests.length + waiting.length >= GUESTS_PER_PROJECT) throw full();
            await ProjectAccessRepository.putGuestIn(db, ctx, projectId, { userId, level, addedById: ctx.userId });
            if (firmId) await setFirmOfPersonInTx(db, ctx, { userId, firmId, addedById: ctx.userId });
            await settled(db, ctx, projectId, userId);
            await record(db, ctx, project, 'PROJECT_GUEST_ADDED', 'Gave a guest the project', { guestUserId: userId, level });
            return { did: 'ADDED', news, guests: await shown(db, ctx, project) };
        }

        const inviteId = written.invite.id;
        // The row may be one that was used up or withdrawn: nothing it offered then comes back.
        if (!written.added) await GuestRepository.withdraw(db, ctx, inviteId);
        const others = waiting.filter((w) => w.inviteId !== inviteId);
        if (guests.length + others.length >= GUESTS_PER_PROJECT) throw full();
        const max = guestAllowance(terms.seats);
        // This invitation is counted already.
        if (terms.elsewhere + (await countGuestsHere(db, ctx, now)) > max) {
            throw new ConflictError('This workspace has as many guests as it may have, waiting invitations among them.', { reason: 'GUESTS_LIMIT', max });
        }
        await GuestRepository.offer(db, ctx, { inviteId, projectId, level, addedById: ctx.userId, firmId: firmId ?? null });
        await record(db, ctx, project, 'PROJECT_GUEST_INVITED', 'Invited a guest to the project', { inviteId, level, ...(firmId ? { firmId } : {}) });
        return { did: 'INVITED', news, url: written.url, expiresAt: written.invite.expiresAt, guests: await shown(db, ctx, project) };
    });
}

const newsOf = async (db: PrismaTx, ctx: RequestContext, project: Project, to: string, level: PmGuestLevel): Promise<GuestNews> => ({
    to,
    by: (await PmMemberRepository.partiesOf(db, ctx, [ctx.userId])).get(ctx.userId)?.name ?? null,
    projectName: project.name,
    keyPrefix: project.keyPrefix,
    level,
});

const levelNotGiven = () => badRequest('This workspace does not give this project role to guests.', { reason: 'GUEST_LEVEL_NOT_GIVEN' });

/** Take back an invitation to this project. One that opens another project too stays, without this one. */
export async function withdrawGuestInvitation(ctx: RequestContext, projectId: string, inviteId: string): Promise<ProjectGuestsData> {
    await assertCanManageGuests(ctx, projectId);
    const now = new Date();
    return runInPmContext(ctx, async (db) => {
        const project = await hold(db, ctx, projectId);
        if (!(await GuestRepository.waitingIn(db, ctx, projectId, now)).some((w) => w.inviteId === inviteId)) throw notFound('This invitation is not waiting any more.');
        await GuestRepository.withdraw(db, ctx, inviteId, projectId);
        const left = await GuestRepository.offeredBy(db, ctx, inviteId);
        if (left.length === 0) await withdrawProjectGuestInviteInTx(db, ctx, inviteId, now);
        await record(db, ctx, project, 'PROJECT_GUEST_INVITE_WITHDRAWN', 'Withdrew the invitation of a guest to the project', { inviteId });
        return shown(db, ctx, project);
    });
}

// ─── The level ──────────────────────────────────────────────────────────────

/** Give a guest another level in this project, from their next request on. `news` is null when nothing changed. */
export async function changeGuestLevel(ctx: RequestContext, projectId: string, userId: string, level: PmGuestLevel): Promise<{ news: GuestNews | null; guests: ProjectGuestsData }> {
    assertOpen();
    await assertCanManageGuests(ctx, projectId);
    return runInPmContext(ctx, async (db) => {
        const project = await hold(db, ctx, projectId);
        const place = await placeOf(db, ctx, projectId, userId);
        if (place.level === level) return { news: null, guests: await shown(db, ctx, project) };
        const settings = await GuestRepository.holdSettings(db, ctx);
        if (!settings?.guestsOn) throw switchedOff();
        if (!settings.levels.includes(level)) throw levelNotGiven();
        await ProjectAccessRepository.changeGuestLevel(db, ctx, projectId, place, level);
        await settled(db, ctx, projectId, userId);
        await record(db, ctx, project, 'PROJECT_GUEST_LEVEL_CHANGED', 'Changed what a guest may do in the project', { guestUserId: userId, from: place.level, to: level });
        const to = (await PmMemberRepository.contactsOf(db, ctx, [userId])).get(userId)?.email;
        return { news: to ? await newsOf(db, ctx, project, to, level) : null, guests: await shown(db, ctx, project) };
    });
}

async function placeOf(db: PrismaTx, ctx: RequestContext, projectId: string, userId: string): Promise<GuestPlace> {
    const place = (await ProjectAccessRepository.guestsOf(db, ctx, projectId)).find((g) => g.userId === userId);
    if (!place) throw notHere();
    return place;
}

// ─── The end ────────────────────────────────────────────────────────────────

/** What a guest holds in the project, and whether it is the last they are in. */
async function guestEnds(db: PrismaTx, ctx: RequestContext, projectId: string, userId: string): Promise<GuestEnds> {
    const held = (await ProjectHoldingsRepository.heldIn(db, ctx, projectId)).filter((h) => h.userId === userId);
    const others = (await ProjectAccessRepository.placesOf(db, ctx, userId)).filter((id) => id !== projectId);
    return { held: addedUp(held), leavesWorkspace: others.length === 0 };
}

/** What ending a guest's access would end, before anybody does it. */
export async function previewGuestEnd(ctx: RequestContext, projectId: string, userId: string): Promise<GuestEnds> {
    await assertCanManageGuests(ctx, projectId);
    return runInPmReadContext(ctx, async (db) => {
        await load(db, ctx, projectId);
        await placeOf(db, ctx, projectId, userId);
        return guestEnds(db, ctx, projectId, userId);
    });
}

/** End a guest's access to the project, at once. It asks no switch: access can be ended wherever there is some. */
export async function endGuestAccess(ctx: RequestContext, projectId: string, userId: string): Promise<{ ends: GuestEnds; guests: ProjectGuestsData }> {
    await assertCanManageGuests(ctx, projectId);
    const now = new Date();
    const ends = await runInPmContext(ctx, async (db) => {
        const project = await hold(db, ctx, projectId);
        await placeOf(db, ctx, projectId, userId);
        const ends = await guestEnds(db, ctx, projectId, userId);
        // Their last project: all of it is Platform's transaction, below.
        if (ends.leavesWorkspace) return null;
        await ProjectAccessRepository.takeGuestOut(db, ctx, projectId, userId);
        await askAccessCleanup(db, ctx, projectId, now);
        await settled(db, ctx, projectId, userId);
        await sayEnded(db, ctx, project, userId, ends);
        return ends;
    });
    return { ends: ends ?? (await endWithMembership(ctx, projectId, userId)), guests: await getProjectGuests(ctx, projectId) };
}

/** The same with the membership, where this project is their last. Asked again inside: a project given meanwhile is one they keep. */
async function endWithMembership(ctx: RequestContext, projectId: string, userId: string): Promise<GuestEnds> {
    const { ends } = await endGuestMembership(ctx, userId, {
        async stillEnds(db) {
            const project = await hold(db, ctx, projectId);
            await placeOf(db, ctx, projectId, userId);
            const ends = await guestEnds(db, ctx, projectId, userId);
            if (!ends.leavesWorkspace) throw new ConflictError('This guest was given another project meanwhile. Try again.', { reason: 'GUEST_CHANGED_MEANWHILE' });
            return { project, ends };
        },
        ended: (db, { project, ends }) => sayEnded(db, ctx, project, userId, ends),
    });
    return ends;
}

const sayEnded = (db: PrismaTx, ctx: RequestContext, project: Project, userId: string, ends: GuestEnds) =>
    record(db, ctx, project, 'PROJECT_GUEST_ENDED', 'Ended the access of a guest to the project', { guestUserId: userId, takenOff: ends.held, leftWorkspace: ends.leavesWorkspace });

// ─── What every act leaves behind ───────────────────────────────────────────

/** Once it commits, the guest's open pages ask again what they may see, and so do the project's text pages, whose editors stay open. */
async function settled(db: PrismaTx, ctx: RequestContext, projectId: string, userId: string): Promise<void> {
    tellSightChanged(db, ctx, [userId]);
    await PageRepository.recordProjectScopeNotices(db, ctx, projectId);
    syncCalendars(db, ctx, { userIds: [userId] });
}

/** One entry of the audit log, last, since its lock is the whole workspace's. The person and the invitation by id only (#5950). */
async function record(db: PrismaTx, ctx: RequestContext, project: Project, action: string, words: string, metadata: Record<string, unknown>): Promise<void> {
    const named = await auditWords(db, ctx, project.id);
    await logEvent(db, ctx, {
        action,
        entityType: 'Project',
        entityId: project.id,
        details: `${words} ${named(project.name)} (${project.keyPrefix})`,
        detailsJson: { category: 'entity_lifecycle', entityName: 'Project', operation: 'updated', changedFields: ['guests'] },
        metadata: { keyPrefix: project.keyPrefix, ...metadata },
    });
}
