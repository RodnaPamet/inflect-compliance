/**
 * What a guest of a project may open (Islestone module 8.4f; the plan's 4.4).
 *
 * A guest is a person of another company, in the workspace through a confined
 * membership (`Role.PROJECT_GUEST`) and in the module as GUEST. They hold no key
 * of either: what they may do is THIS LIST, and everything that is not on it
 * refuses, at the edge (`src/lib/auth/guard.ts`), again in the server
 * (`src/app-layer/context.ts`) and in the frame of the pages
 * (`src/lib/server/external-auditor-frame.server.ts`). A new route or page is
 * closed to guests until somebody puts it here, and
 * `tests/guards/pm-guest-routes.test.ts` fails until it is here or on that guard's
 * list of what stays closed, with the reason.
 *
 * Each entry names the LEVEL a request asks: `ProjectMember.guestLevel`, one for
 * each guest and project. The request then holds that level's keys and no other
 * (`pmGuestPermissions`), and sees only the projects where the guest has at least
 * that level (`policies/pm/project-visibility.ts`). So one request can never do
 * more in one project because of what the guest has in another.
 *
 * Part of the module's CONTRACT, so the Platform's gates may import it. Pure data
 * and pure functions: the edge runs them.
 */
import { PM_PERMISSION_SCHEMA, type PmPermissionDomain, type PmPermissionSet } from './roles';

/**
 * The levels a guest may have in a project, each with all of the one before it.
 * The plan's question 2 (number 37 of the owner's list), built on its recommended
 * answer: three for the whole project, and one for each area (items, pages, files)
 * when a customer asks. This list and `KEYS_OF_LEVEL` are the one place that says
 * so; the database holds the words in a CHECK (`ProjectMember_guest_level_known`).
 * What the app calls a level is "Project role" (question 38; `docs/pm/adr/0006-vocabulary.md`).
 */
export const PM_GUEST_LEVELS = ['READ', 'COMMENT', 'CONTRIBUTE'] as const;

export type PmGuestLevel = (typeof PM_GUEST_LEVELS)[number];

/** Whether `value` is a level; anything else is none, never a guess. */
export function isPmGuestLevel(value: unknown): value is PmGuestLevel {
    return typeof value === 'string' && (PM_GUEST_LEVELS as readonly string[]).includes(value);
}

/** The levels that are at least `needs`: those whose projects a request of that level sees. */
export function pmGuestLevelsFrom(needs: PmGuestLevel): readonly PmGuestLevel[] {
    return PM_GUEST_LEVELS.slice(PM_GUEST_LEVELS.indexOf(needs));
}

type Key = { [D in PmPermissionDomain]: `${D}.${(typeof PM_PERMISSION_SCHEMA)[D][number]}` }[PmPermissionDomain];

/**
 * What each level adds. Never a key of what a guest gets nothing of: views,
 * cycles, goals, time, workload, analytics, intake, automations, connections,
 * settings, the export, handing work to an agent, deleting. Not yet writing pages
 * and checklists: both go through doors that are closed here.
 */
const KEYS_OF_LEVEL: Readonly<Record<PmGuestLevel, readonly Key[]>> = {
    READ: ['pm.view', 'pm_projects.view', 'pm_work_items.view', 'pm_pages.view', 'pm_checklists.view'],
    COMMENT: ['pm_work_items.comment', 'pm_pages.comment'],
    CONTRIBUTE: ['pm_work_items.create', 'pm_work_items.edit', 'pm_work_items.assign'],
};

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

/** What one listed request asks and holds. */
export interface PmGuestAccess {
    /** The level a project must give the guest to be seen by this request. */
    readonly needs: PmGuestLevel;
    /** Keys this request holds beside its level's, for one kind of record that is read under another domain's key. */
    readonly also?: readonly Key[];
}

const READ: PmGuestAccess = { needs: 'READ' };
const COMMENT: PmGuestAccess = { needs: 'COMMENT' };
const CONTRIBUTE: PmGuestAccess = { needs: 'CONTRIBUTE' };
/** A project's status reports are read under the analytics key; the analytics themselves stay closed. */
const REPORT: PmGuestAccess = { needs: 'READ', also: ['pm_analytics.view'] };

/**
 * The module's API routes a guest may call, by the folder below
 * `/api/t/[tenantSlug]/pm/`, each with the methods and what they ask.
 */
export const PM_GUEST_API: Readonly<Record<string, Readonly<Partial<Record<Method, PmGuestAccess>>>>> = {
    // The frame: whether the module is there, and what changes in what the guest sees.
    access: { GET: READ },
    'change-notices': { GET: READ },
    // Several reads of a screen, each asked by its own entry here as well (`reads-together.ts`).
    together: { GET: READ },
    // What they are told, each reading and marking their own (8.4g): a row whose record is out of their sight is not shown.
    inbox: { GET: READ },
    'inbox/unread-count': { GET: READ },
    'inbox/mark-all-read': { POST: READ },
    'inbox/[notificationId]': { PATCH: READ },
    'notification-preferences': { GET: READ, PUT: READ },
    // The people of their projects, by name (`listPmMembers`).
    members: { GET: READ },

    projects: { GET: READ },
    'projects/[projectId]': { GET: READ },
    'projects/[projectId]/custom-fields': { GET: READ },
    'projects/[projectId]/type-fields': { GET: READ },
    'projects/[projectId]/milestones': { GET: READ },
    'projects/[projectId]/milestones/[milestoneId]': { GET: READ },
    'projects/[projectId]/status-reports': { GET: REPORT },
    'status-reports/[reportId]': { GET: REPORT },

    'work-items': { GET: READ, POST: CONTRIBUTE },
    'work-items/rows': { GET: READ },
    'work-items/refs': { GET: READ },
    'work-items/calendar': { GET: READ },
    'work-items/timeline': { GET: READ },
    'work-items/by-key/[key]': { GET: READ },
    'work-items/[workItemId]': { GET: READ, PATCH: CONTRIBUTE },
    'work-items/[workItemId]/state': { POST: CONTRIBUTE },
    'work-items/[workItemId]/assign': { POST: CONTRIBUTE },
    'work-items/[workItemId]/waiting-on': { PUT: CONTRIBUTE },
    'work-items/[workItemId]/estimate': { PUT: CONTRIBUTE },
    'work-items/[workItemId]/milestone': { PUT: CONTRIBUTE },
    'work-items/[workItemId]/custom-fields/[fieldId]': { PUT: CONTRIBUTE },
    'work-items/[workItemId]/activity': { GET: READ },
    'work-items/[workItemId]/ancestry': { GET: READ },
    'work-items/[workItemId]/sub-items': { GET: READ },
    'work-items/[workItemId]/comments': { GET: READ, POST: COMMENT },
    'work-items/[workItemId]/comments/[commentId]': { PATCH: COMMENT, DELETE: COMMENT },
    'work-items/[workItemId]/links': { GET: READ, POST: CONTRIBUTE },
    'work-items/[workItemId]/links/[linkId]': { DELETE: CONTRIBUTE },
    'work-items/[workItemId]/relations': { GET: READ, POST: CONTRIBUTE },
    'work-items/[workItemId]/relations/[relationId]': { DELETE: CONTRIBUTE },
    'work-items/[workItemId]/attachments': { GET: READ },
    'work-items/[workItemId]/attachments/[attachmentId]': { DELETE: CONTRIBUTE },
    'work-items/[workItemId]/pages': { GET: READ },
    'work-items/[workItemId]/checklist-records': { GET: READ },
    uploads: { POST: CONTRIBUTE },
    'uploads/[uploadId]': { PATCH: CONTRIBUTE, DELETE: CONTRIBUTE },
    'files/[attachmentId]': { GET: READ },
    'files/[attachmentId]/content': { GET: READ },

    pages: { GET: READ },
    'pages/refs': { GET: READ },
    'pages/[pageId]': { GET: READ },
    'pages/[pageId]/content': { GET: READ },
    'pages/[pageId]/comments': { GET: READ, POST: COMMENT },
    'pages/[pageId]/comments/[commentId]': { PATCH: COMMENT, DELETE: COMMENT },
    'pages/[pageId]/attachments': { GET: READ },
    'pages/[pageId]/mentions': { GET: READ },
    'pages/[pageId]/files/[attachmentId]': { GET: READ },
    'pages/[pageId]/files/[attachmentId]/content': { GET: READ },

    'checklist-records': { GET: READ },
    'checklist-records/[recordId]': { GET: READ },
    'checklist-records/[recordId]/results/[checkId]/attachments': { GET: READ },
    'checklist-records/[recordId]/files/[attachmentId]': { GET: READ },
    'checklist-records/[recordId]/files/[attachmentId]/content': { GET: READ },
};

/**
 * The module's pages a guest may open, by the folder below `/t/[tenantSlug]/pm/`.
 * A page reads and never writes, so each asks READ. What it offers to do is not this
 * request's to say, but the guest's level in each project (`guestOffers`, 8.4g).
 */
export const PM_GUEST_PAGES: Readonly<Record<string, PmGuestAccess>> = {
    projects: READ,
    'projects/[projectKey]': READ,
    'projects/[projectKey]/milestones': READ,
    'projects/[projectKey]/milestones/[milestoneId]': READ,
    'projects/[projectKey]/pages': READ,
    'projects/[projectKey]/checklists/records': READ,
    'projects/[projectKey]/status/reports': REPORT,
    'projects/[projectKey]/status/reports/[reportId]': REPORT,
    'work-items': READ,
    'work-items/[workItemKey]': READ,
    inbox: READ,
    'inbox/notification-preferences': READ,
    'pages/[pageId]': READ,
    'checklists/records/[recordId]': READ,
};

/**
 * The menu of a guest's frame: pages of the list above, what counts the unread of one, and
 * the folders that belong to one though their addresses do not begin with it: a page and a
 * checklist record are a project's, at an address of their own.
 */
export const PM_GUEST_MENU: ReadonlyArray<{ page: 'projects' | 'work-items' | 'inbox'; unread?: string; holds?: readonly string[] }> = [
    { page: 'projects', holds: ['pages', 'checklists'] },
    { page: 'work-items' },
    { page: 'inbox', unread: 'inbox/unread-count' },
];

/** The page a guest is sent to who opens anything else: the projects that name them. */
export function pmGuestHome(tenantSlug: string): string {
    return `/t/${tenantSlug}/pm/projects`;
}

/**
 * The words that stand beside a parameter somewhere in the module: folders of their
 * own that a `[param]` must not take for an id, or `work-items/deleted` would pass
 * as an item. Next matches such a folder first, and so must this list. The guard
 * holds it to the folders.
 */
export const PM_GUEST_WORDS_BESIDE_IDS: ReadonlySet<string> = new Set([
    'bulk', 'by-key', 'calendar', 'count', 'csv', 'deleted', 'find', 'import', 'link', 'mark-all-read', 'new', 'question-preset', 'recipient-list',
    'records', 'refs', 'rows', 'search', 'shown-list', 'timeline', 'timer', 'unread-count', 'week', 'workspace',
]);

const API_ROOT = '/api/t/[slug]/pm/';
const PAGE_ROOT = '/t/[slug]/pm/';

/** One segment against one of a folder: the same word, or a parameter that is no word of the module's own. */
const segmentFits = (segment: string, folder: string): boolean =>
    folder.startsWith('[') ? segment !== '' && !PM_GUEST_WORDS_BESIDE_IDS.has(segment) : segment === folder;

function entryFor<T>(rest: string, list: Readonly<Record<string, T>>): T | null {
    const at = rest.split('/');
    for (const [folder, entry] of Object.entries(list)) {
        const wanted = folder.split('/');
        if (wanted.length === at.length && wanted.every((w, i) => segmentFits(at[i]!, w))) return entry;
    }
    return null;
}

/**
 * What a guest's request asks and holds, or null: it is not on the list and is
 * refused. `template` is the path with its workspace replaced by `[slug]`, in
 * canonical form (`tenantPathTemplate`). HEAD is a GET, as everywhere.
 */
export function pmGuestAccessTo(template: string | null, method: string | null | undefined): PmGuestAccess | null {
    if (template === null) return null;
    const m = (method ?? '').toUpperCase();
    const asked = m === 'HEAD' ? 'GET' : m;
    const path = template.endsWith('/') ? template.slice(0, -1) : template;
    if (path.startsWith(API_ROOT)) {
        const methods = entryFor(path.slice(API_ROOT.length), PM_GUEST_API);
        return methods && Object.prototype.hasOwnProperty.call(methods, asked) ? methods[asked as Method] ?? null : null;
    }
    // A write to a page's path is a server action, and the module has none.
    if (path.startsWith(PAGE_ROOT)) return asked === 'GET' ? entryFor(path.slice(PAGE_ROOT.length), PM_GUEST_PAGES) : null;
    return null;
}

/** The module's keys one listed request of a guest holds: its level's, those before it, and its own. */
export function pmGuestPermissions(access: PmGuestAccess): PmPermissionSet {
    const levels = PM_GUEST_LEVELS.slice(0, PM_GUEST_LEVELS.indexOf(access.needs) + 1);
    const held = new Set<string>([...levels.flatMap((l) => KEYS_OF_LEVEL[l]), ...(access.also ?? [])]);
    return Object.fromEntries(
        Object.entries(PM_PERMISSION_SCHEMA).map(([domain, actions]) => [domain, Object.fromEntries((actions as readonly string[]).map((a) => [a, held.has(`${domain}.${a}`)]))]),
    ) as unknown as PmPermissionSet;
}
