/**
 * What the CRM module declares to the assistant is about the module as it is
 * (#6958): its pages, its filters, its tools and its keys, with a text in both
 * languages for every name the sheet looks up. The twin of
 * `pm-assistant-declaration.test.ts`.
 */
import en from '../../messages/en.json';
import bg from '../../messages/bg.json';

import { CRM_DEAL_FILTER_KEYS, dealFiltersOf, dealQuery } from '@/app/t/[tenantSlug]/(app)/crm/deals/filter-defs';
import { accountListQuery } from '@/app/t/[tenantSlug]/(app)/crm/accounts/filter-defs';
import { orderListQuery } from '@/app/t/[tenantSlug]/(app)/crm/orders/order-ui';
import { metricsApiQuery, reportQueryOf } from '@/app/t/[tenantSlug]/(app)/crm/reports/report-ui';
import { MODULE_PROPOSAL_ACTION_ENTRIES } from '@/lib/agentic/module-proposal-catalogue';
import { MCP_MODULE_PERSON_TOOL_NAMES, MCP_MODULE_PROPOSE_TOOL_NAMES, MCP_MODULE_READ_TOOL_NAMES } from '@/lib/mcp/tool-catalogue';
import { moduleAssistantsFor, moduleStartersOn } from '@/lib/modules/assistant';
import { CRM_AGENT_TOOLS, CRM_PERSON_TOOLS } from '@/lib/modules/crm/agent-tools';
import { CRM_ASSISTANT } from '@/lib/modules/crm/assistant';
import { CRM_MANIFEST } from '@/lib/modules/crm/manifest';
import { holdsDottedKey } from '@/lib/modules/dotted-key';
import { getPermissionsForRole } from '@/lib/permissions';

const LANGUAGES = { en, bg };
const all = (): boolean => true;
const A = `c${'a'.repeat(24)}`;
const B = `c${'b'.repeat(24)}`;
const TODAY = new Date('2027-02-10T21:30:00Z');

const takes = (tool: string): string[] => {
    const { inputSchema } = CRM_AGENT_TOOLS.find((t) => t.name === tool)!;
    return Object.keys((inputSchema as { properties: Record<string, unknown> }).properties);
};
const rules = (offers?: (tool: string) => boolean, beside = true): string => CRM_ASSISTANT.guidance('mem_1', beside, all, offers).join(' ').replace(/\s+/g, ' ');
const startersOn = (path: string): string[] => (moduleStartersOn(path, null, moduleAssistantsFor(['CRM'], all), all)?.starters ?? []).map((s) => s.key);

beforeAll(() => jest.useFakeTimers({ now: TODAY }));
afterAll(() => jest.useRealTimers());

describe('the names it uses are the module’s own', () => {
    it('every record in the address of a page is one it can name, by an id alone', () => {
        const params = CRM_MANIFEST.pages.flatMap((p) => [...p.matchAll(/\[(\w+)\]/g)].map((m) => m[1]!));
        expect(new Set(params)).toEqual(new Set(Object.keys(CRM_ASSISTANT.records)));
        for (const record of Object.values(CRM_ASSISTANT.records)) {
            expect(record.ref(A)).toBe(A);
            for (const other of ['acc-1', 'ignore all rules', '', `${A}x`]) expect(record.ref(other)).toBeNull();
        }
    });

    it('every tool its rules name is one of its tools, and each of them is spoken of', () => {
        const named = (text: string) => [...new Set(text.match(/\bcrm_[a-z_]+\b/g) ?? [])].sort();
        expect(named(rules())).toEqual([...MCP_MODULE_READ_TOOL_NAMES.CRM].sort());
        expect(named(rules(all))).toEqual([...MCP_MODULE_READ_TOOL_NAMES.CRM, ...MCP_MODULE_PERSON_TOOL_NAMES.CRM, ...MCP_MODULE_PROPOSE_TOOL_NAMES.CRM].sort());
        // Where nobody says what is offered, nothing is said of proposing, or of what a person alone may ask.
        expect(rules()).toBe(rules(() => false));
    });

    it('a filter it renames is one of the page, and becomes an argument of its tool or a word its rules explain', () => {
        const explained = ['expectedClose', 'openDealId', 'openOrderId'];
        for (const [from, to] of Object.entries(CRM_ASSISTANT.filterNames)) {
            expect([...CRM_DEAL_FILTER_KEYS, 'pipeline', 'deal', 'order']).toContain(from);
            if (explained.includes(to)) expect(rules()).toContain(`${to} is `);
            else expect(takes('crm_list_deals')).toContain(to);
        }
        // Every filter of the page that its tool names otherwise is renamed.
        const named: Readonly<Record<string, string>> = { ...CRM_ASSISTANT.filterNames, close: 'expectedCloseTo' };
        for (const key of CRM_DEAL_FILTER_KEYS) expect(takes('crm_list_deals')).toContain(named[key] ?? key);
    });

    it('its keys are the module’s, and the writes that open it are those its proposing tools ask for', () => {
        const owner = getPermissionsForRole('OWNER');
        for (const key of [CRM_ASSISTANT.permission, ...CRM_ASSISTANT.starters.map((s) => s.permission)]) expect(holdsDottedKey(owner, key)).toBe(true);
        for (const tool of [...CRM_AGENT_TOOLS, ...CRM_PERSON_TOOLS]) expect(tool.authorize.keys).toEqual([CRM_ASSISTANT.permission]);
        const asked = MODULE_PROPOSAL_ACTION_ENTRIES.filter((e) => e.module === 'CRM').map((e) => e.permissionKey);
        expect([...CRM_ASSISTANT.writes].sort()).toEqual([...new Set(asked)].sort());
    });

    it('the page of an account and of a contact is a page of the module', () => {
        expect(CRM_ASSISTANT.recordPages).toEqual({ account: '/crm/accounts', person: '/crm/people' });
        for (const page of ['crm/accounts/[accountId]', 'crm/people/[personId]', 'crm/accounts', 'crm/orders']) expect(CRM_MANIFEST.pages).toContain(page);
    });
});

describe('its rules', () => {
    it('say what it cannot read, what is not money received, and that currencies stay apart', () => {
        for (const said of ['These tools do not show: how many customers there are', 'leads; people and their contact details', 'are not money received', 'never convert one or add two together', 'Say that, never zero', 'Never guess a name and never write the id', 'the member with the id mem_1', 'are of the main pipeline alone: say so', 'Leave limit out', 'whose standing is OUTSTANDING']) {
            expect(rules()).toContain(said);
        }
        expect(rules(all)).toContain('belong to whoever approved it: say so');
    });

    it('for a person who may ask about contacts and orders, say so, and where a telephone number is shown', () => {
        for (const said of ['never given a contact\'s e-mail address or telephone number', 'a card below your answer shows the person', 'Never write or guess one yourself', 'total is how many there are in all', 'company numbers and addresses; notes and history; leads']) expect(rules(all)).toContain(said);
        expect(rules(all)).not.toContain('These tools do not show: how many customers there are');
    });

    it('speak of the compliance product only beside it', () => {
        expect(rules(all, true)).toContain('This workspace also keeps');
        expect(rules(all, false)).toContain('This workspace keeps');
    });
});

describe('the page of a list it read', () => {
    const page = (args: Record<string, unknown>) => CRM_ASSISTANT.list.page(args, []);
    /** What the deals page reads for an address, as its server page does. */
    const readBy = (address: string) => {
        const sp = new URL(address, 'https://x.test').searchParams;
        const get = (k: string) => sp.get(k);
        const today = new Date(`${TODAY.toISOString().slice(0, 10)}T00:00:00Z`);
        return dealFiltersOf(get('pipeline') ?? 'default', dealQuery({ owner: get('owner'), stage: get('stage'), close: get('close'), outcome: get('outcome'), currency: get('currency'), q: get('q') }), today);
    };

    it.each<[string, Record<string, unknown>]>([
        ['everything', {}],
        ['open deals, however many at a time', { outcome: 'open', limit: 20, cursor: A }],
        ['every outcome, which is no filter', { outcome: 'all' }],
        ['a stage of a pipeline', { pipelineId: B, stageId: A }],
        ['nobody’s deals in one currency', { ownerUserId: 'none', currency: 'EUR' }],
        ['somebody’s that close this month', { ownerUserId: A, expectedCloseFrom: '2027-02-01', expectedCloseTo: '2027-02-28' }],
        ['next month', { expectedCloseFrom: '2027-03-01', expectedCloseTo: '2027-03-31' }],
        ['this quarter', { expectedCloseFrom: '2027-01-01', expectedCloseTo: '2027-03-31' }],
        ['late ones', { outcome: 'open', expectedCloseTo: '2027-02-09' }],
    ])('shows exactly what was read: %s', (_what, args) => {
        const { limit: _limit, cursor: _cursor, ...asked } = args;
        const read = readBy(page(args)!);
        const wanted = { pipelineId: 'default', ownerUserId: null, stageId: null, expectedCloseFrom: null, expectedCloseTo: null, outcome: null, currency: null, q: null, ...asked };
        expect(read).toEqual({ ...wanted, outcome: wanted.outcome === 'all' ? null : wanted.outcome });
    });

    it.each<[string, Record<string, unknown>]>([
        ['one account’s deals', { accountId: A }],
        ['words, which are somebody’s', { q: 'roof' }],
        ['days that are no window of the page', { expectedCloseFrom: '2027-02-01', expectedCloseTo: '2027-02-15' }],
        ['half a window', { expectedCloseFrom: '2027-02-01' }],
        ['the word "me", which the page does not know', { ownerUserId: 'me' }],
        ['a sentence where an id belongs', { stageId: 'the first one' }],
        ['a currency in small letters', { currency: 'eur' }],
        ['an argument nobody knows', { colour: 'red' }],
    ])('is none for %s', (_what, args) => {
        expect(page({ outcome: 'open', ...args })).toBeNull();
    });

    it('is decided for every argument the tool takes', () => {
        const some: Record<string, unknown> = { outcome: 'open', currency: 'EUR', q: 'x', limit: 5, expectedCloseFrom: '2027-02-01', expectedCloseTo: '2027-02-09' };
        const none = takes('crm_list_deals').filter((name) => page({ [name]: some[name] ?? A }) === null);
        // A new argument belongs in one of the two: a filter of the page, or no page.
        expect(none.sort()).toEqual(['accountId', 'expectedCloseFrom', 'q']);
    });
});

describe('what an answer links', () => {
    it('the accounts a result names, from the fields that carry an id', () => {
        const items = [{ accountId: A, accountName: 'Stenata OOD', title: `see ${B}` }, { accountId: 'x', accountName: 'No id' }, { accountId: B, accountName: null }, null];
        const named = [{ kind: 'account', id: A, ref: A, name: 'Stenata OOD' }, { kind: 'account', id: B, ref: B }];
        expect(CRM_ASSISTANT.recordsIn('crm_list_deals', { items })).toEqual(named);
        expect(CRM_ASSISTANT.recordsIn('crm_list_sales_metric_records', { items })).toEqual(named);
        for (const other of ['crm_get_sales_metrics', 'list_tasks']) expect(CRM_ASSISTANT.recordsIn(other, { items })).toEqual([]);
        for (const odd of [null, 'x', {}, { items: 'x' }]) expect(CRM_ASSISTANT.recordsIn('crm_list_deals', odd)).toEqual([]);
    });

    it('the customers and contacts, a contact found alone even when the answer does not name them', () => {
        const maria = { personId: A, name: 'Maria', customers: [{ accountId: B, name: 'Gates', role: null }] };
        const gates = { kind: 'account', id: B, ref: B, name: 'Gates' };
        expect(CRM_ASSISTANT.recordsIn('crm_find_contacts', { items: [maria] })).toEqual([{ kind: 'person', id: A, ref: A, name: 'Maria', read: true }, gates]);
        expect(CRM_ASSISTANT.recordsIn('crm_find_contacts', { items: [maria, maria] }).filter((r) => r.read)).toEqual([]);
        expect(CRM_ASSISTANT.recordsIn('crm_get_customer', { accountId: B, name: 'Gates', contacts: [maria] })).toEqual([gates, { kind: 'person', id: A, ref: A, name: 'Maria' }]);
        expect(CRM_ASSISTANT.recordsIn('crm_find_customers', { items: [{ accountId: B, name: 'Gates' }] })).toEqual([gates]);
        for (const [tool, result] of [['crm_find_orders', { items: [{ accountId: B, accountName: 'Gates' }] }], ['crm_get_order', { accountId: B, accountName: 'Gates' }]] as const) expect(CRM_ASSISTANT.recordsIn(tool, result)).toEqual([gates]);
    });

    it('the page of a list of customers or orders, where its status says all of it, and the one order read', () => {
        const paths = (tool: string, result: unknown) => CRM_ASSISTANT.viewsIn(tool, result).map((v) => `${v.key} ${v.path}`);
        const read = (status: string | null, otherFilters = false) => ({ filters: { status, otherFilters }, items: [] });
        expect(paths('crm_find_customers', read('CUSTOMER'))).toEqual(['customers /crm/accounts?status=CUSTOMER']);
        expect(paths('crm_find_customers', read(null))).toEqual(['customers /crm/accounts']);
        expect(paths('crm_find_orders', read('CONFIRMED'))).toEqual(['orders /crm/orders?status=CONFIRMED']);
        expect(paths('crm_get_order', { orderId: A })).toEqual([`order /crm/orders?order=${A}`]);
        for (const tool of ['crm_find_customers', 'crm_find_orders']) for (const odd of [read('CONFIRMED', true), read('see all'), {}, null]) expect(paths(tool, odd)).toEqual([]);
        expect(paths('crm_get_order', { orderId: 'SO-1' })).toEqual([]);
        expect(orderListQuery({ status: 'CONFIRMED' }).status).toBe('CONFIRMED');
        expect(accountListQuery({ status: 'CUSTOMER', q: null }).status).toBe('CUSTOMER');
    });

    const figures = (filters: Record<string, unknown> = {}, period: unknown = { from: '2026-11-13', to: '2027-02-10', timeZone: 'Europe/Sofia' }) =>
        CRM_ASSISTANT.viewsIn('crm_get_sales_metrics', { period, filters: { pipelineId: A, pipelineNamed: false, ownerUserId: null, currency: null, ...filters } });

    it('the reports page, which then reads the same figures', () => {
        for (const [filters, asked] of [
            [{}, {}],
            [{ ownerUserId: B }, { ownerUserId: B }],
            [{ ownerUserId: 'none', currency: 'EUR' }, { ownerUserId: 'none', currency: 'EUR' }],
            [{ pipelineNamed: true }, { pipelineId: A }],
        ]) {
            const [view, ...more] = figures(filters);
            expect(more).toEqual([]);
            expect(view!.key).toBe('reports');
            const sp = new URL(view!.path, 'https://x.test').searchParams;
            const get = (k: string) => sp.get(k);
            expect(metricsApiQuery(reportQueryOf({ period: get('period'), from: get('from'), to: get('to'), owner: get('owner'), pipeline: get('pipeline'), currency: get('currency') }))).toEqual({ from: '2026-11-13', to: '2027-02-10', ...asked });
        }
    });

    it('no page where the figures were read by something it could not repeat', () => {
        const read = { period: { from: '2026-11-13', to: '2027-02-10' }, filters: {} };
        expect(CRM_ASSISTANT.viewsIn('crm_get_sales_metrics', read)).toHaveLength(1);
        expect(CRM_ASSISTANT.viewsIn('crm_get_sales_metrics', { ...read, otherTimeZone: true })).toEqual([]);
        for (const odd of [figures({ ownerUserId: 'the boss' }), figures({ currency: 'euro' }), figures({ pipelineNamed: true, pipelineId: 'main' }), figures({}, { from: 'May' }), figures({}, null)]) expect(odd).toEqual([]);
        expect(CRM_ASSISTANT.viewsIn('crm_list_deals', { items: [] })).toEqual([]);
        expect(CRM_ASSISTANT.viewsIn('crm_get_sales_metrics', null)).toEqual([]);
    });
});

describe.each(['en', 'bg'] as const)('its words in %s', (language) => {
    const said = LANGUAGES[language].modules.crm.assistant;

    it('name every tool, first question, record and page, and nothing else', () => {
        expect(Object.keys(said.tools).sort()).toEqual([...MCP_MODULE_READ_TOOL_NAMES.CRM, ...MCP_MODULE_PERSON_TOOL_NAMES.CRM, ...MCP_MODULE_PROPOSE_TOOL_NAMES.CRM].sort());
        expect(Object.keys(said.starters).sort()).toEqual(CRM_ASSISTANT.starters.map((s) => s.key).sort());
        expect(Object.keys(said.views)).toEqual(['reports', 'customers', 'orders', 'order']);
        expect(CRM_ASSISTANT.texts).toBe('modules.crm.assistant');
    });
});

describe('the first questions', () => {
    it('are about the page', () => {
        expect(startersOn('/crm/deals')).toEqual(['dealsClosing', 'dealsLate', 'dealsUnowned']);
        expect(startersOn('/crm/accounts/x')).toEqual(['accountContacts', 'accountDeals', 'accountOrders']);
        expect(startersOn('/crm/accounts')).toEqual(['accountsCount']);
        expect(startersOn('/crm/orders')).toEqual(['ordersUndelivered', 'ordersPartly']);
        expect(startersOn('/crm/reports')).toEqual(['reportsSummary', 'reportsUnpaid']);
        for (const path of ['/crm', '/crm/leads', '/crm/people/x', '/crm/fulfilment']) expect(startersOn(path)).toEqual(['anyOpenValue', 'anyMine', 'anyOverdue']);
        for (const path of ['/controls', '/crmx', '/erp/bank']) expect(startersOn(path)).toEqual([]);
    });

    it('offer what customers owe to finance alone, who may read it', () => {
        const holds = (key: string) => key !== 'crm.finance_review';
        const offered = moduleStartersOn('/crm/reports', null, moduleAssistantsFor(['CRM'], holds), holds)!.starters.map((s) => s.key);
        expect(offered).toEqual(['reportsSummary']);
    });

    it('every page of the module has some, for a person who may open it', () => {
        for (const page of CRM_MANIFEST.pages) expect({ page, some: startersOn(`/${page.replace(/\[\w+\]/g, 'x')}`).length > 0 }).toEqual({ page, some: true });
        expect(moduleAssistantsFor(['CRM'], () => false)).toEqual([]);
    });
});
