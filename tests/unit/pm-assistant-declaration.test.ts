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
import { MCP_MODULE_PROPOSE_TOOL_NAMES, MCP_MODULE_READ_TOOL_NAMES, MCP_OWN_RECORD_TOOL_NAMES, MCP_PROPOSE_TOOL_NAMES, MCP_READ_TOOL_NAMES } from '@/lib/mcp/tool-catalogue';
import { MODULE_ASSISTANTS, moduleAssistantsFor, moduleStartersOn } from '@/lib/modules/assistant';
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

    it('every tool its rules name is one of its tools', () => {
        const named = PM_ASSISTANT.guidance('m').join('\n').match(/\b(?:pm|list)_[a-z_]+\b/g) ?? [];
        expect(named.length).toBeGreaterThan(0);
        for (const name of named) expect([...MCP_READ_TOOL_NAMES, ...MCP_MODULE_READ_TOOL_NAMES.PM]).toContain(name);
    });

    it('every key it asks is a key of the module', () => {
        const owner = withModuleRoles(getPermissionsForRole('OWNER'), { PM: 'OWNER' });
        for (const key of [PM_ASSISTANT.permission, ...PM_ASSISTANT.starters.map((s) => s.permission)]) {
            expect({ key, held: holdsDottedKey(owner, key) }).toEqual({ key, held: true });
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
