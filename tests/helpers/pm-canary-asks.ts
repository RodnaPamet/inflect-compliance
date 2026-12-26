/**
 * WHAT THE CANARY ASKS of the PM module's reads, and what each may answer
 * (Islestone module 8.4a). The routes themselves come from the permission table
 * (`pm-permission-table.ts`), so a new GET is asked without a line here; this file
 * holds the words to ask a search or a filter with, and three exact lists: the
 * answers that hold nothing of a project, the ones that name a record by its id on
 * purpose, and the leaks that wait for the part that mends them.
 *
 * It is PURE.
 */
import type { ChangeNotice, ChangeNoticeKind } from '@/lib/pm/live/notice-schema';

import type { CanaryIds } from './pm-canary-world';

const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
const monday = (offset: number) => day(offset - ((new Date(Date.now() + offset * 86_400_000).getUTCDay() + 6) % 7));

/** What to ask a list or a search with: `m` the ids of the project asked about, `s` the workspace's, `word` what its records say. */
export type QueriesOf = (m: CanaryIds, s: CanaryIds, word: string) => readonly string[];

const window = `from=${day(-40)}&to=${day(40)}`;
const everythingAndOf: QueriesOf = (m) => ['', `projectId=${m.projectId}`];
const byWord: QueriesOf = (_m, _s, word) => [`q=${word}`];
/** A file's bytes answer to a token its record handed out; this is nobody's. */
const withToken: QueriesOf = () => ['token=made-up'];
const figures: QueriesOf = (m) => [window, `${window}&projectId=${m.projectId}`];

export const QUERIES: Readonly<Record<string, QueriesOf>> = {
    'analytics/counts': figures,
    'analytics/durations': figures,
    'analytics/flow': figures,
    'analytics/forecast': (m) => ['', `projectId=${m.projectId}`, `historyProjectIds=${m.projectId}`],
    'analytics/throughput': figures,
    'analytics/waiting': figures,
    'automation-executions': (m) => ['', `ruleId=${m.ruleId}`],
    'automation-rules': everythingAndOf,
    'calendar-sync/connections': () => ['provider=GOOGLE'],
    'checklist-records': (m) => ['', `projectId=${m.projectId}`, `checklistId=${m.checklistId}`],
    'checklist-records/[recordId]/files/[attachmentId]/content': withToken,
    'checklist-records/[recordId]/move-preview': () => ['to=2'],
    checklists: everythingAndOf,
    cycles: (_m, s) => ['', `teamId=${s.teamId}`],
    'files/[attachmentId]/content': withToken,
    'imports/[importId]/entities': () => ['outcome=REFUSED'],
    inbox: () => ['view=unread', 'view=all'],
    'intake/forms': everythingAndOf,
    'intake/requests': everythingAndOf,
    members: everythingAndOf,
    pages: (m) => ['scope=workspace', `projectId=${m.projectId}`],
    'pages/[pageId]/export': () => ['format=md'],
    'pages/[pageId]/files/[attachmentId]/content': withToken,
    'pages/deleted': (m) => ['scope=workspace', `projectId=${m.projectId}`],
    'pages/refs': (m, s) => [`ids=${m.pageId},${s.workspacePageId}`],
    'pages/search': (m, _s, word) => [`q=${word}`, `q=${word}&projectId=${m.projectId}`],
    'projects/[projectId]/status': () => [`from=${day(-20)}&to=${day(0)}`],
    projects: () => ['', 'includeArchived=true'],
    'recipient-lists': (m) => ['', `projectId=${m.projectId}`, `projectId=${m.projectId}&usable=1`],
    search: byWord,
    'search/files': byWord,
    'search/page-files': byWord,
    'search/pages': byWord,
    'search/related': byWord,
    suggestions: (m) => [`ids=${m.workItemId},${m.waitsId}`],
    'time-entries': () => [`week=${monday(-7)}`],
    'time-off': () => [window],
    'time-totals': () => ['project', 'person', 'item', 'week'].map((by) => `${window}&groupBy=${by}`),
    'time-totals/export': (m) => [window, `${window}&projectId=${m.projectId}`],
    'timesheets/week': (_m, s) => [`week=${monday(-7)}`, `week=${monday(-7)}&userId=${s.memberId}`],
    views: everythingAndOf,
    'work-items': (m, s, word) => ['', `q=${word}`, `projectId=${m.projectId}`, `cycleId=${s.cycleId}`, `goalId=${s.goalId}`, `parentId=${m.workItemId}`, `milestoneId=${m.milestoneId}`],
    'work-items/calendar': () => [`from=${day(-20)}&to=${day(20)}`],
    'work-items/refs': (m) => [`ids=${m.workItemId},${m.waitsId}`],
    'work-items/rows': (m) => [`ids=${m.workItemId},${m.waitsId}`],
    'work-items/shown-list': (_m, _s, word) => [`address=${encodeURIComponent(`/pm/projects/${word.toUpperCase()}`)}`, `address=${encodeURIComponent('/pm/work-items')}`],
    'work-items/timeline': everythingAndOf,
    workload: everythingAndOf,
    'workload/cell': (_m, s) => [`userId=${s.memberId}&week=${monday(0)}`],
    'v1/work-items': everythingAndOf,
};

const SETTINGS = "The workspace's own settings.";
const OF_A_TEAM = "A team's own.";
const PEOPLE = 'People of the workspace, by name.';
const REGISTER = "The workspace's own register.";
const BYTES = "A file's bytes, for a token that only the file's own record hands out: a made-up one is refused to everybody.";
const FIGURES = 'Numbers and dates, which `NUMBERS` compares.';
const OF_ALL = "The workspace's own by name, with counts of the items its reader sees, which `NUMBERS` compares.";

/** Reads that say nothing of a project's records to anybody, with what they do say. One that starts to speak fails here. */
export const SAYS_NOTHING: Readonly<Record<string, string>> = {
    access: "The caller's own keys.",
    'change-notices': 'A stream: what it carries is asked notice by notice (`NOTICES`).',
    'inbox/unread-count': 'A number, of the same rows as the Inbox.',
    'notification-preferences': "The caller's own choices.",
    'import-sources': 'The address of a tracker and what it is called.',
    'import-sources/[sourceId]/catalogue': "Read from the other service, not from the module.",
    'electrical-design-settings': SETTINGS,
    'file-settings': SETTINGS,
    'file-usage': SETTINGS,
    'automation-settings': SETTINGS,
    'calendar-sync-settings': SETTINGS,
    'time-settings': SETTINGS,
    'workload-settings': SETTINGS,
    'working-calendar': SETTINGS,
    'analytics/counts': FIGURES,
    'analytics/flow': FIGURES,
    'analytics/throughput': FIGURES,
    'work-items/shown-list': FIGURES,
    dashboards: 'The names of dashboards. What one shows is each reader\'s, and its filter is a known leak.',
    'checklist-records/[recordId]/files/[attachmentId]/content': BYTES,
    'files/[attachmentId]/content': BYTES,
    'pages/[pageId]/files/[attachmentId]/content': BYTES,
    cycles: OF_ALL,
    'cycles/[cycleId]': OF_ALL,
    'cycles/[cycleId]/burn-up': FIGURES,
    'teams/[teamId]/cycle-schedule': OF_A_TEAM,
    teams: OF_A_TEAM,
    'teams/[teamId]': OF_A_TEAM,
    'teams/[teamId]/workflow-states': OF_A_TEAM,
    'teams/[teamId]/working-calendar': OF_A_TEAM,
    goals: OF_ALL,
    'goals/[goalId]': OF_ALL,
    initiatives: OF_ALL,
    'chat/channels': REGISTER,
    'chat/connections': REGISTER,
    'chat/connections/[connectionId]/accounts': PEOPLE,
    'chat/accounts': "The caller's own.",
    'calendar-sync/connections': "The caller's own.",
    'electrical-equipment': REGISTER,
    'electrical-equipment/[equipmentId]': REGISTER,
    'project-templates': 'The names of templates (C 12: what one holds was copied out of a project on purpose, and is read by making a project of it).',
    labels: REGISTER,
    'work-item-types': REGISTER,
    'work-item-types/[typeId]/fields': REGISTER,
    'work-item-types/[typeId]/review-steps': REGISTER,
    'recipient-lists/[listId]': "A list of the workspace: a project's own is 404 at this address, to everybody.",
    timesheets: 'Weeks by person, with their hours.',
    'timesheets/week': "A week's standing, for its person and its approver.",
    delegates: 'Agents, by name.',
    'delegates/in-use': 'Agents, by name.',
    members: PEOPLE,
    'workload/members': PEOPLE,
    'members/[userId]/capacity': PEOPLE,
    'time-off': PEOPLE,
    workload: "Hours by person (C 12: an unseen project's hours are left out today; the plan shows them as one unnamed line).",
    'workload/cell': "One person's week, the items of it that the reader sees; the world's items carry no hours.",
    suggestions: 'What an agent proposes for an item; the world proposes a new item and a plan.',
    exports: "The exports there were, by day and in counts, to the module's Owners alone: every other asker is refused.",
    'exports/[exportId]/parts/[part]': "A file of an export, to the module's Owners alone: every other asker is refused, and the world has made none.",
    'v1/cycles': OF_ALL,
    'v1/labels': REGISTER,
    'v1/members': PEOPLE,
    'v1/teams': OF_A_TEAM,
    'v1/teams/[teamId]/statuses': OF_A_TEAM,
    'v1/work-item-types': REGISTER,
};

/**
 * Reads of numbers, with the number to compare. The two projects are built alike, so
 * whoever sees both counts twice what somebody shut out of one counts.
 */
export const NUMBERS: ReadonlyArray<readonly [route: string, at: (s: CanaryIds) => string, number: (body: never) => number]> = [
    ['analytics/counts', () => `analytics/counts?${window}`, (b: { open: number }) => b.open],
    ['analytics/counts', () => `analytics/counts?${window}`, (b: { createdInWindow: number }) => b.createdInWindow],
    ['analytics/flow', () => `analytics/flow?${window}`, (b: { days: Array<{ started: number }> }) => b.days.at(-1)!.started],
    ['analytics/throughput', () => `analytics/throughput?${window}`, (b: { total: number }) => b.total],
    ['analytics/forecast', () => 'analytics/forecast', (b: { remaining: number }) => b.remaining],
    ['work-items/shown-list', () => `work-items/shown-list?address=${encodeURIComponent('/pm/work-items')}`, (b: { count: number }) => b.count],
    ['cycles', () => 'cycles', (b: Array<{ counts: { scope: number } }>) => b[0]!.counts.scope],
    ['cycles/[cycleId]', (s) => `cycles/${s.cycleId}`, (b: { counts: { scope: number } }) => b.counts.scope],
    ['cycles/[cycleId]/burn-up', (s) => `cycles/${s.cycleId}/burn-up`, (b: { points: Array<{ scope: number }> }) => b.points.at(-1)!.scope],
    ['goals', () => 'goals', (b: { goals: Array<{ progress: { scope: number } }> }) => b.goals[0]!.progress.scope],
    ['goals/[goalId]', (s) => `goals/${s.goalId}`, (b: { goal: { progress: { scope: number } } }) => b.goal.progress.scope],
    ['initiatives', () => 'initiatives', (b: { initiatives: Array<{ progress: { scope: number } }> }) => b.initiatives[0]!.progress.scope],
    ['initiatives/[initiativeId]', (s) => `initiatives/${s.initiativeId}`, (b: { initiative: { progress: { scope: number } } }) => b.initiative.progress.scope],
];

/** Reads that name a record by its id alone, and say that it is hidden: settled answers, not leaks (`WorkItemRelationRepository`). */
export const ONLY_THE_ID: Readonly<Record<string, string>> = {
    'work-items/[workItemId]/relations': 'The other end of a relation, `{ id, hidden: true }`: a person sees that something blocks their item, and can take the link away.',
    'v1/work-items/[workItemId]/relations': 'The same answer, in the public API.',
    'work-items/[workItemId]/activity': 'That a relation was added or taken away, by the id of its other end.',
};

export interface KnownLeak {
    /** The part that mends it. */
    readonly until: '8.4b' | '8.4c';
    /** It says an id and no word: a word from it is a new leak. */
    readonly idsAlone?: true;
    /** One of the project's own records opens by its id; without this, a path that names one is a 404 all the same. */
    readonly opens?: true;
    /** What it shows, and the row of the plan's 4.1 C it is, or `found here`. */
    readonly what: string;
}
const RULES: KnownLeak = { until: '8.4b', what: "Every rule of the workspace and its log, to whoever holds pm_automations.view: C 4 (`automation-rule.ts`, `automation-execution.ts`)." };
const WEBHOOKS: KnownLeak = { until: '8.4b', what: "Every webhook and what it carried, to an Admin: C 5 (`webhook.ts`)." };
const IMPORTS: KnownLeak = { until: '8.4b', what: "The project an import writes to, and the rows of its file, to an Admin: C 6 (`work-import.ts`)." };
const REPORTS: KnownLeak = { until: '8.4b', what: "A filed report of a project one may see names what blocks it from this one, as whoever filed it saw it: C 10." };
const A_FILTER: KnownLeak = { until: '8.4b', idsAlone: true, what: 'A shared filter that names the project, by its id: found here.' };
const TIME: KnownLeak = { until: '8.4b', what: "What was written beside an entry on a hidden item, with the item's and the project's ids: found here (`toData` of `time-entry.ts`). One's own words to oneself, and a week's to whoever approves it." };

/** THE LEAKS THERE ARE, each for the part that mends it. An entry that no longer leaks fails, so the list only shrinks; a leak that is not here fails too. */
export const KNOWN_LEAKS: Readonly<Record<string, KnownLeak>> = {
    inbox: { until: '8.4b', what: "A bell about an intake request, rung before the project closed: C 7. The Inbox asks again for items, pages, records and reports, and not for requests (`inbox.ts`, `visibleOf`)." },
    'automation-analytics': RULES,
    'automation-executions': RULES,
    'automation-executions/[executionId]': { ...RULES, opens: true },
    'automation-rules': RULES,
    'automation-rules/[ruleId]': { ...RULES, opens: true },
    webhooks: WEBHOOKS,
    'webhooks/[webhookId]': { ...WEBHOOKS, opens: true },
    'webhooks/[webhookId]/deliveries': { ...WEBHOOKS, opens: true },
    'webhook-deliveries/[deliveryId]': { ...WEBHOOKS, opens: true },
    imports: IMPORTS,
    'imports/[importId]': { ...IMPORTS, opens: true },
    'imports/[importId]/entities': { ...IMPORTS, opens: true },
    'imports/[importId]/people': { ...IMPORTS, opens: true },
    'imports/[importId]/refused.csv': { ...IMPORTS, opens: true },
    'status-reports/[reportId]': REPORTS,
    'status-reports/[reportId]/pdf': REPORTS,
    'dashboards/[dashboardId]': A_FILTER,
    views: A_FILTER,
    'views/[viewId]': A_FILTER,
    'billable-rates': { until: '8.4b', idsAlone: true, what: "A project's hourly rate, by its id, to an Admin: found here (`billable-rate.ts`)." },
    'time-entries': TIME,
    'time-entries/timer': { ...TIME, idsAlone: true },
    'timesheets/[timesheetId]': TIME,
};

/**
 * Bells rung before the project closed that are asked by their key alone, so the
 * Inbox and the daily digest show them still: C 7, found by the Inbox's own row above.
 * 8.4b marks them done as somebody loses the project, or asks their record again,
 * and empties this.
 */
export const BELLS_THAT_STAY = ['PM_INTAKE_REQUEST_RECEIVED'] as const;

/** What to ask each tool of an agent and of the assistant with (`agent-tools.ts`), by its name. A new tool fails until it is here. */
export const TOOL_ARGS: Readonly<Record<string, (m: CanaryIds, s: CanaryIds, word: string) => ReadonlyArray<Record<string, unknown>>>> = {
    pm_get_setup: () => [{}],
    pm_list_projects: () => [{}, { includeArchived: true }],
    pm_list_milestones: (m) => [{ projectId: m.projectId }],
    pm_list_cycles: () => [{}],
    pm_search: (_m, _s, word) => [{ query: word }],
    pm_find_related: (_m, _s, word) => [{ query: word }],
    pm_list_work_items: (m, _s, word) => [{}, { q: word }, { projectId: m.projectId }, { parentId: m.workItemId }, { milestoneId: m.milestoneId }],
    pm_get_work_item: (m) => [{ workItem: m.workItemId }, { workItem: m.key }, { workItem: m.waitsId }],
    pm_list_work_item_comments: (m) => [{ workItem: m.workItemId }, { workItem: m.key }],
    pm_list_delegated_work: () => [{}],
    pm_get_delegated_work: (m) => [{ sessionId: m.sessionId }],
    pm_report_delegated_work: (m) => [{ sessionId: m.sessionId, kind: 'THOUGHT', text: 'Reading it now.' }],
    pm_get_analytics: (m) => ['counts', 'durations', 'flow', 'throughput'].flatMap((measure) => [{ measure }, { measure, projectId: m.projectId }]),
    pm_get_cycle_progress: (_m, s) => [{ cycleId: s.cycleId }],
    pm_get_forecast: (m) => [{}, { projectId: m.projectId }],
    pm_search_pages: (_m, _s, word) => [{ query: word }],
    pm_get_page: (m) => [{ pageId: m.pageId }, { pageId: m.sketchId }],
    pm_explain_dates: (m) => [{ about: 'work_item', id: m.workItemId }, { about: 'work_item', id: m.key }, { about: 'milestone', id: m.milestoneId }],
    pm_show_list: (_m, _s, word) => [{ leftOut: [] }, { project: [word], leftOut: [] }, { project: [`${word} project`], leftOut: [] }, { milestone: [`${word} milestone`], leftOut: [] }, { words: word, leftOut: [] }],
};

/** Tools that name a record by its id alone, as `ONLY_THE_ID` does. */
export const TOOLS_ONLY_THE_ID: Readonly<Record<string, string>> = {
    pm_get_work_item: 'The other end of a relation, as its route.',
    pm_get_delegated_work: 'The same item, inside the session.',
};

/** Tools that say nothing of a project's records to anybody, with what they do say. */
export const TOOLS_SAY_NOTHING: Readonly<Record<string, string>> = {
    pm_get_setup: "The workspace's teams, statuses, types, labels and people.",
    pm_list_cycles: 'The same cycles as their route, which `NUMBERS` compares.',
    pm_get_cycle_progress: 'The same numbers as its route, which `NUMBERS` compares.',
    pm_find_related: 'It searches by meaning, in an index this world does not build.',
    pm_report_delegated_work: 'That the entry was added.',
};

/**
 * One live notice of each kind about a record of the project given, or null for a
 * kind that is about a person. A new kind does not compile until it is here.
 */
export const NOTICES: Readonly<Record<ChangeNoticeKind, ((m: CanaryIds, s: CanaryIds) => ChangeNotice) | null>> = {
    access: null,
    notification: null,
    page: (m) => ({ kind: 'page', op: 'comments', pageId: m.pageId! }),
    workItem: (m) => ({ kind: 'workItem', op: 'upsert', id: m.workItemId!, projectId: m.projectId!, version: 1 }),
    workItemOrder: (m) => ({ kind: 'workItemOrder', id: m.workItemId!, projectId: m.projectId! }),
    workItemPart: (m) => ({ kind: 'workItemPart', id: m.workItemId!, projectId: m.projectId!, part: 'comments' }),
    resync: (m) => ({ kind: 'resync', projectId: m.projectId! }),
    project: (m) => ({ kind: 'project', op: 'upsert', id: m.projectId!, version: 1 }),
    cycle: (_m, s) => ({ kind: 'cycle', op: 'upsert', id: s.cycleId! }),
    milestone: (m) => ({ kind: 'milestone', op: 'upsert', id: m.milestoneId!, projectId: m.projectId! }),
    savedView: (m) => ({ kind: 'savedView', op: 'upsert', id: m.viewId! }),
    pageTree: (m) => ({ kind: 'pageTree', projectId: m.projectId! }),
    checklist: (m) => ({ kind: 'checklist', op: 'upsert', id: m.checklistId!, projectId: m.projectId! }),
    checklistRecord: (m) => ({ kind: 'checklistRecord', op: 'upsert', id: m.recordId!, projectId: m.projectId!, version: 1 }),
    automationRule: (m) => ({ kind: 'automationRule', id: m.ruleId!, projectId: m.projectId! }),
};

/** Kinds that name no project, so reach whoever may read the kind: an id and no word. */
export const NOTICES_OF_ANY_PROJECT: ReadonlyArray<Extract<ChangeNoticeKind, 'cycle' | 'page' | 'savedView'>> = [
    // C 11: a cycle is its team's, over all its projects.
    'cycle',
    // C 11: 8.4b's page notice carries its project.
    'page',
    // Found here: a shared view of a project. It is 8.4b's with the page's.
    'savedView',
];
