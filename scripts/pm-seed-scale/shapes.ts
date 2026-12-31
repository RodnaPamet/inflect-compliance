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

export type ShapeName = 'mini' | '10k' | '100k' | 'launch';

export interface Shape {
    name: ShapeName;
    /** The heavy workspace's slug; its sibling is `<slug>-sib`. */
    slug: string;
    /** Members of each workspace, the owner included. */
    members: number;
    /** Teams of each workspace; projects are dealt to them in turn, the largest to the last (`teamOfProject`). */
    teams: number;
    /** Items per project, the largest first; the sum is each workspace's size. */
    projects: readonly number[];
    /** How many workspaces, `<slug>-1` and on, for a shape of many small ones; absent, the heavy one and its sibling. */
    workspaces?: number;
    /** How many members of each workspace sign in, the owner first; absent, the heavy workspace's owner alone. */
    signIn?: number;
}

const repeat = (n: number, size: number): number[] => Array.from({ length: n }, () => size);

/**
 * Islestone's shapes (its owner decision 170): ten projects of 1,000 items at
 * 10k, and at 100k one of 20,000 beside nineteen that share the other 80,000.
 *
 * Both workspaces of a shape have the same size, as Islestone's have: the
 * budgets and indexes of the plan checks were decided on such a pair. With a
 * sibling of a tenth, as this seed had until its 100k run was first judged,
 * one workspace holds ten elevenths of every table, a read of the workspace is
 * a read of the table, and a sequential scan is then rightly the cheapest plan.
 *
 * `launch` is many small companies instead, for the run of a launch day
 * (`scripts/pm-perf/launch.mjs`): four people of each sign in. `--workspaces N`
 * seeds another number of them.
 */
export const SHAPES: Readonly<Record<ShapeName, Shape>> = {
    mini: { name: 'mini', slug: 'pm-perf-mini', members: 6, teams: 1, projects: [300, 100, 100] },
    '10k': { name: '10k', slug: 'pm-perf-10k', members: 60, teams: 1, projects: repeat(10, 1_000) },
    '100k': { name: '100k', slug: 'pm-perf-100k', members: 300, teams: 5, projects: [20_000, ...repeat(10, 4_211), ...repeat(9, 4_210)] },
    launch: { name: 'launch', slug: 'pm-perf-launch', members: 6, teams: 1, projects: [500, 300, 100, 100], workspaces: 50, signIn: 4 },
};

/** The work items of one workspace of a shape. */
export function shapeItemCount(shape: Shape): number {
    return shape.projects.reduce((sum, size) => sum + size, 0);
}

/** The team of project `p`: the largest project is the last team's, the others are dealt in turn. */
export function teamOfProject(shape: Shape, p: number): number {
    return (p + shape.teams - 1) % shape.teams;
}

/** `AA`, `AB`, … `ZZ`: a project's key prefix by its index (Islestone's `prefixFor`). */
export function projectPrefix(p: number): string {
    const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
    return `${letters[Math.floor(p / 26)]}${letters[p % 26]}`;
}

/** The organization every shape's workspaces belong to; it holds PM. */
export const PM_PERF_ORG_SLUG = 'pm-perf-org';

/** The sibling of a heavy workspace. */
export function siblingSlug(shape: Shape): string {
    return `${shape.slug}-sib`;
}

/** Every workspace of a shape, by its slug. */
export function workspaceSlugs(shape: Shape): string[] {
    return shape.workspaces === undefined ? [shape.slug, siblingSlug(shape)] : Array.from({ length: shape.workspaces }, (_, i) => `${shape.slug}-${i + 1}`);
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
