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
export function resolveProjectVisibility(ctx: Pick<RequestContext, 'moduleRoles'>): ProjectVisibility {
    const role = moduleRoleOf(ctx, 'PM');
    if (role !== null && ALL_PROJECT_ROLES.has(role)) return { kind: 'ALL' };
    return { kind: 'GRANTED', projectIds: [] };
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

/** A job acts for nobody, so it sees every live, unarchived project. */
export const JOB_PROJECT_VISIBILITY_WHERE: Prisma.WorkItemWhereInput = {
    project: { deletedAt: null, archivedAt: null },
};
