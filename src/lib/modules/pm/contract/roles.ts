/**
 * The PM module's role layer (Islestone; owner decision 802, map section 5).
 *
 * Islestone's Owner, Admin, Member, Viewer and Guest stay roles WITHIN the
 * module, beside the person's inflect role in the workspace. They are not
 * mapped onto inflect's roles: a person's module role decides the module's
 * keys (the `pm` and `pm_…` permission domains), and inflect's role decides
 * everything else.
 *
 * This file is part of the module's CONTRACT, so Platform code may import it
 * (`eslint-rules/module-boundaries.js`, rule 1): `src/lib/permissions.ts`
 * reads the domains and the role sets from here. It is pure data, client-safe,
 * and imports nothing of the module's internals.
 *
 *   - `PM_PERMISSION_SCHEMA`: the module's domains and their actions, from
 *     Islestone's `PERMISSION_SCHEMA` renamed by the map's table ("The module's
 *     domains"). Islestone's Platform domains (members, SSO, SCIM, key
 *     rotations, owners, API keys, agents, billing) are inflect's own and are
 *     not repeated here.
 *   - `PM_MODULE_ROLES`: the roles, most senior first.
 *   - `pmPermissionsForRole`: each role's keys, from Islestone's
 *     `getPermissionsForRole` restricted to the module's domains.
 *   - `defaultPmRole`: the role of a member with no row (decision 817).
 */

import type { Role } from '@prisma/client';

/** The module's permission domains and their actions. */
export const PM_PERMISSION_SCHEMA = {
    pm: ['view', 'export'],
    pm_projects: ['view', 'create', 'edit', 'archive', 'manage_members'],
    /** `delegate`: hand an item to an agent and direct its session (6.3a; Islestone's ADR 0003, its second open question). */
    pm_work_items: ['view', 'create', 'edit', 'assign', 'comment', 'delete', 'delegate'],
    pm_views: ['view', 'create', 'edit', 'share'],
    pm_cycles: ['view', 'manage'],
    pm_intake: ['view', 'triage', 'manage'],
    pm_goals: ['view', 'manage'],
    pm_time: ['view', 'track', 'approve', 'rates'],
    pm_workload: ['view', 'time_off', 'manage'],
    pm_analytics: ['view', 'share', 'people'],
    pm_pages: ['view', 'create', 'edit', 'comment', 'delete'],
    pm_checklists: ['view', 'record', 'manage'],
    pm_automations: ['view', 'manage'],
    pm_integrations: ['view', 'manage'],
    /**
     * The module's own configuration (Islestone's `admin.view` / `admin.manage`
     * as used by its Settings pages), and "Allow this file" (Islestone's
     * `admin.tenant_lifecycle` as used by that one act), which only the
     * module's OWNER holds. `public_links`: whether the workspace lets a
     * roadmap or a page be shown to anyone with a link (8.4e), the OWNER's
     * alone too. `guests`: whether projects may let in people of other companies,
     * and with which levels (8.4g), the OWNER's alone as well; who invites them to a
     * project is `pm_projects.manage_members`.
     */
    pm_admin: ['view', 'manage', 'allow_files', 'public_links', 'guests'],
} as const;

type Schema = typeof PM_PERMISSION_SCHEMA;

/** The module's slice of the permission set: every domain, every action a boolean. */
export type PmPermissionSet = { [D in keyof Schema]: { [A in Schema[D][number]]: boolean } };

/** A domain of the PM module. */
export type PmPermissionDomain = keyof PmPermissionSet;

/** The module's roles, most senior first (Islestone's `Role` without its Platform meaning). */
export const PM_MODULE_ROLES = ['OWNER', 'ADMIN', 'MEMBER', 'VIEWER', 'GUEST'] as const;

export type PmModuleRole = (typeof PM_MODULE_ROLES)[number];

/**
 * The roles a person may be given: every role but GUEST. A guest is a person of
 * another company, in the workspace through a confined membership of their own
 * (`Role.PROJECT_GUEST`, 8.4f), never a member whose role somebody changes.
 */
export const PM_ASSIGNABLE_MODULE_ROLES: readonly PmModuleRole[] = ['OWNER', 'ADMIN', 'MEMBER', 'VIEWER'];

/**
 * The roles a directory group may give (part 8.3b), most senior first. OWNER is
 * a person's to give, and GUEST comes with a project's invitation (8.4g). Each holds every key of the next, so
 * a tie between two groups takes nothing from anybody by going to the first.
 */
export const PM_GROUP_MODULE_ROLES = ['ADMIN', 'MEMBER', 'VIEWER'] as const satisfies readonly PmModuleRole[];

/** Whether `value` is one of the module's roles. */
export function isPmModuleRole(value: unknown): value is PmModuleRole {
    return typeof value === 'string' && (PM_MODULE_ROLES as readonly string[]).includes(value);
}

type Grants = { [D in PmPermissionDomain]?: readonly Schema[D][number][] | 'all' };

function setOf(grants: Grants): PmPermissionSet {
    const out: Record<string, Record<string, boolean>> = {};
    for (const domain of Object.keys(PM_PERMISSION_SCHEMA) as PmPermissionDomain[]) {
        const granted = grants[domain];
        out[domain] = Object.fromEntries(
            (PM_PERMISSION_SCHEMA[domain] as readonly string[]).map((action) => [
                action,
                granted === 'all' || (granted as readonly string[] | undefined)?.includes(action) === true,
            ]),
        );
    }
    return out as unknown as PmPermissionSet;
}

const EVERY_DOMAIN: Grants = Object.fromEntries(
    (Object.keys(PM_PERMISSION_SCHEMA) as PmPermissionDomain[]).map((d) => [d, 'all']),
) as Grants;

/**
 * The module's keys a role holds. Islestone's role matrix, restricted to the
 * module's domains:
 *
 *   OWNER   every key.
 *   ADMIN   every key but `pm_admin.allow_files` (Islestone's ADMIN holds no
 *           `admin.tenant_lifecycle`, which "Allow this file" asked),
 *           `pm_admin.public_links` (8.4e; question 40 on its recommended
 *           answer), `pm_admin.guests` (8.4g) and
 *           `pm.export` (8.3a): an export holds every project, and private ones are
 *           coming. Question 36 of the plan, on its recommended answer: the module's
 *           Owners see a private project besides its people, its Admins do not.
 *   MEMBER  does the work (Islestone's MEMBER: decisions 92, 213, 265, 298,
 *           329, 339, 467); no module configuration.
 *   VIEWER  reads every project, records its own time off, saves personal
 *           views (decision 60), reads analytics.
 *   GUEST   nothing (decision 204), here and wherever only a role is known: a job,
 *           a bell, a digest, an agent, a key. What a guest may do is a list of
 *           requests, each with the keys it holds (`./guest-routes.ts`), which the
 *           gate of a request gives and nothing else does.
 */
export function pmPermissionsForRole(role: PmModuleRole | null): PmPermissionSet {
    switch (role) {
        case 'OWNER':
            return setOf(EVERY_DOMAIN);
        case 'ADMIN': {
            const set = setOf(EVERY_DOMAIN);
            set.pm_admin.allow_files = false;
            set.pm_admin.public_links = false;
            set.pm_admin.guests = false;
            set.pm.export = false;
            return set;
        }
        case 'MEMBER':
            return setOf({
                pm: ['view'],
                pm_projects: ['view', 'create', 'edit'],
                pm_work_items: ['view', 'create', 'edit', 'assign', 'comment', 'delegate'],
                pm_views: 'all',
                pm_cycles: 'all',
                pm_intake: ['view', 'triage'],
                pm_goals: 'all',
                pm_time: ['view', 'track'],
                pm_workload: ['view', 'time_off'],
                pm_analytics: ['view', 'share'],
                pm_pages: 'all',
                pm_checklists: 'all',
                pm_automations: ['view'],
                pm_integrations: ['view'],
            });
        case 'VIEWER':
            return setOf({
                pm: ['view'],
                pm_projects: ['view'],
                pm_work_items: ['view'],
                pm_views: ['view', 'create', 'edit'],
                pm_cycles: ['view'],
                pm_goals: ['view'],
                pm_time: ['view'],
                pm_workload: ['view', 'time_off'],
                pm_analytics: ['view'],
                pm_pages: ['view'],
                pm_checklists: ['view'],
            });
        case 'GUEST':
        case null:
            return setOf({});
        default: {
            const unknownRole: never = role;
            void unknownRole;
            return setOf({});
        }
    }
}

/**
 * The module role of a member who has no row (owner decision 817, option A):
 * OWNER → OWNER, ADMIN → ADMIN, EDITOR → MEMBER, READER and AUDITOR → VIEWER;
 * AI_ADMIN (it runs the agent register, not projects), EXTERNAL_AUDITOR and
 * CLIENT (the confined roles) → none. A workspace that takes the module works
 * at once, and an admin narrows or widens per person. PROJECT_GUEST → GUEST (8.4f).
 *
 * `inflectRole` is the role the membership's permissions resolve from: the
 * custom role's base when it carries one, else the built-in role.
 */
export function defaultPmRole(inflectRole: Role): PmModuleRole | null {
    switch (inflectRole) {
        case 'OWNER':
            return 'OWNER';
        case 'ADMIN':
            return 'ADMIN';
        case 'EDITOR':
            return 'MEMBER';
        case 'READER':
        case 'AUDITOR':
            return 'VIEWER';
        case 'PROJECT_GUEST':
            return 'GUEST';
        case 'AI_ADMIN':
        case 'EXTERNAL_AUDITOR':
        case 'CLIENT':
            return null;
        default: {
            const unknownRole: never = inflectRole;
            void unknownRole;
            return null;
        }
    }
}

/**
 * The module role a membership resolves to, from its row (`stored`, the
 * `TenantModuleRole.role` text, or null when it has none):
 *
 *   - inflect's OWNER always reads as the module's OWNER, whatever the row
 *     says, so a workspace's owner can never be locked out of a module the
 *     workspace holds and the module needs no last-owner rule of its own;
 *   - the confined roles (EXTERNAL_AUDITOR, CLIENT) hold none, whatever a
 *     row says (the database refuses such a row; this is the reader's half);
 *   - PROJECT_GUEST is the module's GUEST, whatever a row says, and nobody else is:
 *     a row that says GUEST of another role resolves to none (8.4f; the database
 *     refuses it too), so that every guest is somebody the gates hold to their list;
 *   - otherwise the row's role, else the default. A row naming a role this
 *     build does not know resolves to none, never to a guess.
 */
export function resolvePmRole(stored: string | null, inflectRole: Role): PmModuleRole | null {
    if (inflectRole === 'OWNER') return 'OWNER';
    if (inflectRole === 'EXTERNAL_AUDITOR' || inflectRole === 'CLIENT') return null;
    if (inflectRole === 'PROJECT_GUEST') return 'GUEST';
    if (stored === null) return defaultPmRole(inflectRole);
    return isPmModuleRole(stored) && stored !== 'GUEST' ? stored : null;
}

/** What a job's system context holds in the module (`buildTenantSystemJobContext`). */
export const PM_SYSTEM_MODULE_ROLE: PmModuleRole = 'ADMIN';
