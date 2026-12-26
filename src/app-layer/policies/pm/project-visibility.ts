/**
 * Project visibility in the PM module: which projects' records a person may
 * read and write (Islestone module A2 and 8.4a; Islestone's
 * `policies/project-visibility.ts`, same licensor).
 *
 * The question is always asked about a PERSON, never about a role alone (8.4a):
 * who asks, and what their role in the module is (`moduleRoleOf`, owner decision
 * 802), never an inflect role. The module's OWNER, ADMIN, MEMBER and VIEWER see
 * every live project but the private ones they are not in; there are no private
 * ones until 8.4b, which says in `ProjectAccessRepository.accessOf` which they
 * are and who is in them, and changes nothing else. A GUEST sees none until 8.4f
 * gives guests their projects; no module role (and anything unrecognised) fails
 * closed to the same empty grant.
 *
 * Three ways to ask, one rule (`sightFrom`):
 *
 *   - {@link visibleProjects}: what the caller of a request sees. Every read and
 *     write asks it;
 *   - {@link sightOf}: what each of several people sees, for a job that writes to
 *     many (the daily digest, the bells);
 *   - {@link peopleWhoSee}: of several people, those who see one project, for every
 *     list of people who may be named, asked or told (`PmMemberRepository`).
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
 * Visibility is a PREDICATE, not a check: `projectVisibilityWhere` is the
 * Prisma fragment every `WorkItem` read and write carries, so no surface can
 * leak what another refuses. A deleted project hides its items everywhere; an
 * archived one keeps them readable but out of the default list and refuses
 * writes.
 */
import { Prisma } from '@prisma/client';

import { ProjectAccessRepository, type ProjectAccess } from '@/app-layer/repositories/pm/ProjectAccessRepository';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { moduleRoleOf } from '@/lib/permissions';
import { isTenantSystemUserId } from '@/lib/tenant-system-user';

export type ProjectVisibility = { kind: 'ALL' } | { kind: 'GRANTED'; projectIds: readonly string[] };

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

const seesProjects = (role: string | null): boolean => role !== null && ALL_PROJECT_ROLES.has(role);

/** THE RULE: what one person sees of a workspace with these private projects. */
function sightFrom(viewer: ProjectViewer, access: ProjectAccess): ProjectVisibility {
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
    const viewer: ProjectViewer = { userId: ctx.userId, role: moduleRoleOf(ctx, 'PM') };
    if (!seesProjects(viewer.role)) return NO_PROJECT;
    if (actsForNobody(ctx)) return EVERY_PROJECT;
    const access = await ProjectAccessRepository.accessOf(db, ctx.tenantId, [ctx.userId]);
    const own = sightFrom(viewer, access);
    if (!ctx.apiKeyId && !ctx.apiKeyModuleLimits) return own;
    const limit = ctx.apiKeyModuleLimits?.PM;
    if (!limit) return NO_PROJECT;
    if (limit.projectIds === null) return without(access.privateIds, access);
    return { kind: 'GRANTED', projectIds: limit.projectIds.filter((id) => seesProject(own, id)) };
}

/** What each of these people sees, by their id. */
export async function sightOf(db: PrismaTx, tenantId: string, viewers: readonly ProjectViewer[]): Promise<ReadonlyMap<string, ProjectVisibility>> {
    if (viewers.length === 0) return new Map();
    const access = await ProjectAccessRepository.accessOf(db, tenantId, viewers.map((v) => v.userId));
    return new Map(viewers.map((v) => [v.userId, sightFrom(v, access)]));
}

/** Of these people, those who see the project or projects; for what belongs to none, those who see the module's projects at all. */
export async function peopleWhoSee(db: PrismaTx, tenantId: string, of: OfProjects, viewers: readonly ProjectViewer[]): Promise<Set<string>> {
    const projectIds = of === null ? [] : typeof of === 'string' ? [of] : of;
    if (projectIds.length === 0) return new Set(viewers.filter((v) => seesProjects(v.role)).map((v) => v.userId));
    const sight = await sightOf(db, tenantId, viewers);
    return new Set(viewers.filter((v) => projectIds.every((id) => seesProject(sight.get(v.userId), id))).map((v) => v.userId));
}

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
