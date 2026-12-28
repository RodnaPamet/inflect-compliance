/**
 * Every route and every page of the Islestone module is open or closed to a guest BY
 * NAME (module map, 8.4f; the plan's 4.4 and 4.7).
 *
 * A guest is a person of another company. What they may open is one list,
 * `src/lib/modules/pm/contract/guest-routes.ts`, which the edge, the server and the
 * pages' frame read. A new route is closed to them whatever this file says; this file
 * makes somebody DECIDE it: a route or page of the module that is on neither list fails
 * here, and so does an entry of either that is no route any more.
 *
 * To open one: put it on the contract's list with the level it asks, then read what it
 * answers as somebody of another company would (other projects' names, email addresses,
 * what the workspace does with the item), and give it a row in
 * `tests/integration/pm-guest-in-one-project.test.ts`. To keep it closed: name it here.
 *
 * That everything OUTSIDE the module refuses is held by path, over the whole
 * application, in `tests/unit/project-guest-edge-allowlist.test.ts` and
 * `tests/unit/client-confinement-every-route.test.ts`.
 */
import { readFileSync } from 'fs';

import { PM_GUEST_API, PM_GUEST_LEVELS, PM_GUEST_MENU, PM_GUEST_PAGES, PM_GUEST_WORDS_BESIDE_IDS, pmGuestAccessTo, pmGuestHome, pmGuestLevelsFrom, pmGuestPermissions } from '@/lib/modules/pm/contract/guest-routes';
import { PM_PERMISSION_SCHEMA } from '@/lib/modules/pm/contract/roles';

import { repoFiles, repoRelative } from '../helpers/repo-files';
import { codeOf } from '../helpers/source-blocks';

const API_UNDER = 'src/app/api/t/[tenantSlug]/pm';
const PAGES_UNDER = 'src/app/t/[tenantSlug]/(app)/pm';

/** The module's API routes a guest may not call: `<folder> <methods>`, and why. */
const CLOSED_API: ReadonlyArray<{ why: string; routes: readonly string[] }> = [
    {
        why: 'analytics, dashboards, goals, the roadmap and workload: of the workspace and its people',
        routes: [
            'analytics/counts GET',
            'analytics/durations GET',
            'analytics/flow GET',
            'analytics/forecast GET',
            'analytics/throughput GET',
            'analytics/waiting GET',
            'cycles/[cycleId]/burn-up GET',
            'cycles/[cycleId] DELETE GET PATCH',
            'cycles GET POST',
            'dashboards/[dashboardId] DELETE GET PATCH',
            'dashboards/[dashboardId]/widgets PUT',
            'dashboards GET POST',
            'goals/[goalId]/archive POST',
            'goals/[goalId]/health PUT',
            'goals/[goalId]/restore POST',
            'goals/[goalId] DELETE GET PATCH',
            'goals GET POST',
            'initiatives/[initiativeId]/archive POST',
            'initiatives/[initiativeId]/health PUT',
            'initiatives/[initiativeId]/restore POST',
            'initiatives/[initiativeId] DELETE GET PATCH',
            'initiatives GET POST',
            'members/[userId]/billable-rates PUT',
            'members/[userId]/capacity/[capacityId] DELETE',
            'members/[userId]/capacity GET PUT',
            'projects/[projectId]/initiative PUT',
            'projects/[projectId]/milestones/[milestoneId]/why-late GET',
            'projects/[projectId]/status GET',
            'roadmap GET',
            'teams/[teamId]/cycle-schedule GET PUT',
            'work-items/[workItemId]/cycle PUT',
            'work-items/[workItemId]/goal PUT',
            'work-items/[workItemId]/why-late GET',
            'workload-settings GET PUT',
            'workload/cell GET',
            'workload/members GET',
            'workload GET',
        ],
    },
    {
        why: 'time, rates and time off: other people’s, and the workspace’s money',
        routes: [
            'billable-rates/[rateId] DELETE',
            'billable-rates GET',
            'billable-rates/workspace PUT',
            'projects/[projectId]/billable-default PUT',
            'projects/[projectId]/billable-rates PUT',
            'time-entries/[timeEntryId] DELETE PATCH',
            'time-entries GET POST',
            'time-entries/timer GET POST',
            'time-entries/timer/stop POST',
            'time-off/days/remove POST',
            'time-off/days PUT',
            'time-off GET',
            'time-settings GET PUT',
            'time-totals/export GET',
            'time-totals GET',
            'timesheets/[timesheetId]/approve POST',
            'timesheets/[timesheetId]/reopen POST',
            'timesheets/[timesheetId]/return POST',
            'timesheets/[timesheetId] GET',
            'timesheets/[timesheetId]/withdraw POST',
            'timesheets GET POST',
            'timesheets/week GET',
            'work-items/[workItemId]/time GET',
        ],
    },
    {
        why: 'rules, webhooks, chat, calendars and imports: what the workspace connects',
        routes: [
            'automation-analytics GET',
            'automation-executions/[executionId] GET PATCH',
            'automation-executions GET',
            'automation-rules/[ruleId]/dry-run POST',
            'automation-rules/[ruleId]/re-trigger POST',
            'automation-rules/[ruleId] DELETE GET PATCH',
            'automation-rules GET POST',
            'automation-settings GET PUT',
            'calendar-sync-settings GET PUT',
            'calendar-sync/connect POST',
            'calendar-sync/connections DELETE GET POST',
            'chat/accounts/[identityId] DELETE',
            'chat/accounts/link POST',
            'chat/accounts GET',
            'chat/channels/[channelId] DELETE',
            'chat/channels GET',
            'chat/connections/[connectionId]/accounts GET',
            'chat/connections/[connectionId] DELETE',
            'chat/connections GET POST',
            'import-sources/[sourceId]/catalogue GET',
            'import-sources/[sourceId] DELETE',
            'import-sources GET POST',
            'imports/[importId]/cancel POST',
            'imports/[importId]/dry-run POST',
            'imports/[importId]/entities GET',
            'imports/[importId]/import POST',
            'imports/[importId]/mapping PUT',
            'imports/[importId]/people GET PUT',
            'imports/[importId]/refused.csv GET',
            'imports/[importId]/resume POST',
            'imports/[importId] GET',
            'imports/[importId]/stop POST',
            'imports/[importId]/undo POST',
            'imports/csv POST',
            'imports GET POST',
            'webhook-deliveries/[deliveryId] GET',
            'webhook-deliveries/[deliveryId]/send-again POST',
            'webhooks/[webhookId]/deliveries GET',
            'webhooks/[webhookId] DELETE GET PATCH',
            'webhooks/[webhookId]/secret POST',
            'webhooks/[webhookId]/send-again POST',
            'webhooks/[webhookId]/test POST',
            'webhooks GET POST',
            'work-items/[workItemId]/imported-changes GET',
        ],
    },
    {
        why: 'agents and suggestions: a guest is told of no agent and hands it nothing',
        routes: [
            'delegates/in-use GET',
            'delegates GET',
            'projects/[projectId]/token-budget GET PUT',
            'suggestions/[proposalId]/approve POST',
            'suggestions/[proposalId]/reject POST',
            'suggestions GET',
            'work-items/[workItemId]/delegate/messages POST',
            'work-items/[workItemId]/delegate/proposals/[proposalId]/approve POST',
            'work-items/[workItemId]/delegate/proposals/[proposalId]/reject POST',
            'work-items/[workItemId]/delegate DELETE GET PUT',
            'work-items/[workItemId]/delegate/stop POST',
        ],
    },
    {
        why: 'exports, public links and the public API, which is a key’s',
        routes: [
            'checklist-records/[recordId]/pdf GET',
            'exports/[exportId]/parts/[part] GET',
            'exports GET POST',
            'pages/[pageId]/canvas/export POST',
            'pages/[pageId]/electrical-pdf GET POST',
            'pages/[pageId]/export GET',
            'pages/[pageId]/public-link DELETE POST',
            'projects/[projectId]/public-link DELETE POST',
            'public-links GET PUT',
            'status-reports/[reportId]/pdf GET',
            'v1/cycles GET',
            'v1/labels GET',
            'v1/members GET',
            'v1/projects/[projectId]/custom-fields GET',
            'v1/projects/[projectId]/milestones GET',
            'v1/projects/[projectId] GET',
            'v1/projects GET',
            'v1/teams/[teamId]/statuses GET',
            'v1/teams GET',
            'v1/work-item-types GET',
            'v1/work-items/[workItemId]/assignee PUT',
            'v1/work-items/[workItemId]/comments/[commentId] DELETE PATCH',
            'v1/work-items/[workItemId]/comments GET POST',
            'v1/work-items/[workItemId]/custom-fields/[fieldId] PUT',
            'v1/work-items/[workItemId]/cycle PUT',
            'v1/work-items/[workItemId]/labels PUT',
            'v1/work-items/[workItemId]/links/[linkId] DELETE',
            'v1/work-items/[workItemId]/links GET POST',
            'v1/work-items/[workItemId]/milestone PUT',
            'v1/work-items/[workItemId]/relations/[relationId] DELETE',
            'v1/work-items/[workItemId]/relations GET POST',
            'v1/work-items/[workItemId]/restore POST',
            'v1/work-items/[workItemId] DELETE GET PATCH',
            'v1/work-items/[workItemId]/waiting-on PUT',
            'v1/work-items GET POST',
            'v1/workspace GET',
        ],
    },
    {
        why: 'settings of the workspace, its teams, types, labels, fields and templates',
        routes: [
            'ai-use GET',
            'electrical-design-settings GET PUT',
            'electrical-equipment/[equipmentId] DELETE GET PATCH',
            'electrical-equipment/import POST',
            'electrical-equipment GET POST',
            'file-settings GET PUT',
            'file-usage GET',
            'firms/[firmId] PATCH',
            'firms/[firmId]/people/[userId] DELETE PUT',
            'firms GET POST',
            'first-steps/close POST',
            'guests GET PUT',
            'labels/[labelId] DELETE PATCH',
            'labels GET POST',
            'project-templates/[templateId] DELETE PATCH',
            'project-templates GET POST',
            'projects/[projectId]/custom-fields/[fieldId]/options/[optionId] DELETE PATCH',
            'projects/[projectId]/custom-fields/[fieldId]/options POST',
            'projects/[projectId]/custom-fields/[fieldId] PATCH',
            'projects/[projectId]/custom-fields POST',
            'projects/[projectId]/item-templates/[templateId] DELETE PATCH',
            'projects/[projectId]/item-templates GET POST',
            'projects/[projectId]/type-fields PUT',
            'sample-project POST',
            'search-index/rebuild POST',
            'teams/[teamId] DELETE GET PATCH',
            'teams/[teamId]/workflow-states/[stateId] DELETE PATCH',
            'teams/[teamId]/workflow-states GET POST',
            'teams/[teamId]/working-calendar/holidays/[holidayId] DELETE',
            'teams/[teamId]/working-calendar/holidays POST',
            'teams/[teamId]/working-calendar DELETE GET PUT',
            'teams GET POST',
            'work-item-types/[typeId]/fields GET PUT',
            'work-item-types/[typeId]/review-steps GET PUT',
            'work-item-types/[typeId] PATCH',
            'work-item-types/question-preset POST',
            'work-item-types GET POST',
            'working-calendar/holidays/[holidayId] DELETE',
            'working-calendar/holidays POST',
            'working-calendar GET PUT',
        ],
    },
    {
        why: 'search and saved views: over the whole workspace, and shared by its people',
        routes: [
            'pages/search GET',
            'search/files GET',
            'search/page-files GET',
            'search/pages GET',
            'search/related GET',
            'search GET',
            'views/[viewId] DELETE GET PATCH',
            'views GET POST',
            'work-items/[workItemId]/related GET',
            'work-items/shown-list GET',
        ],
    },
    {
        why: 'intake and recipient lists: what people of the workspace are sent',
        routes: [
            'intake/blocked-senders/[blockedId] DELETE',
            'intake/blocked-senders/find POST',
            'intake/blocked-senders GET POST',
            'intake/forms/[formId]/requests POST',
            'intake/forms/[formId] GET PATCH',
            'intake/forms GET POST',
            'intake/open-forms GET',
            'intake/projects GET',
            'intake/requests/[requestId]/accept POST',
            'intake/requests/[requestId]/decline POST',
            'intake/requests/[requestId]/merge POST',
            'intake/requests/[requestId]/move POST',
            'intake/requests/[requestId]/reopen POST',
            'intake/requests/[requestId] GET PATCH',
            'intake/requests/[requestId]/similar GET',
            'intake/requests/[requestId]/suggestion POST',
            'intake/requests/[requestId]/suggestion/dismiss POST',
            'intake/requests/[requestId]/snooze POST',
            'intake/requests/count GET',
            'intake/requests GET',
            'projects/[projectId]/intake/email-address POST',
            'projects/[projectId]/intake PUT',
            'projects/[projectId]/recipient-lists/[listId]/archive POST',
            'projects/[projectId]/recipient-lists/[listId]/members PATCH PUT',
            'projects/[projectId]/recipient-lists/[listId] GET PATCH',
            'projects/[projectId]/recipient-lists GET POST',
            'recipient-lists/[listId]/archive POST',
            'recipient-lists/[listId]/members PATCH PUT',
            'recipient-lists/[listId] GET PATCH',
            'recipient-lists GET POST',
        ],
    },
    {
        why: 'who sees a project, and making, changing or deleting one',
        routes: [
            'projects/[projectId]/access/preview POST',
            'projects/[projectId]/access GET PUT',
            'projects/[projectId]/archive POST',
            'projects/[projectId]/checklists/[checklistId]/archive POST',
            'projects/[projectId]/checklists/[checklistId] PUT',
            'projects/[projectId]/checklists GET POST',
            'projects/[projectId]/guest-invites/[inviteId] DELETE',
            'projects/[projectId]/guest-invites POST',
            'projects/[projectId]/guests/[userId]/ends GET',
            'projects/[projectId]/guests/[userId] DELETE PATCH',
            'projects/[projectId]/guests GET',
            'projects/[projectId]/milestones/[milestoneId] DELETE PATCH',
            'projects/[projectId]/milestones POST',
            'projects/[projectId]/people/[userId] DELETE',
            'projects/[projectId]/people POST',
            'projects/[projectId]/restore POST',
            'projects/[projectId] DELETE PATCH',
            'projects/[projectId]/status-report-definitions/[definitionId]/archive POST',
            'projects/[projectId]/status-report-definitions/[definitionId] PUT',
            'projects/[projectId]/status-report-definitions GET POST',
            'projects/[projectId]/status-reports POST',
            'projects/deleted GET',
            'projects POST',
        ],
    },
    {
        why: 'writing pages: the page editor’s own server has no door for a guest',
        routes: [
            'pages/[pageId]/attachments/[attachmentId] DELETE',
            'pages/[pageId]/canvas/work-items POST',
            'pages/[pageId]/collaboration-token POST',
            'pages/[pageId]/comments/[commentId]/attachments/[attachmentId] DELETE',
            'pages/[pageId]/comments/[commentId]/resolution PUT',
            'pages/[pageId]/files/[attachmentId]/allow POST',
            'pages/[pageId]/files/[attachmentId]/recheck POST',
            'pages/[pageId]/move POST',
            'pages/[pageId]/restore POST',
            'pages/[pageId] DELETE PATCH',
            'pages/[pageId]/uploads/[uploadId] DELETE PATCH',
            'pages/[pageId]/uploads POST',
            'pages/[pageId]/versions/[versionId]/restore POST',
            'pages/[pageId]/versions/[versionId] GET',
            'pages/[pageId]/versions GET POST',
            'pages/[pageId]/watch DELETE GET PUT',
            'pages/deleted GET',
            'pages POST',
        ],
    },
    {
        why: 'checklists: a guest reads the records of their projects and fills in none',
        routes: [
            'checklist-records/[recordId]/cancel POST',
            'checklist-records/[recordId]/complete POST',
            'checklist-records/[recordId]/files/[attachmentId]/allow POST',
            'checklist-records/[recordId]/files/[attachmentId]/recheck POST',
            'checklist-records/[recordId]/move-preview GET',
            'checklist-records/[recordId]/move POST',
            'checklist-records/[recordId]/results/[checkId]/attachments/[attachmentId] DELETE',
            'checklist-records/[recordId]/results/[checkId] PUT',
            'checklist-records/[recordId]/results/[checkId]/uploads/[uploadId] DELETE PATCH',
            'checklist-records/[recordId]/results/[checkId]/uploads POST',
            'checklist-records/[recordId] PUT',
            'checklist-records/[recordId]/sign-offs/[sectionId] PUT',
            'checklist-records/[recordId]/sign-offs/[sectionId]/sign POST',
            'checklist-records POST',
            'checklists/[checklistId]/archive POST',
            'checklists/[checklistId] GET PUT',
            'checklists/[checklistId]/versions/[number] GET',
            'checklists/[checklistId]/versions GET',
            'checklists GET POST',
        ],
    },
    {
        why: 'status reports: a guest reads the filed ones',
        routes: [
            'status-reports/[reportId]/correct POST',
            'status-reports/[reportId]/draft-text DELETE GET POST',
            'status-reports/[reportId]/figures POST',
            'status-reports/[reportId]/file POST',
            'status-reports/[reportId] DELETE PUT',
        ],
    },
    {
        why: 'of an item: reviews, watching, labels, moving, repeating, deleting, many at once, and who is looking at it',
        routes: [
            'files/[attachmentId]/allow POST',
            'files/[attachmentId]/recheck POST',
            'work-items/[workItemId]/answer DELETE PUT',
            'work-items/[workItemId]/comments/[commentId]/attachments/[attachmentId] DELETE',
            'work-items/[workItemId]/labels/[labelId] DELETE',
            'work-items/[workItemId]/labels POST PUT',
            'work-items/[workItemId]/move POST',
            'work-items/[workItemId]/presence-token POST',
            'work-items/[workItemId]/recurrence DELETE GET PUT',
            'work-items/[workItemId]/restore POST',
            'work-items/[workItemId]/review GET',
            'work-items/[workItemId]/review/send POST',
            'work-items/[workItemId]/review/steps/[stepId]/respond POST',
            'work-items/[workItemId]/review/steps/[stepId]/reviewers/[userId] DELETE',
            'work-items/[workItemId]/review/steps/[stepId]/reviewers POST',
            'work-items/[workItemId]/review/steps/[stepId]/skip POST',
            'work-items/[workItemId]/review/steps PUT',
            'work-items/[workItemId]/review/withdraw POST',
            'work-items/[workItemId] DELETE',
            'work-items/[workItemId]/watchers/[userId] DELETE POST',
            'work-items/[workItemId]/watchers/recipient-list POST',
            'work-items/[workItemId]/watchers DELETE GET POST',
            'work-items/bulk/assign POST',
            'work-items/bulk/dates POST',
            'work-items/bulk/delete POST',
            'work-items/bulk/due POST',
            'work-items/bulk/state POST',
            'work-items/deleted GET',
        ],
    },
];

/** The pages, by their folder below `pm/`; the empty one is the module’s home. */
const CLOSED_PAGES: ReadonlyArray<{ why: string; pages: readonly string[] }> = [
    {
        why: 'the module’s home, search, views and accounts elsewhere: of the workspace and its people (a guest’s first page is their projects)',
        pages: [
            '',
            'views',
            'search',
            'inbox/linked-accounts',
            'intake',
            'forms',
            'forms/[formId]',
        ],
    },
    {
        why: 'analytics, cycles, the roadmap, workload and time: closed to a guest',
        pages: [
            'cycles',
            'cycles/[cycleId]',
            'roadmap',
            'roadmap/goals',
            'roadmap/goals/[goalId]',
            'roadmap/initiatives',
            'roadmap/initiatives/[initiativeId]',
            'workload',
            'time',
            'time/timesheets',
            'time/totals',
            'analytics',
            'analytics/dashboards/[dashboardId]',
        ],
    },
    {
        why: 'automations',
        pages: [
            'automations',
            'automations/executions',
            'automations/analytics',
        ],
    },
    {
        why: 'the workspace’s pages and checklists, versions and printing',
        pages: [
            'checklists',
            'checklists/[checklistId]',
            'checklists/records',
            'checklists/new',
            'pages',
            'pages/[pageId]/print',
            'pages/[pageId]/versions',
        ],
    },
    {
        why: 'of a project: its people, status, intake, recipient lists and checklists’ own texts',
        pages: [
            'projects/[projectKey]/checklists',
            'projects/[projectKey]/checklists/new',
            'projects/[projectKey]/status',
            'projects/[projectKey]/recipient-lists',
            'projects/[projectKey]/intake',
            'projects/[projectKey]/people',
        ],
    },
];

const METHOD = /export\s+(?:const|(?:async\s+)?function)\s+(GET|POST|PUT|PATCH|DELETE)\b/g;

const routes = repoFiles({ under: API_UNDER, extensions: ['route.ts'] })
    .map((abs) => ({ folder: repoRelative(abs).slice(API_UNDER.length + 1, -'/route.ts'.length), code: codeOf(readFileSync(abs, 'utf8')) }))
    .map(({ folder, code }) => ({ folder, code, methods: [...new Set([...code.matchAll(METHOD)].map((m) => m[1]!))].sort() }));
const pages = repoFiles({ under: PAGES_UNDER, extensions: ['page.tsx'] })
    .map((abs) => repoRelative(abs).slice(PAGES_UNDER.length + 1, -'page.tsx'.length).replace(/\/$/, ''))
    .sort();

const asked = (folder: string, methods: readonly string[]) => methods.map((m) => `${folder} ${m}`);
const onDisk = routes.flatMap((r) => asked(r.folder, r.methods)).sort();
const open = Object.entries(PM_GUEST_API).flatMap(([folder, methods]) => asked(folder, Object.keys(methods))).sort();
const closed = CLOSED_API.flatMap(({ routes: names }) =>
    names.flatMap((line) => {
        const [folder, ...methods] = line.split(' ');
        return asked(folder!, methods);
    }),
).sort();
const closedPages = CLOSED_PAGES.flatMap((g) => g.pages).sort();

/** The parts of `a` that are not in `b`. */
const but = (a: readonly string[], b: readonly string[]) => a.filter((x) => !b.includes(x));

/** A folder's path as a browser asks for it: each parameter a plain id. */
const asPath = (root: string, folder: string) => `${root}${folder.replace(/\[([^\]]+)\]/g, '$1-1')}`;
const ofApi = (folder: string) => asPath('/api/t/[slug]/pm/', folder);
const ofPage = (folder: string) => asPath('/t/[slug]/pm/', folder).replace(/\/$/, '');

describe('the module’s routes', () => {
    it('are all found', () => {
        expect(routes.length).toBeGreaterThan(300);
        expect(pages.length).toBeGreaterThan(40);
        expect(routes.filter((r) => r.methods.length === 0).map((r) => r.folder)).toEqual([]);
    });

    it('are each open to a guest, or closed here by name: a new one is a decision', () => {
        expect({ decide: but(onDisk, [...open, ...closed]) }).toEqual({ decide: [] });
    });

    it('are on one list only, once, and every entry is a route', () => {
        expect(open.filter((r) => closed.includes(r))).toEqual([]);
        expect(closed.filter((r, i) => closed.indexOf(r) !== i)).toEqual([]);
        expect({ gone: [...but(open, onDisk), ...but(closed, onDisk)] }).toEqual({ gone: [] });
    });

    it('answer as the lists say: the edge’s own question, asked of every one', () => {
        const passes = routes.flatMap(({ folder, methods }) => methods.filter((m) => pmGuestAccessTo(ofApi(folder), m) !== null).map((m) => `${folder} ${m}`));
        expect(passes.sort()).toEqual(open);
    });

    it('hand their request to the server’s gate where they are open, or it could not say what was asked and would refuse', () => {
        const without = routes
            .filter((r) => PM_GUEST_API[r.folder])
            .filter((r) => !/\brequirePermission\b/.test(r.code) && !/\bgetTenantCtx\(\s*(?:await\s+)?\w+,\s*_?req\b/.test(r.code))
            .map((r) => r.folder);
        expect(without).toEqual([]);
    });
});

describe('the module’s pages', () => {
    it('are each open to a guest, or closed here by name: a new one is a decision', () => {
        expect({ decide: but(pages, [...Object.keys(PM_GUEST_PAGES), ...closedPages]) }).toEqual({ decide: [] });
    });

    it('are on one list only, and every entry is a page', () => {
        expect(closedPages.filter((p) => p in PM_GUEST_PAGES)).toEqual([]);
        expect({ gone: [...but(Object.keys(PM_GUEST_PAGES), pages), ...but(closedPages, pages)] }).toEqual({ gone: [] });
    });

    it('answer as the lists say, are read only, and are never asked for a write', () => {
        expect(pages.filter((p) => pmGuestAccessTo(ofPage(p), 'GET') !== null)).toEqual(Object.keys(PM_GUEST_PAGES).sort());
        expect(Object.values(PM_GUEST_PAGES).filter((a) => a.needs !== 'READ')).toEqual([]);
        expect(pages.filter((p) => pmGuestAccessTo(ofPage(p), 'POST') !== null)).toEqual([]);
    });

    it('hold every page of the menu of their frame, and the list what counts the unread of one', () => {
        expect(PM_GUEST_MENU.length).toBeGreaterThan(0);
        for (const { page, unread } of PM_GUEST_MENU) {
            expect({ page, open: page in PM_GUEST_PAGES }).toEqual({ page, open: true });
            if (unread !== undefined) expect({ unread, open: PM_GUEST_API[unread]?.GET !== undefined }).toEqual({ unread, open: true });
        }
    });

    it('stand each under one tab of that menu, so that a page never leaves a guest without a place', () => {
        const tabsOf = (folder: string) => PM_GUEST_MENU.filter(({ page, holds = [] }) => [page, ...holds].some((held) => folder === held || folder.startsWith(`${held}/`))).map(({ page }) => page);
        for (const folder of Object.keys(PM_GUEST_PAGES)) expect({ folder, tabs: tabsOf(folder).length }).toEqual({ folder, tabs: 1 });
    });

    it('hold the page a guest is sent to: a refusal never leads to another', () => {
        expect(pmGuestAccessTo(pmGuestHome('[slug]'), 'GET')).not.toBeNull();
    });
});

describe('the way a path is read', () => {
    it('knows every folder that stands beside a parameter, so that none is taken for an id', () => {
        const beside = (folders: readonly string[]) => {
            const children = new Map<string, Set<string>>();
            for (const folder of folders) {
                const parts = folder.split('/');
                parts.forEach((part, i) => {
                    const parent = parts.slice(0, i).join('/');
                    children.set(parent, (children.get(parent) ?? new Set()).add(part));
                });
            }
            return [...children.values()].flatMap((names) => ([...names].some((n) => n.startsWith('[')) ? [...names].filter((n) => !n.startsWith('[')) : []));
        };
        const words = new Set([...beside(routes.map((r) => r.folder)), ...beside(pages)]);
        expect([...PM_GUEST_WORDS_BESIDE_IDS].sort()).toEqual([...words].sort());
    });

    it.each([
        ['a folder of the module’s own where an id is asked', '/api/t/[slug]/pm/work-items/deleted'],
        ['one level more', '/api/t/[slug]/pm/work-items/i-1/activity/more'],
        ['another module', '/api/t/[slug]/crm/projects'],
        ['another folder that ends alike', '/api/t/[slug]/pm-x/projects'],
        ['the module itself', '/api/t/[slug]/pm'],
        ['an empty id', '/api/t/[slug]/pm/work-items//comments'],
        ['no path', null],
    ])('is closed to %s', (_what, path) => {
        for (const method of ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']) expect(pmGuestAccessTo(path, method)).toBeNull();
    });

    it('reads HEAD as GET, and refuses a method it does not know', () => {
        expect(pmGuestAccessTo('/api/t/[slug]/pm/projects', 'HEAD')).toEqual(pmGuestAccessTo('/api/t/[slug]/pm/projects', 'GET'));
        for (const method of ['OPTIONS', 'TRACE', '', null, undefined, 'constructor']) expect(pmGuestAccessTo('/api/t/[slug]/pm/projects', method)).toBeNull();
    });
});

describe('the levels', () => {
    it('each hold what the one before holds, and are what a project must give at least', () => {
        expect(PM_GUEST_LEVELS.map((l) => pmGuestLevelsFrom(l))).toEqual([['READ', 'COMMENT', 'CONTRIBUTE'], ['COMMENT', 'CONTRIBUTE'], ['CONTRIBUTE']]);
    });

    /** What a guest is given nothing of, whatever a request asks (the plan's 4.4). */
    const NEVER = ['pm_cycles', 'pm_goals', 'pm_time', 'pm_workload', 'pm_views', 'pm_intake', 'pm_automations', 'pm_integrations', 'pm_admin'] as const;

    it('name domains the module has', () => {
        expect(but(NEVER, Object.keys(PM_PERMISSION_SCHEMA))).toEqual([]);
    });

    it('open to no request a key of what a guest gets nothing of, nor one that deletes or manages', () => {
        const every = [...Object.values(PM_GUEST_API).flatMap((m) => Object.values(m)), ...Object.values(PM_GUEST_PAGES)];
        for (const access of every) {
            const keys = pmGuestPermissions(access) as unknown as Record<string, Record<string, boolean>>;
            for (const domain of NEVER) expect({ domain, held: Object.keys(keys[domain]!).filter((a) => keys[domain]![a]) }).toEqual({ domain, held: [] });
            const held = Object.entries(keys).flatMap(([d, actions]) => Object.entries(actions).filter(([, on]) => on).map(([a]) => `${d}.${a}`));
            expect(held.filter((k) => /delete|manage|archive|delegate|export|approve/.test(k))).toEqual([]);
        }
    });

    /** What a guest marks or chooses about themselves alone, whatever their level (8.4g): it changes nothing of a project. */
    const THEIR_OWN = ['inbox/mark-all-read POST', 'inbox/[notificationId] PATCH', 'notification-preferences PUT'];

    it('open to a reading request no key that writes', () => {
        for (const [folder, methods] of Object.entries(PM_GUEST_API)) {
            for (const [method, access] of Object.entries(methods)) expect({ folder, method, reads: access!.needs === 'READ' }).toEqual({ folder, method, reads: method === 'GET' || THEIR_OWN.includes(`${folder} ${method}`) });
        }
        const read = pmGuestPermissions({ needs: 'READ' }) as unknown as Record<string, Record<string, boolean>>;
        expect(Object.entries(read).flatMap(([, actions]) => Object.entries(actions).filter(([a, on]) => on && a !== 'view'))).toEqual([]);
    });
});
