import { createHash } from 'node:crypto';

/**
 * What the module's screens ask the server for in a browser: the measure of a screen is worth
 * nothing when it asks for something else. Recorded from the built app on 31 December 2026
 * with a browser, page by page.
 *
 * A screen is a page, where opening it is one, and then its moments one after another. The
 * requests of a moment go out side by side. A request is a list of reads that travel together
 * (`GET pm/together`; `src/lib/modules/pm/contract/reads-together.ts` says which may), one
 * read by itself, or a `POST` for a token. `tests/unit/pm/load-scripts.test.ts` holds each
 * request to that contract.
 */
const OPEN = 'BACKLOG,UNSTARTED,STARTED';
const listOf = (filters) => `work-items?${new URLSearchParams({ ...filters, limit: '50' })}`;

/** The screens over what `findWorld` found: `projectId`, `projectKey`, `boardStateIds`, `itemId`, `itemProjectId`, `pageId`, `pageProjectId`, `userId`. */
export function screensOf(of) {
    const mine = (filters) => `work-items?${new URLSearchParams({ stateCategory: OPEN, ...filters, limit: '25' })}`;
    const item = `work-items/${of.itemId}`;
    const page = `pages/${of.pageId}`;
    return {
        'my-work': {
            page: '',
            moments: [
                [
                    [
                        'time-entries/timer',
                        'members',
                        mine({ agentAsks: 'me', order: 'asked' }),
                        ...[{ reviewerId: 'me' }, { assigneeId: of.userId }, { waitingOnId: 'me' }, { createdById: of.userId }, { watching: 'me' }, { assigneeId: of.userId, due: 'soon' }].map((filters) => mine({ ...filters, order: 'manual' })),
                        'delegates/in-use',
                    ],
                    'workload?weeks=2&userId=me',
                ],
            ],
        },
        'board-load': {
            page: `/projects/${of.projectKey}?view=board`,
            moments: [
                [
                    `analytics/forecast?projectId=${of.projectId}&record=0`,
                    [`intake/requests/count?projectId=${of.projectId}`, `views?projectId=${of.projectId}`, ...of.boardStateIds.map((stateId) => listOf({ projectId: of.projectId, stateId, order: 'manual' }))],
                ],
                [['members', 'delegates/in-use']],
            ],
        },
        'detail-sheet': {
            moments: [
                [[item, 'members'], { post: `${item}/presence-token` }],
                [
                    [...['ancestry', 'delegate', 'recurrence', 'attachments', 'review', 'checklist-records', 'time', 'watchers'].map((part) => `${item}/${part}`), `projects/${of.itemProjectId}/custom-fields`, `projects/${of.itemProjectId}/type-fields`],
                    'time-entries/timer',
                    'delegates',
                ],
            ],
        },
        'page-open': {
            page: `/pages/${of.pageId}`,
            moments: [[[`${page}/attachments`, `${page}/comments`], `${page}/watch`, `pages?projectId=${of.pageProjectId}&parentId=${of.pageId}`, page, { post: `${page}/collaboration-token` }], ['members']],
        },
    };
}

/** The address of a request below a workspace's `/api/t/<slug>/pm`. */
export const addressOf = (request) => (Array.isArray(request) ? `/together?${request.map((read) => `read=${encodeURIComponent(read)}`).join('&')}` : `/${request.post ?? request}`);

/**
 * How Next's router asks for a page opened from inside the app: the answer is what changes on
 * the screen, not the whole document. The headers say where the person comes from, here another
 * page of the module, in the form this version of Next writes it. `_rsc` is Next's digest of
 * those headers (`computeCacheBustingSearchParam`): without it the server answers with a
 * redirect, which the load counts as no answer.
 */
export function fromInside(slug) {
    const within = (segment, below) => [segment, { children: below }, null, null, 0];
    const from = ['', { children: within('t', within(['tenantSlug', slug, 'd', null], within('(app)', within('pm', within('time', ['__PAGE__', {}, null, null, 0]))))) }, null, null, 16];
    const tree = encodeURIComponent(JSON.stringify(from));
    const url = `/t/${slug}/pm/time`;
    const digest = createHash('sha256').update(`0,0,${tree},${url}`).digest().subarray(0, 12).toString('base64url');
    return { search: `_rsc=${digest}`, headers: { rsc: '1', 'next-router-state-tree': tree, 'next-url': url, accept: '*/*' } };
}
