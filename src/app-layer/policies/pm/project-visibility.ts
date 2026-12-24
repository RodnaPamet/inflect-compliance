/**
 * Project visibility in the PM module: which projects' work items a caller
 * may read and write (Islestone module A2; Islestone's
 * `policies/project-visibility.ts`, same licensor).
 *
 * The module's OWNER, ADMIN, MEMBER and VIEWER see every live project in the
 * workspace. A GUEST sees only projects granted to them, and there is no grant
 * table until Islestone's 8.4 is ported, so a guest sees none; no module role
 * (and anything unrecognised) fails closed to the same empty grant. The role
 * read is the person's role IN THE MODULE (`moduleRoleOf`, owner decision
 * 802), never an inflect role.
 *
 * An API key sees what its creator sees, narrowed to the projects the key is
 * limited to (A37; Islestone's owner decisions 645 and 648). The limit was read
 * when the key was verified (`ctx.apiKeyModuleLimits`); a key's context without
 * one sees no project, so a path that builds a key's context some other way
 * fails closed. Every surface asks this one function, so none can honour the
 * limit less than another.
 *
 * Visibility is a PREDICATE, not a check: `projectVisibilityWhere` is the
 * Prisma fragment every `WorkItem` read and write carries, so no surface can
 * leak what another refuses. A deleted project hides its items everywhere; an
 * archived one keeps them readable but out of the default list and refuses
 * writes.
 */
import { Prisma } from '@prisma/client';

import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { moduleRoleOf } from '@/lib/permissions';

export type ProjectVisibility = { kind: 'ALL' } | { kind: 'GRANTED'; projectIds: readonly string[] };

/** The module roles that see every live project. */
const ALL_PROJECT_ROLES: ReadonlySet<string> = new Set(['OWNER', 'ADMIN', 'MEMBER', 'VIEWER']);

/** The caller's visibility. Takes the transaction client so the grant table (8.4) reads here without changing a caller. */
export async function visibleProjects(ctx: RequestContext, _db?: PrismaTx): Promise<ProjectVisibility> {
    return resolveProjectVisibility(ctx);
}

/** The synchronous part of {@link visibleProjects}. */
export function resolveProjectVisibility(ctx: Pick<RequestContext, 'moduleRoles' | 'apiKeyId' | 'apiKeyModuleLimits'>): ProjectVisibility {
    const role = moduleRoleOf(ctx, 'PM');
    if (role === null || !ALL_PROJECT_ROLES.has(role)) return { kind: 'GRANTED', projectIds: [] };
    if (!ctx.apiKeyId && !ctx.apiKeyModuleLimits) return { kind: 'ALL' };
    const limit = ctx.apiKeyModuleLimits?.PM;
    if (!limit) return { kind: 'GRANTED', projectIds: [] };
    return limit.projectIds === null ? { kind: 'ALL' } : { kind: 'GRANTED', projectIds: limit.projectIds };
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
