/**
 * The shape of a module manifest (Inflect Business P01.1).
 *
 * A granted module (CRM, ERP) declares everything it owns in one manifest:
 * its root, pages, API routes, navigation, permission keys, jobs and search
 * providers. `tests/unit/module-registry.test.ts` holds each list equal to
 * what is on disk, so a page, route or job cannot land in a module without
 * being registered, and cannot be registered without existing.
 *
 * GRC and Audit are the product as it is. Their routes are tagged in place,
 * one owner per resource, in `docs/inflect-business/ownership-map.json`, and
 * their gate is the edition, never a grant.
 *
 * Pure and client-safe: the shell's module switcher and rails read the
 * registry in the browser.
 */
import type { ModuleRoleLayer } from './role-layers';
import type { GrantedModuleId } from './gate';

export type ModuleId = 'GRC' | 'AUDIT' | GrantedModuleId;

/** One entry of a module's own navigation rail. */
export interface ModuleNavItem {
    /** The page path after `/t/[tenantSlug]/`, e.g. `crm/accounts`. */
    readonly href: string;
    /** The key of its label in the `modules` translation namespace. */
    readonly labelKey: string;
    /**
     * The heading of the group it sits under, a key in the `modules`
     * namespace (Islestone module map, D4, pull request F1). Entries without
     * one sit under the module's name; the groups keep the order of their
     * first entry.
     */
    readonly sectionKey?: string;
    /**
     * One of the module's own permission keys: the entry is drawn only for a
     * person who holds it. The rail hides what the page's own gate would
     * refuse; the gate still decides.
     */
    readonly permission?: string;
    /**
     * A count shown beside the entry (Islestone module A12f, PM's Inbox): one
     * of the module's own GET routes, answering `{ count }`, and the key of
     * what it counts, said to a screen reader. Read only while the rail is
     * drawn; nothing is shown at zero.
     */
    readonly count?: { readonly api: string; readonly labelKey: string };
}

/**
 * One link from the admin landing into a module's section of the console
 * (U24, P04.2c). Offered only where the workspace holds the module and the
 * person holds `permission`, the key the section's own routes take.
 */
export interface ModuleAdminNavItem {
    /** The page path after `/t/[tenantSlug]/`: one of the module's `adminPages`. */
    readonly href: string;
    /** The key of its label in the `modules` translation namespace. */
    readonly labelKey: string;
    /** One of the module's own permission keys. */
    readonly permission: string;
}

export interface GrantedModuleManifest {
    readonly id: GrantedModuleId;
    /** The team that owns the module and its rollback. */
    readonly owner: string;
    /** The first segment it owns under `/t/[tenantSlug]/` and `/api/t/[tenantSlug]/`. */
    readonly root: string;
    /** Its dashboard: the page path after `/t/[tenantSlug]/`. */
    readonly home: string;
    /** Page templates on disk under the root, relative to `/t/[tenantSlug]/`. */
    readonly pages: readonly string[];
    /** API route templates on disk under the root, relative to `/api/t/[tenantSlug]/`. */
    readonly apis: readonly string[];
    /**
     * Its section of the one admin console (U24, P04.2b): page and API route
     * templates on disk under `admin/<root>` or `admin/<root>-…`, relative to
     * `/t/[tenantSlug]/` and `/api/t/[tenantSlug]/`. Behind the module gate
     * like its root; the console's own navigation stays around them.
     */
    readonly adminPages: readonly string[];
    readonly adminApis: readonly string[];
    /** Its links on the admin landing, each into one of its `adminPages`. */
    readonly adminNavigation: readonly ModuleAdminNavItem[];
    /**
     * Its organization pages (P01.4): page templates on disk under the root,
     * relative to `/org/[orgSlug]/`. The root itself is one of them: the
     * organization console's module switcher opens it there.
     */
    readonly orgPages: readonly string[];
    /**
     * Its organization API routes (P11.3b): templates on disk under the root,
     * relative to `/api/org/[orgSlug]/`. Behind the module gate like its
     * organization pages: a 404 where the organization does not hold the
     * module. Configuration an organization shares with its workspaces
     * (CRM's rule templates), never a workspace's records.
     */
    readonly orgApis: readonly string[];
    /** Its rail, in order. Every entry is one of its own pages. */
    readonly navigation: readonly ModuleNavItem[];
    /** Its permission keys (P02 introduces them). */
    readonly permissions: readonly string[];
    /**
     * Its role layer, when its keys come from a person's role within the
     * module rather than from their inflect role (owner decision 802; today
     * PM's). The object `MODULE_ROLE_LAYERS` holds for the module.
     */
    readonly roleLayer?: ModuleRoleLayer;
    /** Its background job names. */
    readonly jobs: readonly string[];
    /**
     * The jobs of `jobs` the Platform's nightly `module-maintenance-dispatch`
     * enqueues once a day for every live workspace holding the module, each
     * with that workspace's `tenantId` (Islestone module A2d). Absent: none.
     */
    readonly nightlyJobs?: readonly string[];
    /**
     * The local time (`HH:MM` in `NOTIFICATIONS_TZ`) of a job of `nightlyJobs`
     * whose work people read as it lands, a reminder: the nightly pass
     * enqueues it delayed until then (Islestone module A12c). A job without
     * one runs with the pass.
     */
    readonly nightlyJobTimes?: Readonly<Record<string, string>>;
    /**
     * The jobs of `jobs` the Platform's `module-quarter-hour-dispatch` enqueues
     * every quarter of an hour for every live workspace holding the module,
     * each with the deployment switch that opens it: while that is not `1`,
     * nothing is read or enqueued (Islestone module A18a). `ALWAYS`: the job
     * waits on no switch (A35b). Absent: none.
     */
    readonly quarterHourlyJobs?: Readonly<Record<string, ModuleDeploymentSwitch | 'ALWAYS'>>;
    /** The search providers it feeds into the shared search (each checks the grant). */
    readonly search: readonly string[];
    /**
     * Where a person opens one of its tasks (P05.3): one of its `pages`, which
     * opens the task named by `?task=<id>`. A reminder's notice links there.
     * `null` for a module with no task screens yet.
     */
    readonly taskPage: string | null;
}

/** The environment's switches a module's quarter-hour job, its knowledge sources or its notification types may wait on (`src/env.ts`). */
export type ModuleDeploymentSwitch = 'PM_CALENDAR_SYNC' | 'PM_EMAIL_COMMENTS' | 'PM_FILES' | 'PM_IMPORTS' | 'PM_KNOWLEDGE' | 'PM_STATUS_REPORT_SENDING' | 'PM_WORKSPACE_EXPORT';

/** A module that is the product as it is, gated by the edition. */
export interface EditionModuleManifest {
    readonly id: 'GRC' | 'AUDIT';
    readonly owner: string;
    /** Where its routes are tagged, one owner per resource. */
    readonly taggedIn: 'docs/inflect-business/ownership-map.json';
}

/**
 * The services every module shares, registered once (D8): identity, billing,
 * the UI kit and the cross-cutting services. A module reaches another
 * module's data only through a versioned contract, never through these.
 */
export interface PlatformManifest {
    readonly owner: string;
    readonly services: readonly string[];
}
