/**
 * What the PM module declares to the assistant is about the module as it is
 * (Islestone module 6.4a): its pages, its filters, its tools and its keys, with
 * a text in both languages for every name the sheet looks up. A name that no
 * longer exists would show a person a message key, or tell the model of a
 * filter its tool does not take.
 */
import en from '../../messages/en.json';
import bg from '../../messages/bg.json';

import { WORK_ITEM_FILTER_KEYS } from '@/components/pm/work-items/filter-defs';
import { ASSISTANT_SENTENCE_CODES } from '@/app-layer/ai/assistant/sentences';
import { MODULE_PROPOSAL_ACTION_ENTRIES } from '@/lib/agentic/module-proposal-catalogue';
import { MCP_MODULE_PROPOSE_TOOL_NAMES, MCP_MODULE_READ_TOOL_NAMES, MCP_OWN_RECORD_TOOL_NAMES, MCP_PROPOSE_TOOL_NAMES, MCP_READ_TOOL_NAMES } from '@/lib/mcp/tool-catalogue';
import { MODULE_ASSISTANTS, moduleAssistantsFor, moduleStartersOn } from '@/lib/modules/assistant';
import type { ModuleSeenRecord } from '@/lib/modules/assistant-types';
import { holdsDottedKey } from '@/lib/modules/dotted-key';
import { PM_AGENT_TOOLS } from '@/lib/modules/pm/agent-tools';
import { PM_ASSISTANT } from '@/lib/modules/pm/assistant';
import { PM_MANIFEST } from '@/lib/modules/pm/manifest';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';

const LANGUAGES = { en, bg };
const texts = (language: keyof typeof LANGUAGES, at: string): Record<string, string> =>
    at.split('.').reduce<unknown>((o, k) => (o as Record<string, unknown>)[k], LANGUAGES[language]) as Record<string, string>;

const all = (): boolean => true;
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
        const at = { 'work-item': 'pm/work-items/[workItemKey]', project: 'pm/projects/[projectKey]' };
        expect(Object.keys(PM_ASSISTANT.recordPages).sort()).toEqual(Object.keys(at).sort());
        for (const [kind, page] of Object.entries(at)) {
            expect(PM_MANIFEST.pages).toContain(page);
            expect(`${PM_ASSISTANT.recordPages[kind]}/`).toBe(`/${page.replace(/\[\w+\]$/, '')}`);
        }
    });

    it('every tool its rules name is one of its tools', () => {
        const named = (besideCompliance: boolean) => PM_ASSISTANT.guidance('m', besideCompliance).join('\n').match(/\b(?:pm|list)_[a-z_]+\b/g) ?? [];
        expect(named(true)).toContain('list_tasks');
        for (const name of named(true)) expect([...MCP_READ_TOOL_NAMES, ...MCP_MODULE_READ_TOOL_NAMES.PM]).toContain(name);
        // Without the compliance product (6.4d), of the module's alone.
        expect(named(false).length).toBeGreaterThan(0);
        for (const name of named(false)) expect(MCP_MODULE_READ_TOOL_NAMES.PM).toContain(name);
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

describe.each(['en', 'bg'] as const)('its words in %s', (language) => {
    it('has one for every starter, and none for a starter that is gone', () => {
        expect(Object.keys(texts(language, `${PM_ASSISTANT.texts}.starters`)).sort()).toEqual(PM_ASSISTANT.starters.map((s) => s.key).sort());
    });

    it('names every tool a person\'s assistant can be offered', () => {
        const offered = [...MCP_MODULE_READ_TOOL_NAMES.PM, ...MCP_MODULE_PROPOSE_TOOL_NAMES.PM].filter((n) => !MCP_OWN_RECORD_TOOL_NAMES.includes(n));
        expect(Object.keys(texts(language, `${PM_ASSISTANT.texts}.tools`)).sort()).toEqual(offered.sort());
        expect(Object.keys(texts(language, 'assistant.tools')).sort()).toEqual([...MCP_READ_TOOL_NAMES, ...MCP_PROPOSE_TOOL_NAMES].sort());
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
        expect(startersOn('/controls')).toEqual([]);
    });

    it('are none that the person could not be answered', () => {
        expect(startersOn('/pm/projects/ENG', null, (key) => key !== 'pm_work_items.view')).toEqual(['projectMilestones']);
        expect(moduleAssistantsFor(['PM'], () => false)).toEqual([]);
        expect(moduleAssistantsFor(['CRM', 'ERP'], all)).toEqual([]);
        expect(Object.keys(MODULE_ASSISTANTS).sort()).toEqual(['CRM', 'ERP', 'PM']);
    });

    it('every page of the module has some', () => {
        for (const page of PM_MANIFEST.pages) {
            expect({ page, some: startersOn(`/${page.replace(/\[\w+\]/g, 'x')}`).length > 0 }).toEqual({ page, some: true });
        }
    });
});
