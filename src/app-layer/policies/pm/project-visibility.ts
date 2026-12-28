/**
 * Project visibility in the PM module: which projects' records a person may
 * read and write (Islestone module A2 and 8.4a; Islestone's
 * `policies/project-visibility.ts`, same licensor).
 *
 * The question is always asked about a PERSON, never about a role alone (8.4a):
 * who asks, and what their role in the module is (`moduleRoleOf`, owner decision
 * 802), never an inflect role. The module's OWNER, ADMIN, MEMBER and VIEWER see
 * every live project but the private ones they are not in (8.4b;
 * `ProjectAccessRepository.accessOf` says which those are and who is in them). A
 * GUEST sees the projects that name them as one, private or not, and nothing
 * else (8.4f; below); no module role (and anything unrecognised) fails closed to an
 * empty grant.
 *
 * Five ways to ask, one rule (`sightFrom`):
 *
 *   - {@link visibleProjects}: what the caller of a request sees. Every read and
 *     write asks it;
 *   - {@link sightOf}: what each of several people sees, for a job that writes to
 *     many (the daily digest, the bells);
 *   - {@link peopleWhoSee}: of several people, those who see one project, for every
 *     list of people who may be named, asked or told (`PmMemberRepository`);
 *   - {@link openProjects}: what everybody sees, for what speaks to nobody in
 *     particular: a rule or a webhook of the whole workspace, a Slack channel;
 *   - {@link whoWouldSee}: who would see a project once it is changed, for the act that
 *     changes it (8.4d).
 *
 * An API key sees what its creator sees, narrowed to the projects the key is
 * limited to (A37; Islestone's owner decisions 645 and 648). The limit was read
 * when the key was verified (`ctx.apiKeyModuleLimits`); a key's context without
 * one sees no project, so a path that builds a key's context some other way
 * fails closed. A key that names no project sees the open ones alone: a private
 * one has to be named.
 *
 * A context that acts for nobody (the workspace's system user: a job, a rule's
 * execution, mail and Slack coming in) sees every project, whatever is private.
 * Whom it then writes to is asked person by person, as above.
 *
 * A GUEST (8.4f) is in a project at a level (`ProjectMember.guestLevel`), and a
 * request of theirs says what level it asks (`ctx.projectGuest`, from the list of what
 * a guest may open, `contract/guest-routes.ts`): it sees the projects that give at
 * least that, so what they may do in one project they cannot do in another. A context
 * that no listed request made sees none. What others ask about a guest, whether they
 * may be named or told, any level answers. And whoever is held to their projects is
 * held to them altogether (`projectsOnly`): what belongs to no project is the
 * workspace's own, and not theirs.
 *
 * An agent's run (`ctx.agentRun`, 8.4c) sees what whoever it works for sees, less
 * every private project but the one it was started about. What a run reads it may
 * repeat, in what it proposes and in what it answers, and those are shown to the
 * people of that one project. So an agent that somebody of a private project starts
 * from anywhere else finds nothing of it, an Owner's and the workspace's own too.
 *
 * Visibility is a PREDICATE, not a check: `projectVisibilityWhere` is the
 * Prisma fragment every `WorkItem` read and write carries, so no surface can
 * leak what another refuses. A deleted project hides its items everywhere; an
 * archived one keeps them readable but out of the default list and refuses
 * writes.
 */
import { Prisma } from '@prisma/client';

import { ProjectAccessRepository, type ProjectAccess } from '@/app-layer/repositories/pm/ProjectAccessRepository';
import type { RequestContext } from '@/app-layer/types';
import { PM_GUEST_LEVELS, pmGuestLevelsFrom } from '@/lib/modules/pm/contract/guest-routes';
import type { PrismaTx } from '@/lib/db-context';
import { moduleRoleOf } from '@/lib/permissions';
import { isTenantSystemUserId } from '@/lib/tenant-system-user';

export type ProjectVisibility =
    | { kind: 'ALL' }
    /** `projectsOnly`: a guest of these projects, to whom what belongs to no project is closed as well (8.4f). */
    | { kind: 'GRANTED'; projectIds: readonly string[]; projectsOnly?: true };

/** Somebody whose sight is asked: who they are, and their role in the module. */
export interface ProjectViewer {
    readonly userId: string;
    readonly role: string | null;
}

/**
 * What a list of people is for: a project; several, whose people must see every
 * one (a change to work items of many projects); or null, for what belongs to no
 * project.
 */
export type OfProjects = string | readonly string[] | null;

/** The module roles that see every live project that is not private. */
const ALL_PROJECT_ROLES: ReadonlySet<string> = new Set(['OWNER', 'ADMIN', 'MEMBER', 'VIEWER']);

/**
 * The module roles that see a private project they are not in. The plan's
 * question 1 (number 36 of the owner's list), built on its recommended answer:
 * the Owners, so that somebody can help when its people leave. The other
 * answers are `['OWNER', 'ADMIN']` and an empty set.
 */
const PRIVATE_PROJECT_ROLES: ReadonlySet<string> = new Set(['OWNER']);

const EVERY_PROJECT: ProjectVisibility = { kind: 'ALL' };
const NO_PROJECT: ProjectVisibility = { kind: 'GRANTED', projectIds: [] };

/** The module role of a guest, who sees the projects that name them and nothing of the workspace's own. */
const GUEST_ROLE = 'GUEST';
const guestOf = (projectIds: Iterable<string>): ProjectVisibility => ({ kind: 'GRANTED', projectIds: [...projectIds], projectsOnly: true });

/** Which projects name whom as a guest; read only when a guest is among those asked about. */
type GuestProjects = ReadonlyMap<string, ReadonlySet<string>>;
const NO_GUESTS: GuestProjects = new Map();

const seesProjects = (role: string | null): boolean => role !== null && ALL_PROJECT_ROLES.has(role);

/** THE RULE: what one person sees of a workspace with these private projects and these guests. */
function sightFrom(viewer: ProjectViewer, access: ProjectAccess, guests: GuestProjects): ProjectVisibility {
    if (viewer.role === GUEST_ROLE) return guestOf(guests.get(viewer.userId) ?? []);
    if (!seesProjects(viewer.role)) return NO_PROJECT;
    if (PRIVATE_PROJECT_ROLES.has(viewer.role!)) return EVERY_PROJECT;
    return without(access.privateIds.filter((id) => !access.peopleIn.get(id)?.has(viewer.userId)), access);
}

/** Every project but `closed`. With nothing closed that is `ALL`, so a workspace with no private project reads as it always did. */
function without(closed: readonly string[], access: ProjectAccess): ProjectVisibility {
    if (closed.length === 0) return EVERY_PROJECT;
    const hidden = new Set(closed);
    return { kind: 'GRANTED', projectIds: access.allIds.filter((id) => !hidden.has(id)) };
}

/** Whether a context acts for nobody. The workspace's system user is known by its id, which no person can hold (`tenant-system-user.ts`). */
const actsForNobody = (ctx: Pick<RequestContext, 'userId' | 'actorType'>): boolean => ctx.actorType === 'JOB' && isTenantSystemUserId(ctx.userId);

/** What the caller sees. */
export async function visibleProjects(ctx: RequestContext, db: PrismaTx): Promise<ProjectVisibility> {
    const theirs = await callersProjects(ctx, db);
    return ctx.agentRun ? withinRun(theirs, ctx.tenantId, ctx.agentRun, db) : theirs;
}

/** Of what the person a run works for sees, what the run sees: every open project, and of the private ones the one it is about. */
async function withinRun(theirs: ProjectVisibility, tenantId: string, run: NonNullable<RequestContext['agentRun']>, db: PrismaTx): Promise<ProjectVisibility> {
    const access = await ProjectAccessRepository.accessOf(db, tenantId, []);
    const about = run.sourceModule === 'PM' ? run.moduleScopeId : null;
    const left = without(access.privateIds.filter((id) => id !== about), access);
    if (theirs.kind === 'ALL') return left;
    return left.kind === 'ALL' ? theirs : { ...theirs, projectIds: theirs.projectIds.filter((id) => seesProject(left, id)) };
}

/** The same, but for what a run of an agent leaves out of it. */
async function callersProjects(ctx: RequestContext, db: PrismaTx): Promise<ProjectVisibility> {
    const viewer: ProjectViewer = { userId: ctx.userId, role: moduleRoleOf(ctx, 'PM') };
    if (viewer.role === GUEST_ROLE) return guestsOwnProjects(ctx, db);
    if (!seesProjects(viewer.role)) return NO_PROJECT;
    if (actsForNobody(ctx)) return EVERY_PROJECT;
    const byKey = Boolean(ctx.apiKeyId || ctx.apiKeyModuleLimits);
    if (!byKey && PRIVATE_PROJECT_ROLES.has(viewer.role!)) return EVERY_PROJECT;
    const access = await ProjectAccessRepository.accessOf(db, ctx.tenantId, [ctx.userId]);
    const own = sightFrom(viewer, access, NO_GUESTS);
    if (!byKey) return own;
    const limit = ctx.apiKeyModuleLimits?.PM;
    if (!limit) return NO_PROJECT;
    if (limit.projectIds === null) return without(access.privateIds, access);
    return { kind: 'GRANTED', projectIds: limit.projectIds.filter((id) => seesProject(own, id)) };
}

/** What a request of a guest sees: the projects that give them the level it asks. A key, a run or a job that carries a guest asks none, and sees none. */
async function guestsOwnProjects(ctx: RequestContext, db: PrismaTx): Promise<ProjectVisibility> {
    if (!ctx.projectGuest || !ctx.userId || ctx.apiKeyId || ctx.apiKeyModuleLimits || ctx.agentRun) return guestOf([]);
    const theirs = await ProjectAccessRepository.guestsIn(db, ctx.tenantId, [ctx.userId], pmGuestLevelsFrom(ctx.projectGuest.needs));
    return guestOf(theirs.get(ctx.userId) ?? []);
}

/** What each of these people sees, by their id; with `among`, of those projects alone. */
export async function sightOf(db: PrismaTx, tenantId: string, viewers: readonly ProjectViewer[], among?: readonly string[]): Promise<ReadonlyMap<string, ProjectVisibility>> {
    if (viewers.length === 0) return new Map();
    const access = await ProjectAccessRepository.accessOf(db, tenantId, viewers.map((v) => v.userId), among);
    const guests = viewers.filter((v) => v.role === GUEST_ROLE).map((v) => v.userId);
    const guestIn = guests.length === 0 ? NO_GUESTS : await ProjectAccessRepository.guestsIn(db, tenantId, guests, PM_GUEST_LEVELS, among);
    return new Map(viewers.map((v) => [v.userId, sightFrom(v, access, guestIn)]));
}

/** Of these people, those who see the project or projects; for what belongs to none, those who see the module's projects at all, never a guest. */
export async function peopleWhoSee(db: PrismaTx, tenantId: string, of: OfProjects, viewers: readonly ProjectViewer[]): Promise<Set<string>> {
    const projectIds = of === null ? [] : typeof of === 'string' ? [of] : of;
    if (projectIds.length === 0) return new Set(viewers.filter((v) => seesProjects(v.role)).map((v) => v.userId));
    const sight = await sightOf(db, tenantId, viewers, projectIds);
    return new Set(viewers.filter((v) => projectIds.every((id) => seesProject(sight.get(v.userId), id))).map((v) => v.userId));
}

/**
 * Of these people, those who would see one project if it stood like this (8.4d): the
 * same rule, asked before an act on who sees it, so what a dialog says is what the act
 * then does. No such act takes a guest out or puts one in, so a guest is never among
 * them; {@link guestsWhoSee} says who stays.
 */
export function whoWouldSee(project: { id: string; isPrivate: boolean; people: readonly string[] }, viewers: readonly ProjectViewer[]): Set<string> {
    const access: ProjectAccess = {
        privateIds: project.isPrivate ? [project.id] : [],
        peopleIn: new Map([[project.id, new Set(project.people)]]),
        allIds: [project.id],
    };
    return new Set(viewers.filter((v) => seesProject(sightFrom(v, access, NO_GUESTS), project.id)).map((v) => v.userId));
}

/** Of these people, the guests of one project, at any level. Nothing is read when none of them is a guest. */
export const guestsWhoSee = (db: PrismaTx, tenantId: string, projectId: string, viewers: readonly ProjectViewer[]): Promise<Set<string>> =>
    peopleWhoSee(db, tenantId, projectId, viewers.filter((v) => v.role === GUEST_ROLE));

/** Whether somebody sees every private project, whoever put them in or did not. */
export const seesEveryPrivateProject = (role: string | null): boolean => role !== null && PRIVATE_PROJECT_ROLES.has(role);

/** The projects everybody in the module sees: all but the private ones; with `among`, of those projects alone. */
export async function openProjects(db: PrismaTx, tenantId: string, among?: readonly string[]): Promise<ProjectVisibility> {
    const access = await ProjectAccessRepository.accessOf(db, tenantId, [], among);
    return without(access.privateIds, access);
}

/** The private projects a caller with this visibility does not see, and to a guest every other project: what a stored setting must not name to them (`domain/pm/unseen-projects.ts`). */
export async function unseenProjects(ctx: RequestContext, db: PrismaTx, v: ProjectVisibility): Promise<ReadonlySet<string>> {
    if (v.kind === 'ALL') return new Set();
    if (v.projectsOnly) return new Set(await ProjectAccessRepository.idsBut(db, ctx.tenantId, v.projectIds));
    const { privateIds } = await ProjectAccessRepository.accessOf(db, ctx.tenantId, []);
    return new Set(privateIds.filter((id) => !seesProject(v, id)));
}

/** Whether everybody in the module sees a project; what belongs to none, everybody sees. */
export async function isOpenProject(db: PrismaTx, tenantId: string, projectId: string | null): Promise<boolean> {
    return projectId === null || seesProject(await openProjects(db, tenantId, [projectId]), projectId);
}

/** Whether what belongs to no project may be read: the workspace's pages, lists and rules. Never by a guest. */
export const seesTheWorkspacesOwn = (v: ProjectVisibility): boolean => v.kind === 'ALL' || !v.projectsOnly;

/** Whether a visibility covers a project; no visibility covers none. */
export function seesProject(v: ProjectVisibility | undefined, projectId: string): boolean {
    return v !== undefined && (v.kind === 'ALL' || v.projectIds.includes(projectId));
}

export interface VisibilityOptions {
    /** Include archived projects' items (reads only; writes never pass it). */
    includeArchived?: boolean;
}

/** The `Project` fragment a visible project satisfies. */
export function projectRowVisibilityWhere(v: ProjectVisibility, opts: VisibilityOptions = {}): Prisma.ProjectWhereInput {
    const base: Prisma.ProjectWhereInput = { deletedAt: null, ...(opts.includeArchived ? {} : { archivedAt: null }) };
    if (v.kind === 'ALL') return base;
    return { ...base, id: { in: [...v.projectIds] } };
}

/**
 * The `Project` fragment of a deleted project the caller would see once it is
 * restored (f5): deleted since `since`, and not purged (a tombstone is read by time
 * alone). A private one is hidden from the same people as before it was deleted:
 * `visibleProjects` answers for deleted projects too.
 */
export function deletedProjectVisibilityWhere(v: ProjectVisibility, since: Date): Prisma.ProjectWhereInput {
    return { deletedAt: { gte: since }, purgedAt: null, ...(v.kind === 'ALL' ? {} : { id: { in: [...v.projectIds] } }) };
}

/**
 * The fragment of a row that belongs to a project or to the whole workspace (a
 * rule, a webhook, an import): it is the workspace's, or its project is visible.
 * Nothing is asked while every project is, so those reads stay as they were.
 */
export function ofVisibleProjectWhere(v: ProjectVisibility): { OR?: Array<{ projectId: null } | { projectId: { in: string[] } }> } {
    return v.kind === 'ALL' ? {} : { OR: [...ofTheWorkspace(v), { projectId: { in: [...v.projectIds] } }] };
}

/** The part of such a fragment that lets the workspace's own rows through, for a read that asks its project in its own way: none for a guest. */
export const ofTheWorkspace = (v: ProjectVisibility): Array<{ projectId: null }> => (seesTheWorkspacesOwn(v) ? [{ projectId: null }] : []);

/** The same question of one such row that has been read. */
export const seesProjectOrNone = (v: ProjectVisibility, projectId: string | null): boolean => projectId === null ? seesTheWorkspacesOwn(v) : seesProject(v, projectId);

/** The `WorkItem` fragment: the item's project is visible. */
export function projectVisibilityWhere(v: ProjectVisibility, opts: VisibilityOptions = {}): Prisma.WorkItemWhereInput {
    const where: Prisma.WorkItemWhereInput = { project: projectRowVisibilityWhere({ kind: 'ALL' }, opts) };
    if (v.kind === 'GRANTED') where.projectId = { in: [...v.projectIds] };
    return where;
}

/**
 * The visibility input of the search functions (A11; Islestone's owner
 * decision 245; migration `20270116100100_pm_search_vectors`): whether every
 * live project is visible, or the granted ids. Each function applies it
 * itself, beside the project's own `deletedAt IS NULL AND archivedAt IS NULL`
 * (search never offers an archived project's items), so the repositories bind
 * these two values and nothing else. An empty grant matches nothing.
 */
export function projectVisibilityArgs(v: ProjectVisibility): Prisma.Sql {
    if (v.kind === 'ALL') return Prisma.sql`${true}::boolean, ${[] as string[]}::text[]`;
    return Prisma.sql`${false}::boolean, ${[...v.projectIds]}::text[]`;
}

/** A job acts for nobody, so it sees every live, unarchived project. */
export const JOB_PROJECT_VISIBILITY_WHERE: Prisma.WorkItemWhereInput = {
    project: { deletedAt: null, archivedAt: null },
};
