/**
 * People make a project private, say who is in it, and open it again (Islestone module
 * 8.4d; Islestone's roadmap 8.4, same licensor).
 *
 * WHO. A person who sees the project and holds `pm_projects.manage_members`, or who put
 * themselves in it (`mayManageWhoSees`). Never an API key, an agent or a job, and no
 * other use case writes who sees a project that stands: the public API, a template, an
 * import and an agent's proposal cannot say it. Somebody who does not see the project
 * is answered as if it did not exist, before anything else is asked.
 *
 * WHAT IT ENDS IS SAID FIRST, by {@link whatChanges}, one bounded read. The dialog asks it
 * before the act and the act asks it again while it holds the project, so what the act
 * answers and audits is what it did. What people hold is then taken off them by the job
 * (`project-outsiders.ts`), which counts it with the same query.
 *
 * TWO AT ONCE. The people named are held first (their memberships, against a removal),
 * then the workspace's turn at making projects private, then the project's row. Then the
 * act reads again how the project stands and whether whoever asks still sees it: the
 * second of two acts is refused, or finds no project, and never undoes the first without
 * having seen it.
 */
import { logEvent } from '@/app-layer/events/audit';
import { mayReadAutomations } from '@/app-layer/policies/pm/automation';
import { mayReadChatConnections } from '@/app-layer/policies/pm/chat';
import { guestsWhoSee, visibleProjects, whoWouldSee, seesEveryPrivateProject, seesProject, type ProjectViewer } from '@/app-layer/policies/pm/project-visibility';
import { mayManageWebhooks } from '@/app-layer/policies/pm/webhook';
import { assertCanReadWorkConfig, mayManageWhoSees } from '@/app-layer/policies/pm/work-config';
import { ChatRepository } from '@/app-layer/repositories/pm/ChatRepository';
import { FirmRepository } from '@/app-layer/repositories/pm/FirmRepository';
import { PageRepository } from '@/app-layer/repositories/pm/PageRepository';
import { PmMemberRepository } from '@/app-layer/repositories/pm/PmMemberRepository';
import { ProjectAccessRepository } from '@/app-layer/repositories/pm/ProjectAccessRepository';
import { ProjectHoldingsRepository } from '@/app-layer/repositories/pm/ProjectHoldingsRepository';
import { ProjectRepository } from '@/app-layer/repositories/pm/ProjectRepository';
import { PublicLinkRepository } from '@/app-layer/repositories/pm/PublicLinkRepository';
import { isPersonContext } from '@/app-layer/request-context-kind';
import type { RequestContext } from '@/app-layer/types';
import { countModuleProposalsOfNoScope } from '@/app-layer/usecases/module-agent-proposals';
import type { PrismaTx } from '@/lib/db-context';
import { ConflictError, badRequest, notFound } from '@/lib/errors/types';
import { parseActionConfig } from '@/lib/pm/automation/action-config';
import { runInPmContext, runInPmReadContext } from '@/lib/pm/db-context';
import { ENDS_SHOWN, PRIVATE_PROJECTS_MAX, PROJECT_PEOPLE_MAX, addedUp, type CountedNames, type Held, type ProjectAccessChange, type ProjectAccessData, type ProjectAccessEnds } from '@/lib/pm/projects/access';

import { auditWords } from './audit-words';
import { syncCalendars } from './calendar-sync-enqueue';
import { refuseForSeat } from './person-refusal';
import { refusePm } from './policy';
import { askAccessCleanup, tellSightChanged } from './project-outsiders';
import { endPublicLinks } from './public-link-end';

type Project = NonNullable<Awaited<ReturnType<typeof ProjectRepository.getVisible>>>;

/** How a project stands towards people: private or not, and who is in it. */
interface Standing {
    isPrivate: boolean;
    people: string[];
}

/** What an act answers: what it ended, and the project as whoever did it sees it now; null once they do not. */
export interface ProjectAccessResult {
    ends: ProjectAccessEnds;
    access: ProjectAccessData | null;
}

// ─── Reading ────────────────────────────────────────────────────────────────

interface Loaded {
    project: Project;
    standing: Standing;
    canManage: boolean;
}

/** The project as the caller sees it, or a 404 that says no more than that. */
async function load(db: PrismaTx, ctx: RequestContext, projectId: string): Promise<Loaded> {
    const project = await ProjectRepository.getVisible(db, ctx, await visibleProjects(ctx, db), projectId);
    if (!project) throw notFound('Project not found');
    const isPrivate = (await ProjectAccessRepository.accessOf(db, ctx.tenantId, [], [projectId])).privateIds.length > 0;
    const rows = isPrivate ? await ProjectAccessRepository.peopleOf(db, ctx, projectId) : [];
    const putThemselvesIn = rows.some((r) => r.userId === ctx.userId && r.addedById === ctx.userId);
    return { project, standing: { isPrivate, people: rows.map((r) => r.userId) }, canManage: mayManageWhoSees(ctx, putThemselvesIn) };
}

async function shown(db: PrismaTx, ctx: RequestContext, { project, standing, canManage }: Loaded): Promise<ProjectAccessData> {
    const isIn = standing.people.includes(ctx.userId);
    if (!standing.isPrivate) return { projectId: project.id, isPrivate: false, people: [], canManage, isIn };
    const inIt = new Set(standing.people);
    // Those who see it, the Owners who are not in it among them; then whoever is in it and cannot open it now, deactivated or without a seat, who would see it once back.
    // Not its guests, who are no members of it: 8.4g lists them, in their own words.
    const seeing = (await PmMemberRepository.roster(db, ctx, project.id)).filter((m) => m.role !== 'GUEST');
    const away = await PmMemberRepository.contactsOf(db, ctx, standing.people.filter((id) => !seeing.some((m) => m.user.id === id)));
    const unseated = await PmMemberRepository.withoutSeat(db, ctx, [...away].flatMap(([userId, { active }]) => (active ? [userId] : [])));
    const firmOf = await FirmRepository.firmNamesOfPeople(db, ctx, [...seeing.map((m) => m.user.id), ...away.keys()]);
    const people = [
        ...seeing.map(({ user, role }) => ({ userId: user.id, name: user.name, email: user.email, image: user.image, isIn: inIt.has(user.id), isOwner: seesEveryPrivateProject(role), isAway: false, firm: firmOf.get(user.id) ?? null })),
        ...[...away].map(([userId, { name, email }]) => ({ userId, name, email, image: null, isIn: true, isOwner: false, isAway: true, ...(unseated.has(userId) && { withoutSeat: true as const }), firm: firmOf.get(userId) ?? null })),
    ];
    const called = (p: { name: string | null; email: string }) => p.name ?? p.email;
    people.sort((a, b) => Number(b.isIn) - Number(a.isIn) || Number(a.isAway) - Number(b.isAway) || called(a).localeCompare(called(b)) || (a.userId < b.userId ? -1 : 1));
    return { projectId: project.id, isPrivate: true, people, canManage, isIn };
}

/** Who can see one project (8.4d): every reader of it may know. */
export async function getProjectAccess(ctx: RequestContext, projectId: string): Promise<ProjectAccessData> {
    await assertCanReadWorkConfig(ctx);
    return runInPmReadContext(ctx, async (db) => shown(db, ctx, await load(db, ctx, projectId)));
}

// ─── What a change ends ─────────────────────────────────────────────────────

const firstNames = (names: readonly string[]): string[] => names.slice(0, ENDS_SHOWN);

/**
 * What changes for people and for the workspace when a project goes from one standing to
 * another, and `lost`, everybody who loses it: also somebody in it who has no seat or is
 * deactivated, for what they hold in it ends as anybody's does (8.1d). One function for the dialog and for the
 * act. Bounded: a row a person and way of being named, the first names of each list,
 * and numbers.
 */
async function whatChanges(db: PrismaTx, ctx: RequestContext, projectId: string, before: Standing, after: Standing, now: Date): Promise<{ ends: ProjectAccessEnds; lost: string[] }> {
    const roster = await PmMemberRepository.roster(db, ctx, null);
    const offered = new Set(roster.map(({ user }) => user.id));
    const away = await PmMemberRepository.viewersAmong(db, ctx, before.people.filter((id) => !offered.has(id)));
    const everybody: ProjectViewer[] = [...roster.map(({ user, role }) => ({ userId: user.id, role })), ...away];
    const seen = whoWouldSee({ id: projectId, ...before }, everybody);
    const will = whoWouldSee({ id: projectId, ...after }, everybody);
    const loses = (userId: string) => seen.has(userId) && !will.has(userId);
    const called = await PmMemberRepository.contactsOf(db, ctx, away.flatMap((v) => (loses(v.userId) ? [v.userId] : [])));
    const losing = [
        ...roster.filter(({ user }) => loses(user.id)).map(({ user }) => ({ userId: user.id, name: user.name, email: user.email, image: user.image })),
        ...[...called].map(([userId, { name, email }]) => ({ userId, name, email, image: null })),
    ];
    const gaining = everybody.filter((v) => will.has(v.userId) && !seen.has(v.userId)).length;

    // Whoever it names and will not see it. As it becomes private, that is also somebody
    // whose role in Islestone ended long ago; later on, whoever loses it by this change.
    const lost = new Set(losing.map((p) => p.userId));
    const goesPrivate = after.isPrivate && !before.isPrivate;
    const held = goesPrivate || lost.size > 0 ? await ProjectHoldingsRepository.heldIn(db, ctx, projectId) : [];
    const named = goesPrivate ? await PmMemberRepository.viewersAmong(db, ctx, held.map((h) => h.userId)) : [];
    const keep = new Set([...whoWouldSee({ id: projectId, ...after }, named), ...(await guestsWhoSee(db, ctx.tenantId, projectId, named))]);
    const theirs = held.filter((h) => (goesPrivate ? !keep.has(h.userId) : lost.has(h.userId)));
    const holders = [...new Set(theirs.map((h) => h.userId))];
    const names = await PmMemberRepository.partiesOf(db, ctx, holders);
    const heldBy = holders
        .map((userId) => ({ userId, name: names.get(userId)?.name ?? null, held: addedUp(theirs.filter((h) => h.userId === userId)) }))
        .sort((a, b) => sum(b.held) - sum(a.held) || (a.name ?? '').localeCompare(b.name ?? ''))
        .slice(0, ENDS_SHOWN);

    const ends: ProjectAccessEnds = {
        losing: { count: losing.length, people: losing.slice(0, ENDS_SHOWN) },
        gaining,
        held: addedUp(theirs),
        heldBy,
        workspace: before.isPrivate === after.isPrivate ? null : await workspaceAround(db, ctx, projectId, after.isPrivate, now),
    };
    return { ends, lost: [...lost] };
}

const sum = (held: Held): number => Object.values(held).reduce((a, b) => a + b, 0);

async function workspaceAround(db: PrismaTx, ctx: RequestContext, projectId: string, closing: boolean, now: Date): Promise<NonNullable<ProjectAccessEnds['workspace']>> {
    // Names only for whoever finds them on their own pages; everybody else reads the number.
    const readable = (may: boolean, names: readonly string[]) => (may ? firstNames(names) : []);
    const rules = await ProjectHoldingsRepository.rulesAround(db, ctx, projectId);
    const webhooks = await ProjectHoldingsRepository.webhooksAround(db, ctx, projectId);
    const writing = (await ProjectHoldingsRepository.rulesThatWrite(db, ctx, projectId)).map((r) => ({ ...r, does: parseActionConfig(r.actionType, configOf(r.actionConfigJson)) }));
    const channelIds = new Set(writing.flatMap((r) => (r.projectId === projectId && r.does?.actionType === 'NOTIFY' ? r.does.config.chatChannelIds : [])));
    const channels = channelIds.size === 0 ? [] : (await ChatRepository.channels(db, ctx)).filter((c) => channelIds.has(c.id));
    const { deliveries, apiKeys, views, dashboards } = await ProjectHoldingsRepository.around(db, ctx, projectId, now);
    // Proposals of before 8.4c name no project. They leave the queue of whoever does not see every project once the workspace has a private one.
    const first = closing && (await ProjectAccessRepository.accessOf(db, ctx.tenantId, [])).privateIds.length === 0;
    return {
        rules: { count: rules.count, names: readable(mayReadAutomations(ctx), rules.names) },
        webhooks: { count: webhooks.count, names: readable(mayManageWebhooks(ctx), webhooks.names) },
        deliveries,
        apiKeys,
        views,
        dashboards,
        ownRules: rules.own,
        ownWebhooks: webhooks.own,
        ownChannels: { count: channels.length, names: readable(mayReadChatConnections(ctx), channels.map((c) => c.channelNameEncrypted)) } satisfies CountedNames,
        makingItems: writing.filter((r) => r.projectId === null && r.does?.actionType === 'CREATE_WORK_ITEM' && r.does.config.projectId === projectId).length,
        publicLinks: closing ? await PublicLinkRepository.count(db, ctx, { projectId }) : 0,
        olderProposals: first ? await countModuleProposalsOfNoScope(db, ctx, 'PM', now) : 0,
    };
}

/** A rule's stored settings; null for text that is no JSON. */
function configOf(text: string): unknown {
    try {
        return JSON.parse(text) as unknown;
    } catch {
        return null;
    }
}

/** The project's standing after a change somebody asks for; refused where it cannot be made. */
function standingAfter(change: ProjectAccessChange, before: Standing, actor: { userId: string; isOwner: boolean }): Standing {
    if (change.to === 'OPEN') {
        if (!before.isPrivate) throw notPrivate();
        return { isPrivate: false, people: [] };
    }
    if (change.to === 'WITHOUT') {
        if (!before.isPrivate) throw notPrivate();
        if (!before.people.includes(change.userId)) throw notFound('This person is not in the project.');
        return { isPrivate: true, people: before.people.filter((id) => id !== change.userId) };
    }
    if (before.isPrivate) throw new ConflictError('The project is private already.', { reason: 'PROJECT_PRIVATE_ALREADY' });
    return { isPrivate: true, people: firstPeople(change.userIds, actor) };
}

/** Who is in a project as it becomes private: those named, and whoever does it. An Owner sees it all the same, so is in only when named. */
function firstPeople(userIds: readonly string[], actor: { userId: string; isOwner: boolean }): string[] {
    const people = [...new Set([...(actor.isOwner ? [] : [actor.userId]), ...userIds])];
    if (people.length > PROJECT_PEOPLE_MAX) throw tooMany();
    return people;
}

const notPrivate = () => new ConflictError('Everybody sees the project: it is not private.', { reason: 'PROJECT_NOT_PRIVATE' });
const tooMany = () => badRequest('A private project holds at most 500 people.', { reason: 'PROJECT_PEOPLE_LIMIT', max: PROJECT_PEOPLE_MAX });

async function actorOf(db: PrismaTx, ctx: RequestContext): Promise<{ userId: string; isOwner: boolean }> {
    const [me] = await PmMemberRepository.viewersAmong(db, ctx, [ctx.userId]);
    return { userId: ctx.userId, isOwner: seesEveryPrivateProject(me?.role ?? null) };
}

/** What a change would end, before anybody makes it. It asks what the act asks. */
export async function previewProjectAccess(ctx: RequestContext, projectId: string, change: ProjectAccessChange): Promise<ProjectAccessEnds> {
    await assertCanReadWorkConfig(ctx);
    const { ends, denied } = await runInPmReadContext(ctx, async (db) => {
        const loaded = await load(db, ctx, projectId);
        if (!mayMake(ctx, loaded, change)) return { ends: null, denied: true };
        const after = standingAfter(change, loaded.standing, await actorOf(db, ctx));
        return { ends: (await whatChanges(db, ctx, projectId, loaded.standing, after, new Date())).ends, denied: false };
    });
    if (denied || !ends) return refuse(ctx, projectId);
    return ends;
}

/** Whoever may say who sees the project; and anybody in it may leave. */
const mayMake = (ctx: RequestContext, { canManage }: Loaded, change: ProjectAccessChange): boolean => canManage || (change.to === 'WITHOUT' && change.userId === ctx.userId && isPersonContext(ctx));

const refuse = (ctx: RequestContext, projectId: string): Promise<never> => refusePm(ctx, 'Project', projectId, 'PROJECT_PEOPLE_DENIED', 'You may not change who can see this project.');

// ─── A project that is private from its first moment ────────────────────────

/**
 * Hold the people of a project that is about to be made private (`createProject`, an
 * import made afresh), and the workspace's turn at making one. Whoever makes it is in it,
 * unless they are an Owner who did not name themselves. The caller makes the row with
 * `isPrivate`, so it is never seen open, then puts them in with
 * `ProjectAccessRepository.putIn`.
 */
export async function holdPeopleOfNewProjectInTx(db: PrismaTx, ctx: RequestContext, userIds: readonly string[]): Promise<string[]> {
    const people = firstPeople(userIds, await actorOf(db, ctx));
    await assertMayBeIn(db, ctx, people);
    if ((await ProjectAccessRepository.countPrivateHeld(db, ctx)) >= PRIVATE_PROJECTS_MAX) throw tooManyPrivate();
    return people;
}

/**
 * Who is in the project an import makes afresh, where the earlier one of the source was
 * private: that one's people who may still be in one, and whoever imports.
 */
export async function peopleOfImportedProject(db: PrismaTx, ctx: RequestContext, earlierId: string): Promise<string[]> {
    const people = (await ProjectAccessRepository.peopleOf(db, ctx, earlierId)).map((p) => p.userId);
    const here = await PmMemberRepository.activeUserIds(db, ctx, null, people);
    const still = people.filter((id) => here.has(id) && id !== ctx.userId).slice(0, PROJECT_PEOPLE_MAX - 1);
    return [...((await actorOf(db, ctx)).isOwner && !people.includes(ctx.userId) ? [] : [ctx.userId]), ...still];
}

/** Hold these people's memberships; each must be an active member whose role sees projects. */
async function assertMayBeIn(db: PrismaTx, ctx: RequestContext, userIds: readonly string[]): Promise<void> {
    const active = await PmMemberRepository.lockActiveUserIds(db, ctx, null, userIds);
    const refused = userIds.filter((id) => !active.has(id));
    if (refused.length > 0) {
        await refuseForSeat(db, ctx, refused, { reason: 'PROJECT_PEOPLE_NOT_MEMBERS' });
        throw badRequest('Only active members with a role in Islestone can be in a private project, and no guests.', { reason: 'PROJECT_PEOPLE_NOT_MEMBERS' });
    }
}

// ─── The acts ───────────────────────────────────────────────────────────────

/** What one act writes once everything is held and asked, and whom it names; null when it changed nothing. */
type Write = (db: PrismaTx, held: Loaded, after: Standing) => Promise<{ action: string; words: string; userIds: readonly string[] } | null>;

/**
 * One act on who sees a project: hold, ask again, say what ends, write, tell. `people`
 * are those the act names; each must be an active member whose role sees projects.
 */
async function act(ctx: RequestContext, projectId: string, change: { people: readonly string[]; closes: boolean; after: (held: Loaded, actor: { userId: string; isOwner: boolean }) => Standing; may: (held: Loaded) => boolean }, write: Write): Promise<ProjectAccessResult> {
    await assertCanReadWorkConfig(ctx);
    const now = new Date();
    const result = await runInPmContext(ctx, async (db): Promise<ProjectAccessResult | null> => {
        // Before anything is said of the people: a project nobody sees is asked nothing about them.
        if (!change.may(await load(db, ctx, projectId))) return null;
        // Whoever closes a project may come in with it, so their membership is held as well.
        await assertMayBeIn(db, ctx, change.closes ? [...new Set([...change.people, ctx.userId])] : change.people);
        if (change.closes && (await ProjectAccessRepository.countPrivateHeld(db, ctx)) >= PRIVATE_PROJECTS_MAX) throw tooManyPrivate();
        if (!(await ProjectAccessRepository.hold(db, ctx, projectId))) throw notFound('Project not found');
        // As it stands now that nobody else can change it: whoever lost it meanwhile finds no project.
        const held = await load(db, ctx, projectId);
        if (!change.may(held)) return null;
        const after = change.after(held, await actorOf(db, ctx));
        const { ends, lost } = await whatChanges(db, ctx, projectId, held.standing, after, now);
        const written = await write(db, held, after);
        const goesPrivate = after.isPrivate && !held.standing.isPrivate;
        if (goesPrivate || lost.length > 0) await askAccessCleanup(db, ctx, projectId, now);
        // A private project has no public link, and gets none back when it is opened again (8.4e).
        if (goesPrivate) await endPublicLinks(db, ctx, { projectId });
        if (written) {
            tellSightChanged(db, ctx, [...lost, ...after.people.filter((id) => !held.standing.people.includes(id))]);
            await PageRepository.recordProjectScopeNotices(db, ctx, projectId);
            syncCalendars(db, ctx, 'workspace');
            // The audit log last: its lock is the whole workspace's.
            const say = await auditWords(db, ctx, projectId);
            await logEvent(db, ctx, {
                action: written.action,
                entityType: 'Project',
                entityId: projectId,
                details: `${written.words} ${say(held.project.name)} (${held.project.keyPrefix})`,
                detailsJson: { category: 'entity_lifecycle', entityName: 'Project', operation: 'updated', changedFields: held.standing.isPrivate === after.isPrivate ? ['people'] : ['isPrivate', 'people'] },
                // The people, by id only (#5950).
                metadata: { keyPrefix: held.project.keyPrefix, userIds: written.userIds, losing: ends.losing.count, gaining: ends.gaining, takenOff: ends.held },
            });
        }
        const sees = seesProject(await visibleProjects(ctx, db), projectId);
        return { ends, access: sees ? await shown(db, ctx, await load(db, ctx, projectId)) : null };
    });
    return result ?? refuse(ctx, projectId);
}

const tooManyPrivate = () => new ConflictError('This workspace has as many private projects as one may hold: 2,000, archived and deleted ones too.', { reason: 'PRIVATE_PROJECTS_LIMIT', max: PRIVATE_PROJECTS_MAX });

/** Make a project private to these people, and to whoever does it. */
export async function makeProjectPrivate(ctx: RequestContext, projectId: string, input: { userIds: readonly string[] }): Promise<ProjectAccessResult> {
    const people = [...new Set(input.userIds)];
    if (people.length > PROJECT_PEOPLE_MAX) throw tooMany();
    return act(
        ctx,
        projectId,
        { people, closes: true, may: (held) => held.canManage, after: (held, actor) => standingAfter({ to: 'PRIVATE', userIds: people }, held.standing, actor) },
        async (db, _held, after) => {
            await ProjectAccessRepository.setPrivate(db, ctx, projectId, true);
            // Nobody is in an open project; were anybody, they would come in unseen by whoever does this.
            await ProjectAccessRepository.takeOut(db, ctx, projectId);
            await ProjectAccessRepository.putIn(db, ctx, projectId, after.people);
            return { action: 'PROJECT_MADE_PRIVATE', words: 'Made private the project', userIds: after.people };
        },
    );
}

/** Open a private project to everybody with a role in Islestone but guests. Its people are taken out: made private again later, it starts anew. */
export async function openPrivateProject(ctx: RequestContext, projectId: string): Promise<ProjectAccessResult> {
    return act(
        ctx,
        projectId,
        { people: [], closes: false, may: (held) => held.canManage, after: (held, actor) => standingAfter({ to: 'OPEN' }, held.standing, actor) },
        async (db, held) => {
            await ProjectAccessRepository.setPrivate(db, ctx, projectId, false);
            await ProjectAccessRepository.takeOut(db, ctx, projectId);
            return { action: 'PROJECT_OPENED', words: 'Opened to everybody the project', userIds: held.standing.people };
        },
    );
}

/** Put people in a private project. Those who are in it already stay as they were. */
export async function addProjectPeople(ctx: RequestContext, projectId: string, input: { userIds: readonly string[] }): Promise<ProjectAccessResult> {
    const people = [...new Set(input.userIds)];
    return act(
        ctx,
        projectId,
        {
            people,
            closes: false,
            may: (held) => held.canManage,
            after: ({ standing }) => {
                if (!standing.isPrivate) throw notPrivate();
                const together = [...new Set([...standing.people, ...people])];
                if (together.length > PROJECT_PEOPLE_MAX) throw tooMany();
                return { isPrivate: true, people: together };
            },
        },
        async (db, held) => {
            const added = people.filter((id) => !held.standing.people.includes(id));
            if (added.length === 0) return null;
            await ProjectAccessRepository.putIn(db, ctx, projectId, added);
            return { action: 'PROJECT_PEOPLE_ADDED', words: 'Put people in the private project', userIds: added };
        },
    );
}

/** Take one person out of a private project, or leave it oneself. An Owner who is taken out sees it all the same. */
export async function takeOutOfProject(ctx: RequestContext, projectId: string, userId: string): Promise<ProjectAccessResult> {
    const change: ProjectAccessChange = { to: 'WITHOUT', userId };
    return act(
        ctx,
        projectId,
        { people: [], closes: false, may: (held) => mayMake(ctx, held, change), after: (held, actor) => standingAfter(change, held.standing, actor) },
        async (db) => {
            await ProjectAccessRepository.takeOut(db, ctx, projectId, [userId]);
            return { action: 'PROJECT_PERSON_TAKEN_OUT', words: 'Took a person out of the private project', userIds: [userId] };
        },
    );
}
