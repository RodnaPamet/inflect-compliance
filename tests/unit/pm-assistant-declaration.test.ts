/**
 * What the PM module declares to the assistant is about the module as it is
 * (Islestone module 6.4a): its pages, its filters, its tools and its keys, with
 * a text in both languages for every name the sheet looks up. A name that no
 * longer exists would show a person a message key, or tell the model of a
 * filter its tool does not take.
 */
import { OFFER_FILE, SHOW_CHART } from '@/app-layer/ai/assistant/answer-attachments';
import { SEARCH_MY_CHATS } from '@/app-layer/ai/assistant/chats-tool';
import { SAVE_MEMORY } from '@/app-layer/ai/assistant/memory-tool';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import en from '../../messages/en.json';
import bg from '../../messages/bg.json';

import { WORK_ITEM_FILTER_KEYS } from '@/components/pm/work-items/filter-defs';
import { ASSISTANT_SENTENCE_CODES } from '@/app-layer/ai/assistant/sentences';
import { MODULE_PROPOSAL_ACTION_ENTRIES } from '@/lib/agentic/module-proposal-catalogue';
import { MCP_MODULE_PERSON_TOOL_NAMES, MCP_MODULE_PROPOSE_TOOL_NAMES, MCP_MODULE_READ_TOOL_NAMES, MCP_OWN_RECORD_TOOL_NAMES, MCP_PROPOSE_TOOL_NAMES, MCP_READ_TOOL_NAMES } from '@/lib/mcp/tool-catalogue';
import { MODULE_ASSISTANTS, moduleAssistantsFor, moduleStartersOn } from '@/lib/modules/assistant';
import type { ModuleAnswerView, ModuleSeenRecord } from '@/lib/modules/assistant-types';
import { holdsDottedKey } from '@/lib/modules/dotted-key';
import { PM_AGENT_TOOLS, PM_PERSON_TOOLS } from '@/lib/modules/pm/agent-tools';
import { PM_ASSISTANT } from '@/lib/modules/pm/assistant';
import { PM_MANIFEST } from '@/lib/modules/pm/manifest';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import { ASSISTANT_PLAN_ITEMS } from '@/lib/pm/plan/in-an-answer';

const LANGUAGES = { en, bg };
const texts = (language: keyof typeof LANGUAGES, at: string): Record<string, string> =>
    at.split('.').reduce<unknown>((o, k) => (o as Record<string, unknown>)[k], LANGUAGES[language]) as Record<string, string>;

const all = (_key: string): boolean => true;
const pm = moduleAssistantsFor(['PM'], all);
const startersOn = (path: string, beside: string | null = null, holds: (key: string) => boolean = all): string[] =>
    (moduleStartersOn(path, beside, pm, holds)?.starters ?? []).map((s) => s.key);

describe('the names it uses are the module\'s own', () => {
    it('every record in the address of a page is one it can name', () => {
        const params = PM_MANIFEST.pages.flatMap((p) => [...p.matchAll(/\[(\w+)\]/g)].map((m) => m[1]!));
        expect(new Set(params)).toEqual(new Set(Object.keys(PM_ASSISTANT.records)));
    });

    it('a filter it renames is a filter of the list, and what it becomes is one its tool takes', () => {
        const list = PM_AGENT_TOOLS.find((t) => t.name === 'pm_list_work_items')!;
        const takes = Object.keys((list.inputSchema as { properties: Record<string, unknown> }).properties);
        for (const [from, to] of Object.entries(PM_ASSISTANT.filterNames)) {
            expect(WORK_ITEM_FILTER_KEYS as readonly string[]).toContain(from);
            expect(takes).toContain(to);
        }
    });

    it('the page of a record is a page of the module, by the reference its address takes', () => {
        const at = { 'work-item': 'pm/work-items/[workItemKey]', project: 'pm/projects/[projectKey]', page: 'pm/pages/[pageId]' };
        expect(Object.keys(PM_ASSISTANT.recordPages).sort()).toEqual(Object.keys(at).sort());
        for (const [kind, page] of Object.entries(at)) {
            expect(PM_MANIFEST.pages).toContain(page);
            expect(`${PM_ASSISTANT.recordPages[kind]}/`).toBe(`/${page.replace(/\[\w+\]$/, '')}`);
        }
    });

    it('every tool its rules name is one of its tools', () => {
        const reads = [...MCP_MODULE_READ_TOOL_NAMES.PM, ...MCP_MODULE_PERSON_TOOL_NAMES.PM];
        const named = (besideCompliance: boolean, holds = all): string[] => PM_ASSISTANT.guidance('m', besideCompliance, holds).join('\n').match(/\b(?:pm|list)_[a-z_]+\b/g) ?? [];
        expect(named(true)).toContain('list_tasks');
        for (const name of named(true)) expect([...MCP_READ_TOOL_NAMES, ...reads]).toContain(name);
        // Without the compliance product (6.4d), of the module's alone.
        expect(named(false).length).toBeGreaterThan(0);
        for (const name of named(false)) expect(reads).toContain(name);
        // Each of them is spoken of, and to nobody who is not offered it (6.4e).
        for (const t of PM_PERSON_TOOLS) {
            const [key] = t.authorize.keys!;
            expect({ name: t.name, said: named(true).includes(t.name) }).toEqual({ name: t.name, said: true });
            expect({ name: t.name, said: named(true, (k) => k !== key).includes(t.name) }).toEqual({ name: t.name, said: false });
        }
    });

    it('it speaks of a plan only where this turn may propose one, and of a size one answer can write (7.1b)', () => {
        const rules = (offers?: (tool: string) => boolean): string => PM_ASSISTANT.guidance('m', true, all, offers).join(' ').replace(/\s+/g, ' ');
        expect([rules(), rules(() => false)].filter((said) => /pm_propose_plan|plan of a project/.test(said))).toEqual([]);
        const open = rules((tool) => tool === 'pm_propose_plan');
        expect(open).toContain('gets it with pm_propose_plan');
        expect(open).toContain(`at most ${ASSISTANT_PLAN_ITEMS} work items`);
        expect(open).toContain('ask that and propose nothing yet');
    });

    it('it speaks of new dates only where this turn may propose them, reads first, and leaves dates and people alone (7.5c)', () => {
        const rules = (offers?: (tool: string) => boolean): string => PM_ASSISTANT.guidance('m', true, all, offers).join(' ').replace(/\s+/g, ' ');
        expect([rules(), rules((tool) => tool === 'pm_propose_plan')].filter((said) => said.includes('pm_propose_schedule_change'))).toEqual([]);
        const open = rules((tool) => tool === 'pm_propose_schedule_change');
        for (const said of ['gets it with pm_propose_schedule_change', 'with pm_get_work_item first, and pm_explain_dates where something is late', 'never write one of your own', 'never give the work to somebody else', 'ask and propose nothing yet', 'correct every fault the refusal names']) {
            expect(open).toContain(said);
        }
        expect(open).not.toContain('pm_propose_plan');
    });

    it('its rules keep figures about the work, whatever the person may do (6.4e)', () => {
        for (const holds of [all, () => false]) {
            const rules = PM_ASSISTANT.guidance('m', true, holds).join(' ').replace(/\s+/g, ' ');
            expect(rules).toContain('Never rank or compare people, and never say how long somebody has kept others waiting');
        }
        expect(PM_ASSISTANT.guidance('m', true, all).join(' ').replace(/\s+/g, ' ')).toContain('never work out such a date yourself');
    });

    it('the writes that open it are those its proposing tools ask for (6.4d)', () => {
        const asked = MODULE_PROPOSAL_ACTION_ENTRIES.filter((e) => e.module === 'PM').map((e) => e.permissionKey);
        expect([...PM_ASSISTANT.writes].sort()).toEqual([...new Set(asked)].sort());
    });

    it('every key it asks is a key of the module', () => {
        const owner = withModuleRoles(getPermissionsForRole('OWNER'), { PM: 'OWNER' });
        for (const key of [PM_ASSISTANT.permission, ...PM_ASSISTANT.starters.map((s) => s.permission)]) {
            expect({ key, held: holdsDottedKey(owner, key) }).toEqual({ key, held: true });
        }
    });
});

describe('the page of a list it read', () => {
    const A = `c${'a'.repeat(24)}`;
    const B = `c${'b'.repeat(24)}`;
    const ENG = { kind: 'project', id: A, ref: 'ENG' };
    const page = (args: Record<string, unknown>, seen: readonly ModuleSeenRecord[] = [ENG]): string | null => {
        const at = PM_ASSISTANT.list.page(args, seen);
        return at === null ? null : decodeURIComponent(at);
    };

    it('has the filters the tool was called with, under the page\'s names', () => {
        expect(page({})).toBe('/pm/work-items');
        expect(page({ statusCategory: 'STARTED, BACKLOG', priority: 'HIGH', limit: 5, cursor: 'x', includeArchived: false })).toBe(
            '/pm/work-items?stateCategory=STARTED,BACKLOG&priority=HIGH',
        );
        expect(page({ projectId: `${A},${B}`, due: 'overdue' })).toBe(`/pm/work-items?projectId=${A},${B}&due=overdue`);
        expect(page({ assigneeId: 'none', cycleId: `current,${B}`, waitingOnId: A })).toBe(`/pm/work-items?assigneeId=none&cycleId=current,${B}&waitingOnId=${A}`);
    });

    it('is the project\'s own for one status, which no other page can show', () => {
        expect(page({ projectId: A, statusId: B, due: 'overdue' })).toBe(`/pm/projects/ENG?stateId=${B}&due=overdue`);
        expect(page({ projectId: A, statusId: B }, [])).toBeNull();
        expect(page({ projectId: `${A},${B}`, statusId: B })).toBeNull();
        expect(page({ statusId: B })).toBeNull();
    });

    it.each([
        ['its sub-items', { parentId: A }],
        ['its creator', { createdById: A }],
        ['its team', { teamId: A }],
        ['archived projects too', { includeArchived: true }],
        ['a window the page does not offer', { due: 'soon' }],
        ['words, which are somebody\'s', { q: 'login' }],
        ['no value, which the page would take for no filter', { projectId: ',' }],
        ['a blank', { assigneeId: ' ' }],
        ['a word the tool reads as an id', { assigneeId: 'none,' }],
        ['the person asking, whom the address does not name', { waitingOnId: 'me' }],
        ['a sentence where an id belongs', { projectId: 'the portal' }],
        ['an argument nobody knows', { colour: 'red' }],
        ['one that is no text', { projectId: 7 }],
    ])('is none for %s', (_name, args) => {
        expect(page({ priority: 'HIGH', ...args })).toBeNull();
    });

    it('is decided for every argument the tool takes, and filters by nothing the page does not', () => {
        const list = PM_AGENT_TOOLS.find((t) => t.name === PM_ASSISTANT.list.tool)!;
        const takes = Object.keys((list.inputSchema as { properties: Record<string, unknown> }).properties);
        const some: Record<string, unknown> = { statusCategory: 'STARTED', priority: 'HIGH', due: 'overdue', includeArchived: true, limit: 5, cursor: 'x', q: 'login' };
        const shown = takes.filter((name) => page({ ...(name === 'statusId' ? { projectId: A } : {}), [name]: some[name] ?? A }) !== null);
        // A new argument belongs in one of the two: a filter of the page, or no page.
        expect(takes.filter((name) => !shown.includes(name)).sort()).toEqual(['createdById', 'includeArchived', 'parentId', 'q', 'teamId']);
        for (const name of shown.filter((n) => n !== 'limit' && n !== 'cursor')) {
            const filter = Object.entries(PM_ASSISTANT.filterNames).find(([, tool]) => tool === name)?.[0] ?? name;
            expect(WORK_ITEM_FILTER_KEYS as readonly string[]).toContain(filter);
        }
    });
});

describe('the list it shows a person (7.3)', () => {
    const { tool, shown } = PM_ASSISTANT.list.shows!;
    const A = `c${'a'.repeat(24)}`;
    const PAGE = `/pm/work-items?assigneeId=${A}&due=next7d`;

    it('has an argument for every filter of the list, and is said to the browser as an address', () => {
        const { inputSchema } = PM_PERSON_TOOLS.find((t) => t.name === tool)!;
        const takes = Object.keys((inputSchema as { properties: Record<string, unknown> }).properties);
        const NAMES: Record<string, string> = { stateCategory: 'statusGroup', stateId: 'status', typeId: 'type', labelId: 'label', assigneeId: 'assignee', projectId: 'project', cycleId: 'cycle', milestoneId: 'milestone', waitingOnId: 'waitingOn', reviewerId: 'reviewer', delegate: 'agent', goalId: 'goal', initiativeId: 'initiative' };
        // A new filter of the list belongs here too: one the tool does not know is one it cannot say it left out.
        for (const key of WORK_ITEM_FILTER_KEYS) expect({ key, takes: takes.includes(NAMES[key] ?? key) }).toEqual({ key, takes: true });
        expect(takes.filter((name) => !WORK_ITEM_FILTER_KEYS.some((key) => (NAMES[key] ?? key) === name)).sort()).toEqual(['fields', 'groupBy', 'layout', 'leftOut', 'sort', 'words']);

        expect(shown({ shown: true, understood: 'Assigned to Maria.', page: PAGE, leftOut: ['created in May'], notes: [{ code: 'WEEK', says: 'x' }] })).toEqual({ path: PAGE, leftOut: ['created in May'], notes: ['WEEK'] });
    });

    it('is none where the request was not clear, and none that is not a page of the list', () => {
        for (const result of [null, 'x', { shown: false, unclear: [] }, { shown: true }, { shown: true, page: 7 }, { shown: true, page: 'https://evil.test/pm/work-items' }, { shown: true, page: '/admin/users' }, { shown: true, page: `${PAGE}&save=view` }]) expect(shown(result)).toBeNull();
        expect(shown({ shown: true, page: PAGE, leftOut: ['a', 7, null], notes: [{ code: 1 }, 'x'] })).toEqual({ path: PAGE, leftOut: ['a'], notes: [] });
    });
});

describe('the pages its figures are shown on (6.4e)', () => {
    const A = `c${'a'.repeat(24)}`;
    const B = `c${'b'.repeat(24)}`;
    const ANALYTICS = { key: 'analytics', path: '/pm/analytics' };
    const PORTAL = { id: A, name: 'Portal', key: 'ENG' };
    const views = (tool: string, over: unknown): ModuleAnswerView[] => [...PM_ASSISTANT.viewsIn(tool, { over })];

    it('are the Analytics page, and the page of the one record they are over', () => {
        expect(views('pm_get_analytics', { everything: 'All.' })).toEqual([ANALYTICS]);
        expect(views('pm_get_analytics', { projects: [PORTAL] })).toEqual([ANALYTICS, { key: 'project', path: '/pm/projects/ENG' }]);
        expect(views('pm_get_analytics', { teams: [{ id: B }], cycles: [{ id: A }] })).toEqual([ANALYTICS, { key: 'cycle', path: `/pm/cycles/${A}` }]);
        expect(views('pm_get_analytics', { goals: [{ id: A }] })).toEqual([ANALYTICS, { key: 'goal', path: `/pm/roadmap/goals/${A}` }]);
        expect(views('pm_get_analytics', { initiatives: [{ id: A }] })).toEqual([ANALYTICS, { key: 'initiative', path: `/pm/roadmap/initiatives/${A}` }]);
        // Two of a kind, or one narrowed further, is no one record's page.
        expect(views('pm_get_analytics', { projects: [PORTAL, { ...PORTAL, id: B }] })).toEqual([ANALYTICS]);
        expect(views('pm_get_analytics', { projects: [PORTAL], priorities: ['HIGH'] })).toEqual([ANALYTICS]);
        expect(PM_ASSISTANT.viewsIn('pm_get_cycle_progress', { cycle: { id: A, name: 'Cycle 4' } })).toEqual([{ key: 'cycle', path: `/pm/cycles/${A}` }]);
    });

    it('are the record a forecast is over, or the list with its filters, which forecasts what it shows', () => {
        expect(views('pm_get_forecast', { projects: [PORTAL], milestones: [{ id: B, projectKey: 'ENG' }] })).toEqual([{ key: 'milestone', path: `/pm/projects/ENG/milestones/${B}` }]);
        expect(views('pm_get_forecast', { projects: [PORTAL], priorities: ['HIGH', 'URGENT'] }).map((v) => ({ ...v, path: decodeURIComponent(v.path) }))).toEqual([
            { key: 'forecastList', path: `/pm/work-items?projectId=${A}&priority=HIGH,URGENT` },
        ]);
        // A team is no filter of that page.
        expect(views('pm_get_forecast', { teams: [{ id: A }] })).toEqual([]);
    });

    it('are none for a result that is not one, and hold nothing a name could bring', () => {
        for (const tool of ['pm_get_forecast', 'pm_get_cycle_progress', 'pm_get_page', 'pm_list_work_items', 'constructor']) expect(PM_ASSISTANT.viewsIn(tool, null)).toEqual([]);
        expect(views('pm_get_forecast', { cycles: [{ id: '../../admin' }] })).toEqual([]);
        // No page of a project without its key: the list is asked for by the id.
        expect(views('pm_get_forecast', { projects: [{ id: A, key: '../admin' }] })).toEqual([{ key: 'forecastList', path: `/pm/work-items?projectId=${A}` }]);
        expect(views('pm_get_analytics', { milestones: [{ id: A, projectKey: 'x/y' }] })).toEqual([ANALYTICS]);
        expect(PM_ASSISTANT.viewsIn('pm_get_cycle_progress', { cycle: { id: 'javascript:alert(1)' } })).toEqual([]);
    });

    it('have a name each, in both languages, and are pages of the module', () => {
        const source = readFileSync(join(process.cwd(), 'src/lib/modules/pm/assistant-records.ts'), 'utf8');
        const keys = new Set([...source.matchAll(/key: '(\w+)', path/g)].map((m) => m[1]!));
        expect(keys.size).toBe(7);
        for (const language of ['en', 'bg'] as const) expect(Object.keys(texts(language, `${PM_ASSISTANT.texts}.views`)).sort()).toEqual([...keys].sort());
        for (const page of ['pm/analytics', 'pm/cycles/[cycleId]', 'pm/projects/[projectKey]', 'pm/projects/[projectKey]/milestones/[milestoneId]', 'pm/roadmap/goals/[goalId]', 'pm/roadmap/initiatives/[initiativeId]']) {
            expect(PM_MANIFEST.pages).toContain(page);
        }
    });
});

describe('a page it read, or found (6.4e)', () => {
    const A = `c${'a'.repeat(24)}`;
    const B = `c${'b'.repeat(24)}`;

    it('is a record by its id and its title, the one whose text was read marked', () => {
        expect(PM_ASSISTANT.recordsIn('pm_search_pages', { pages: [{ id: A, title: 'Release notes', excerpt: 'ENG-9' }, { id: 'x', title: 'No id' }] })).toEqual([
            { kind: 'page', id: A, ref: A, name: 'Release notes' },
        ]);
        const read = { page: { id: A, title: 'Release notes' }, named: { workItems: [{ id: B, key: 'ENG-1' }], pages: [{ id: B, title: 'Plan' }] }, text: { body: 'ENG-9' } };
        expect(PM_ASSISTANT.recordsIn('pm_get_page', read)).toEqual([
            { kind: 'page', id: A, ref: A, name: 'Release notes', read: true },
            { kind: 'work-item', id: B, ref: 'ENG-1' },
            { kind: 'page', id: B, ref: B, name: 'Plan' },
        ]);
    });

    it('is one that a search by meaning found a passage in, not marked as read (6.5d)', () => {
        const hits = [
            { type: 'page', id: A, key: null, title: 'Release notes', sourceModel: 'PageComment', text: 'ENG-9' },
            { type: 'workItem', id: B, key: 'ENG-12', title: 'Pay by card', sourceModel: 'WorkItem', text: 'x' },
        ];
        expect(PM_ASSISTANT.recordsIn('pm_find_related', { available: true, hits })).toEqual([
            { kind: 'page', id: A, ref: A, name: 'Release notes' },
            { kind: 'work-item', id: B, ref: 'ENG-12' },
        ]);
        expect(PM_ASSISTANT.recordsIn('pm_find_related', { available: false, reason: 'OFF' })).toEqual([]);
    });

    it('is every item an answer about dates names, each by its key, and the milestone is its page (7.5a)', () => {
        const C = `c${'c'.repeat(24)}`;
        const answer = { about: { workItem: { id: A, key: 'ENG-3' } }, makesLate: { id: C, key: 'ENG-9' }, chain: [{ id: B, key: 'ENG-1', title: 'ENG-77' }, { id: A, key: 'ENG-3' }, { id: 'x', key: 'ENG-4' }] };
        expect([...new Set(PM_ASSISTANT.recordsIn('pm_explain_dates', answer).map((r) => r.ref))]).toEqual(['ENG-3', 'ENG-1', 'ENG-9']);
        expect(PM_ASSISTANT.viewsIn('pm_explain_dates', answer)).toEqual([]);
        const milestone = { about: { milestone: { id: B, name: 'Beta', projectKey: 'ENG' } }, chain: [], lateItems: { total: 1, items: [{ id: A, key: 'ENG-3' }] } };
        expect(PM_ASSISTANT.recordsIn('pm_explain_dates', milestone)).toEqual([{ kind: 'work-item', id: A, ref: 'ENG-3' }]);
        expect(PM_ASSISTANT.viewsIn('pm_explain_dates', milestone)).toEqual([{ key: 'milestone', path: `/pm/projects/ENG/milestones/${B}` }]);
        expect(PM_ASSISTANT.viewsIn('pm_explain_dates', { about: { milestone: { id: '../x', projectKey: 'ENG' } } })).toEqual([]);
        expect(PM_ASSISTANT.recordsIn('pm_explain_dates', null)).toEqual([]);
    });

    it('stays apart from the item figures name', () => {
        expect(PM_ASSISTANT.recordsIn('pm_get_analytics', { inProgressNow: { longest: [{ id: A, key: 'ENG-7' }] } })).toEqual([{ kind: 'work-item', id: A, ref: 'ENG-7' }]);
    });
});

describe.each(['en', 'bg'] as const)('its words in %s', (language) => {
    it('has one for every starter, and none for a starter that is gone', () => {
        expect(Object.keys(texts(language, `${PM_ASSISTANT.texts}.starters`)).sort()).toEqual(PM_ASSISTANT.starters.map((s) => s.key).sort());
    });

    it('names every tool a person\'s assistant can be offered', () => {
        const offered = [...MCP_MODULE_READ_TOOL_NAMES.PM, ...MCP_MODULE_PERSON_TOOL_NAMES.PM, ...MCP_MODULE_PROPOSE_TOOL_NAMES.PM].filter((n) => !MCP_OWN_RECORD_TOOL_NAMES.includes(n));
        expect(Object.keys(texts(language, `${PM_ASSISTANT.texts}.tools`)).sort()).toEqual(offered.sort());
        expect(Object.keys(texts(language, 'assistant.tools')).sort()).toEqual([...MCP_READ_TOOL_NAMES, ...MCP_PROPOSE_TOOL_NAMES, SHOW_CHART, OFFER_FILE, SAVE_MEMORY, SEARCH_MY_CHATS].sort());
    });

    it('words every sentence the server can send', () => {
        expect(Object.keys(texts(language, 'assistant.sentence')).sort()).toEqual([...ASSISTANT_SENTENCE_CODES].sort());
    });
});

describe('the first questions', () => {
    it('are about the page, and the item open beside it comes first', () => {
        expect(startersOn('/pm/work-items/ENG-12')).toEqual(['itemBlocked', 'itemDiscussed', 'itemLeft']);
        expect(startersOn('/pm/projects/ENG')).toEqual(['projectOverdue', 'projectUnassigned', 'projectMilestones']);
        expect(startersOn('/pm')).toEqual(['myFirst', 'myWaiting']);
        expect(startersOn('/pm/work-items')).toEqual(['anyOverdue', 'anyUnassigned', 'anyCycle']);
        expect(startersOn('/pm/work-items', 'work-item')).toEqual(['itemBlocked', 'itemDiscussed', 'itemLeft']);
        expect(startersOn('/pm/cycles/x')).toEqual(['cycleLeft', 'cycleAtRisk', 'cycleForecast']);
        expect(startersOn('/pm/analytics')[0]).toBe('analyticsPace');
        expect(startersOn('/pm/pages/x')[0]).toBe('pageSummary');
        expect(startersOn('/pm/projects/ENG/milestones/x')).toEqual(['milestoneLate', 'anyOverdue', 'anyUnassigned']);
        expect(startersOn('/controls')).toEqual([]);
    });

    it('are none that the person could not be answered', () => {
        expect(startersOn('/pm/projects/ENG', null, (key) => key !== 'pm_work_items.view')).toEqual(['projectMilestones']);
        expect(startersOn('/pm/cycles/x', null, (key) => key !== 'pm_analytics.view')).toEqual(['cycleLeft', 'cycleAtRisk']);
        for (const path of ['/pm/analytics', '/pm/pages/x']) expect(startersOn(path, null, (key) => !['pm_analytics.view', 'pm_pages.view'].includes(key))).toEqual(['anyOverdue', 'anyUnassigned', 'anyCycle']);
        expect(moduleAssistantsFor(['PM'], () => false)).toEqual([]);
        // Of a module the workspace holds, and of no other.
        expect(moduleAssistantsFor(['PM'], all).map((m) => m.module)).toEqual(['PM']);
        expect(Object.keys(MODULE_ASSISTANTS).sort()).toEqual(['CRM', 'ERP', 'PM']);
    });

    it('every page of the module has some', () => {
        for (const page of PM_MANIFEST.pages) {
            expect({ page, some: startersOn(`/${page.replace(/\[\w+\]/g, 'x')}`).length > 0 }).toEqual({ page, some: true });
        }
    });
});
