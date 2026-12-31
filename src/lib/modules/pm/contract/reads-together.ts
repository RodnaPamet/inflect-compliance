/**
 * The reads of a screen that may travel in one request (`GET pm/together`; load, H8).
 *
 * A work item's page asks for the item, its comments, its links and a dozen more. Each as
 * a request of its own asks the same questions about the same person first, and spends one
 * of the 120 reads a person has in a minute. Listed here is what a screen opens with and
 * what answers in a few statements, by the folder below `/api/t/[tenantSlug]/pm/`. What
 * counts, searches or exports is left out, so that nothing quick waits for it.
 *
 * Shared by the browser, which gathers (`src/lib/pm/reads-together.ts`), and the route,
 * whose table of readers has to name exactly these.
 */
import { PM_GUEST_WORDS_BESIDE_IDS } from './guest-routes';

export const READS_TOGETHER = [
    'work-items',
    'work-items/refs',
    'work-items/by-key/[key]',
    'work-items/[workItemId]',
    'work-items/[workItemId]/activity',
    'work-items/[workItemId]/ancestry',
    'work-items/[workItemId]/attachments',
    'work-items/[workItemId]/checklist-records',
    'work-items/[workItemId]/comments',
    'work-items/[workItemId]/delegate',
    'work-items/[workItemId]/links',
    'work-items/[workItemId]/pages',
    'work-items/[workItemId]/recurrence',
    'work-items/[workItemId]/relations',
    'work-items/[workItemId]/review',
    'work-items/[workItemId]/sub-items',
    'work-items/[workItemId]/time',
    'work-items/[workItemId]/watchers',
    'projects',
    'projects/[projectId]',
    'projects/[projectId]/custom-fields',
    'projects/[projectId]/item-templates',
    'projects/[projectId]/milestones',
    'projects/[projectId]/recipient-lists',
    'projects/[projectId]/type-fields',
    'pages',
    'pages/[pageId]',
    'pages/[pageId]/attachments',
    'pages/[pageId]/comments',
    'pages/[pageId]/mentions',
    'pages/[pageId]/watch',
    'cycles',
    'delegates',
    'delegates/in-use',
    'inbox',
    'inbox/unread-count',
    'intake/requests/count',
    'labels',
    'members',
    'teams',
    'time-entries/timer',
    'views',
    'work-item-types',
    'workload',
] as const;

export type ReadTogether = (typeof READS_TOGETHER)[number];

/** The most reads one request carries. */
export const READS_TOGETHER_MAX = 24;
/** The longest address one request makes: proxies cut one off at 8,000 characters. */
export const READS_TOGETHER_ADDRESS_MAX = 6_000;
/** The parameter that names a read: its path below `pm/` with its own query. */
export const READS_TOGETHER_PARAM = 'read';

/** One read's answer as its own route gave it, or `null` where this server does not know the read. */
export type AnswerTogether = { status: number; body: unknown } | null;
export interface AnswersTogether {
    answers: AnswerTogether[];
}

/** An id or a key as the module writes them. Anything else goes by itself, through Next's own reading of an address. */
const PLAIN_SEGMENT = /^[A-Za-z0-9_-]{1,100}$/;

const FOLDERS = READS_TOGETHER.map((read) => ({ read, folders: read.split('/') }));

/** Which listed read a path below `pm/` is, with the parameters of its folder; `null` for any other. */
export function readTogetherOf(path: string): { read: ReadTogether; params: Record<string, string> } | null {
    const at = path.split('/');
    if (!at.every((segment) => PLAIN_SEGMENT.test(segment))) return null;
    for (const { read, folders } of FOLDERS) {
        if (folders.length !== at.length) continue;
        const params: Record<string, string> = {};
        const fits = folders.every((folder, i) => {
            const segment = at[i]!;
            if (!folder.startsWith('[')) return segment === folder;
            params[folder.slice(1, -1)] = segment;
            return !PM_GUEST_WORDS_BESIDE_IDS.has(segment);
        });
        if (fits) return { read, params };
    }
    return null;
}
