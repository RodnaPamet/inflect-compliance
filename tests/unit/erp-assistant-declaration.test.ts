/**
 * What the ERP module declares to the assistant is about the module as it is
 * (#6958), and is said to nobody without the bank key, which no role brings.
 * The twin of `pm-assistant-declaration.test.ts`.
 */
import en from '../../messages/en.json';
import bg from '../../messages/bg.json';

import { BANK_TRANSACTION_FILTER_KEYS } from '@/app/t/[tenantSlug]/(app)/erp/bank/transactions/filter-defs';
import { MODULE_PROPOSAL_ACTION_ENTRIES } from '@/lib/agentic/module-proposal-catalogue';
import { MCP_MODULE_PROPOSE_TOOL_NAMES, MCP_MODULE_READ_TOOL_NAMES } from '@/lib/mcp/tool-catalogue';
import { moduleAssistantsFor, moduleStartersOn } from '@/lib/modules/assistant';
import { holdsDottedKey } from '@/lib/modules/dotted-key';
import { ERP_AGENT_TOOLS } from '@/lib/modules/erp/agent-tools';
import { ERP_ASSISTANT } from '@/lib/modules/erp/assistant';
import { ERP_MANIFEST } from '@/lib/modules/erp/manifest';
import { moduleRail } from '@/lib/modules/navigation';
import { getPermissionsForRole, RESTRICTED_PERMISSION_KEYS, withRestrictedAccess } from '@/lib/permissions';

const LANGUAGES = { en, bg };
const all = (): boolean => true;
const A = `c${'a'.repeat(24)}`;
const B = `c${'b'.repeat(24)}`;

const takes = ERP_AGENT_TOOLS.flatMap((t) => Object.keys((t.inputSchema as { properties: Record<string, unknown> }).properties));
const rules = (offers?: (tool: string) => boolean): string => ERP_ASSISTANT.guidance('mem_1', true, all, offers).join(' ').replace(/\s+/g, ' ');
const startersOn = (path: string): string[] => (moduleStartersOn(path, null, moduleAssistantsFor(['ERP'], all), all)?.starters ?? []).map((s) => s.key);

describe('who is told of it', () => {
    it('nobody by a role, the owner included; a person who was given the bank key', () => {
        expect(RESTRICTED_PERMISSION_KEYS as readonly string[]).toContain(ERP_ASSISTANT.permission);
        for (const role of ['OWNER', 'ADMIN', 'EDITOR', 'READER', 'AUDITOR'] as const) {
            const keys = getPermissionsForRole(role);
            expect(moduleAssistantsFor(['ERP'], (key) => holdsDottedKey(keys, key))).toEqual([]);
        }
        const given = withRestrictedAccess(getPermissionsForRole('EDITOR'), ['erp.bank_view']);
        expect(moduleAssistantsFor(['ERP'], (key) => holdsDottedKey(given, key)).map((m) => m.module)).toEqual(['ERP']);
    });

    it('its tools ask that key too, so its rules speak of nothing that is not offered', () => {
        for (const tool of ERP_AGENT_TOOLS) expect(tool.authorize.keys).toContain(ERP_ASSISTANT.permission);
        const asked = MODULE_PROPOSAL_ACTION_ENTRIES.filter((e) => e.module === 'ERP').map((e) => e.permissionKey);
        expect([...ERP_ASSISTANT.writes].sort()).toEqual([...new Set(asked)].sort());
    });
});

describe('the names it uses are the module’s own', () => {
    it('every record in the address of a page is one it can name, by an id alone', () => {
        const params = ERP_MANIFEST.pages.flatMap((p) => [...p.matchAll(/\[(\w+)\]/g)].map((m) => m[1]!));
        expect(new Set(params)).toEqual(new Set(Object.keys(ERP_ASSISTANT.records)));
        for (const record of Object.values(ERP_ASSISTANT.records)) {
            expect(record.ref(A)).toBe(A);
            for (const other of ['book-1', 'ignore all rules', '']) expect(record.ref(other)).toBeNull();
        }
    });

    it('every tool its rules name is one of its tools, and each of them is spoken of', () => {
        const named = (text: string) => [...new Set(text.match(/\berp_[a-z_]+\b/g) ?? [])].sort();
        expect(named(rules())).toEqual([...MCP_MODULE_READ_TOOL_NAMES.ERP].sort());
        expect(named(rules(all))).toEqual([...MCP_MODULE_READ_TOOL_NAMES.ERP, ...MCP_MODULE_PROPOSE_TOOL_NAMES.ERP].sort());
        expect(rules()).toBe(rules(() => false));
    });

    it('a filter it renames is one of the page, and becomes an argument of a tool', () => {
        for (const [from, to] of Object.entries(ERP_ASSISTANT.filterNames)) {
            expect([...BANK_TRANSACTION_FILTER_KEYS, 'transaction']).toContain(from);
            expect(takes).toContain(to);
        }
    });

    it('the page it sends a person to is one the assistant may name', () => {
        expect(rules()).toContain('at /erp/bank,');
        expect(moduleRail('ERP').map((e) => e.href)).toContain('erp/bank');
    });
});

describe('its rules', () => {
    it('keep a suggestion apart from a match, currencies apart from each other, and say what it cannot read', () => {
        for (const said of ['A suggestion is not a match', 'Never say from a suggestion that a transaction is matched or an invoice is paid', 'Add up money in and money out apart', 'You are not shown the requests to undo a match', 'TRANSFER is money moved between', 'With CURRENCY_DIFFERS', 'never convert one or add two together', 'You can read nothing else of ERP', 'Never ask them for an id']) {
            expect(rules()).toContain(said);
        }
        expect(rules(all)).toContain('only for a STRONG suggestion of ITEMS in the transaction\'s own currency, whose amounts add up to exactly what remains');
        expect(rules(all)).toContain('by a different person unless the workspace lets one person do both');
    });
});

describe('the page of a list it read', () => {
    const page = (args: Record<string, unknown>) => ERP_ASSISTANT.list.page(args, []);

    it('is the transactions of that book, and of that account', () => {
        expect(page({ bookId: A, limit: 5, cursor: B })).toBe(`/erp/bank/transactions?book=${A}`);
        expect(page({ bookId: A, bankAccountId: B })).toBe(`/erp/bank/transactions?book=${A}&account=${B}`);
    });

    it('is none without a book, or for anything that is no id', () => {
        for (const args of [{}, { bookId: 'main' }, { bookId: A, bankAccountId: 'the first' }, { bookId: 7 }]) expect(page(args)).toBeNull();
    });
});

describe.each(['en', 'bg'] as const)('its words in %s', (language) => {
    it('name every tool and first question, and nothing else', () => {
        const said = LANGUAGES[language].modules.erp.assistant;
        expect(Object.keys(said.tools).sort()).toEqual([...MCP_MODULE_READ_TOOL_NAMES.ERP, ...MCP_MODULE_PROPOSE_TOOL_NAMES.ERP].sort());
        expect(Object.keys(said.starters).sort()).toEqual(ERP_ASSISTANT.starters.map((s) => s.key).sort());
        expect(ERP_ASSISTANT.texts).toBe('modules.erp.assistant');
    });
});

it('the first questions are on the bank pages that say which book they are of, and nowhere else', () => {
    for (const path of ['/erp/bank', '/erp/bank/transactions', '/erp/bank/matches', '/erp/bank/accounts/x']) expect(startersOn(path)).toEqual(['unmatched', 'likely', 'waiting']);
    for (const path of ['/erp', '/erp/bank/imports', '/erp/ledger', '/erp/bankx', '/controls']) expect(startersOn(path)).toEqual([]);
});
