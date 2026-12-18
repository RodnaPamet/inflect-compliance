/**
 * The PM module's scale seed shapes (Islestone; module map, F3; Islestone's
 * owner decisions 168 and 830, its scale seed `scripts/seed-scale/`).
 *
 * A shape names the workspaces the module's perf run reads and the people in
 * them. F3 seeds the skeleton every feature area builds on: an organization
 * holding PM, the heavy workspace and its sibling (the sibling proves a read
 * stays in its workspace), and the members with their roles in the module.
 * Each feature area adds its rows to the seed beside its tables (A1 the
 * projects and items, and so on), with Islestone's volumes, and extends
 * `verify` with them.
 *
 * Pure data: the seed and the perf run read the same shape.
 */

export type ShapeName = 'mini' | '10k' | '100k';

export interface Shape {
    name: ShapeName;
    /** The heavy workspace's slug; its sibling is `<slug>-sib`. */
    slug: string;
    /** Members of the heavy workspace, the owner included. */
    members: number;
    /** Members of the sibling workspace, the owner included. */
    siblingMembers: number;
    /** The work items A1 seeds in the heavy workspace (Islestone's volume). */
    workItems: number;
}

export const SHAPES: Readonly<Record<ShapeName, Shape>> = {
    mini: { name: 'mini', slug: 'pm-perf-mini', members: 6, siblingMembers: 3, workItems: 500 },
    '10k': { name: '10k', slug: 'pm-perf-10k', members: 60, siblingMembers: 10, workItems: 10_000 },
    '100k': { name: '100k', slug: 'pm-perf-100k', members: 300, siblingMembers: 30, workItems: 100_000 },
};

/** The organization every shape's workspaces belong to; it holds PM. */
export const PM_PERF_ORG_SLUG = 'pm-perf-org';

/** The sibling of a heavy workspace. */
export function siblingSlug(shape: Shape): string {
    return `${shape.slug}-sib`;
}

/**
 * The module role of the `i`-th member (0 is the workspace's owner, whose
 * module role is always OWNER): a spread across the module's assignable roles,
 * so a read the perf run makes as each kind of member has people to be.
 */
export function moduleRoleOf(i: number): 'OWNER' | 'ADMIN' | 'MEMBER' | 'VIEWER' {
    if (i === 0) return 'OWNER';
    if (i % 10 === 1) return 'ADMIN';
    if (i % 10 >= 8) return 'VIEWER';
    return 'MEMBER';
}

/** The address of the `i`-th member of a workspace: a reserved domain nobody receives mail at. */
export function memberEmail(slug: string, i: number): string {
    return `pm-perf+${slug}-${i}@example.invalid`;
}

export function shapeOf(name: string): Shape {
    if (!(name in SHAPES)) throw new Error(`pm-seed-scale: unknown shape ${name} (one of ${Object.keys(SHAPES).join(', ')})`);
    return SHAPES[name as ShapeName];
}
