/**
 * ERP's agent tools and its bank match proposal (Inflect Business P20.2b;
 * U25), with the bank usecases mocked.
 *
 * Each read tool is the read a person makes on a bank screen: it asks the
 * restricted bank key beside the key that reads the books, on the run's OWN
 * authority, refuses any member it does not take, and hands its arguments to
 * the one usecase the screen's route calls. The proposal stores nothing the
 * bank said, and approving it only stages a match marked as an agent's.
 * Against the database: `tests/integration/erp-bank-agent-proposals.test.ts`.
 */
const TARGET = {
    book: { id: 'book1', name: 'Synthetic Ltd' },
    movementId: 'mv1',
    total: '480.00',
    currency: 'EUR',
    openItems: [{ openItemId: 'oi1', documentRef: '0000000001', counterparty: 'Buyer OOD', amount: '480.00' }],
};
/** A transaction as the usecases return it: every text in it is the bank's own. */
const MOVEMENT = {
    id: 'mv1', bankAccountId: 'acc1', bookingDay: '2026-02-10', amount: '480.00', remaining: '480.00', currency: 'EUR',
    payer: 'BANK SAID payer', narrative: 'BANK SAID narrative', reference: 'BANK SAID reference',
    externalTransactionId: 'BANK SAID id', payerAccountTail: 'BANK SAID tail',
    pendingMatchIds: ['match0'], suggestion: 'LIKELY',
};
/** One that may be the same payment seen twice, as the bank screen is given it. */
const REPEAT = { ...MOVEMENT, id: 'mv2', bookingDay: '2026-02-11', externalId: 'BANK SAID id' };
jest.mock('@/app-layer/usecases/erp/bank-matches', () => ({
    listErpBankMovements: jest.fn(async () => ({ bookId: 'book1', matchingActive: true, items: [MOVEMENT], nextCursor: null })),
    suggestErpBankMatches: jest.fn(async () => ({ movement: MOVEMENT, bookCurrency: 'EUR', itemsTruncated: false, suggestions: [], mayRepeat: [REPEAT] })),
    readErpBankMatchProposalTarget: jest.fn(async () => TARGET),
    assertErpBankMatchProposalHolds: jest.fn(async () => undefined),
    proposeErpBankMatch: jest.fn(async () => ({ match: { id: 'match1' }, replayed: false })),
}));

import {
    assertErpBankMatchProposalHolds, listErpBankMovements, proposeErpBankMatch, readErpBankMatchProposalTarget, suggestErpBankMatches,
} from '@/app-layer/usecases/erp/bank-matches';
import { ERP_AGENT_TOOLS, erpListUnmatchedBankTransactionsTool, erpSuggestBankMatchesTool } from '@/lib/modules/erp/agent-tools';
import { moduleProposalAction } from '@/lib/modules/agent-proposals';
import { MCP_MODULE_READ_TOOL_NAMES, MCP_TOOL_KEY_SCOPE, moduleOfMcpTool } from '@/lib/mcp/tool-catalogue';
import { PROPOSAL_FIELD_NAMES } from '@/lib/agentic/proposal-labels';
import { scopesToPermissions } from '@/lib/auth/api-key-auth';
import { makeRequestContext } from '../../helpers/make-context';

const ctx = makeRequestContext('EDITOR', { tenantId: 't1', userId: 'u1', heldModules: ['ERP'] });
const BASE: Record<string, Record<string, unknown>> = {
    erp_list_unmatched_bank_transactions: { bookId: 'book1' },
    erp_suggest_bank_matches: { bankTransactionId: 'mv1' },
};
const each = ERP_AGENT_TOOLS.map((t) => [t.name, t] as const);

describe('ERP agent tools', () => {
    it('are the tools the catalogue lists for ERP, and every one belongs to ERP', () => {
        expect(ERP_AGENT_TOOLS.map((t) => t.name).sort()).toEqual([...MCP_MODULE_READ_TOOL_NAMES.ERP].sort());
        for (const t of ERP_AGENT_TOOLS) expect(moduleOfMcpTool(t.name)).toBe('ERP');
    });

    it.each(each)('%s asks the restricted bank key on the run’s own authority', (_name, t) => {
        expect(t.authorize.keys).toEqual(['erp.bank_view', 'erp_accounting.view']);
        // `principal` would let a key through on its creator's grant.
        expect(t.authorize.basis).toBe('effective');
        expect(t.resourceScope).toEqual({ resource: 'erp_accounting', action: 'read' });
        expect(MCP_TOOL_KEY_SCOPE[t.name as keyof typeof MCP_TOOL_KEY_SCOPE]).toBe('erp_accounting:read');
    });

    it('no scope a key can be minted with carries the bank key', () => {
        for (const scopes of [['erp_accounting:read'], ['erp_accounting:*'], ['erp_accounting:read', 'erp_accounting:write'], ['erp:read'], ['erp:*'], ['*']]) {
            expect(scopesToPermissions(scopes).erp.bank_view).toBe(false);
        }
        expect(scopesToPermissions(['erp_accounting:read']).erp_accounting.view).toBe(true);
    });

    it.each(each)('%s refuses a member it does not take, a tenantId included', (name, t) => {
        expect(t.argsSchema.safeParse(BASE[name]).success).toBe(true);
        expect(t.argsSchema.safeParse({}).success).toBe(false);
        expect(t.argsSchema.safeParse({ ...BASE[name], tenantId: 'other' }).success).toBe(false);
        expect(t.argsSchema.safeParse({ ...BASE[name], state: 'ALL' }).success).toBe(false);
    });

    it.each(each)('%s declares the same members in its input schema as its argument schema takes', (_name, t) => {
        const declared = Object.keys((t.inputSchema as { properties: Record<string, unknown> }).properties).sort();
        const taken = Object.keys((t.argsSchema as unknown as { shape: Record<string, unknown> }).shape).sort();
        expect(declared).toEqual(taken);
        expect((t.inputSchema as { additionalProperties?: boolean }).additionalProperties).toBe(false);
    });

    it('each hands its arguments to the usecase its screen’s route calls', async () => {
        await erpListUnmatchedBankTransactionsTool.run(ctx, { bookId: 'book1' });
        expect(listErpBankMovements).toHaveBeenLastCalledWith(ctx, 'book1', { state: 'OPEN', limit: 20 });
        await erpListUnmatchedBankTransactionsTool.run(ctx, { bookId: 'book1', bankAccountId: 'acc1', limit: 5, cursor: 'c1' });
        expect(listErpBankMovements).toHaveBeenLastCalledWith(ctx, 'book1', { state: 'OPEN', bankAccountId: 'acc1', limit: 5, cursor: 'c1' });
        await erpSuggestBankMatchesTool.run(ctx, { bankTransactionId: 'mv1' });
        expect(suggestErpBankMatches).toHaveBeenCalledWith(ctx, 'mv1');
    });

    it('gives a transaction’s figures and nothing the bank wrote', async () => {
        const facts = { id: 'mv1', bankAccountId: 'acc1', bookingDay: '2026-02-10', amount: '480.00', remaining: '480.00', currency: 'EUR' };
        await expect(erpListUnmatchedBankTransactionsTool.run(ctx, { bookId: 'book1' })).resolves.toEqual({
            bookId: 'book1', matchingActive: true, nextCursor: null,
            items: [{ ...facts, pendingMatchIds: ['match0'], suggestion: 'LIKELY' }],
        });
        await expect(erpSuggestBankMatchesTool.run(ctx, { bankTransactionId: 'mv1' })).resolves.toEqual({
            transaction: facts, bookCurrency: 'EUR', itemsTruncated: false, suggestions: [],
            mayRepeat: [{ id: 'mv2', bankAccountId: 'acc1', bookingDay: '2026-02-11', amount: '480.00', currency: 'EUR' }],
        });
    });
});

describe('ERP’s bank match proposal', () => {
    const action = moduleProposalAction('ERP', 'bank_match')!;
    const item = { bookId: 'book1', bankTransactionId: 'mv1', openItems: [{ openItemId: 'oi1', amount: '480.00' }] };

    it('names one transaction and 1 to 20 open items, and takes nothing else', () => {
        const items = (n: number) => Array.from({ length: n }, (_v, i) => ({ openItemId: `oi${i}`, amount: '1.00' }));
        expect(action.itemSchema.safeParse(item).success).toBe(true);
        expect(action.itemSchema.safeParse({ ...item, openItems: items(20) }).success).toBe(true);
        expect(action.itemSchema.safeParse({ ...item, openItems: items(21) }).success).toBe(false);
        expect(action.itemSchema.safeParse({ ...item, openItems: [] }).success).toBe(false);
        expect(action.itemSchema.safeParse({ ...item, tenantId: 'other' }).success).toBe(false);
        expect(action.itemSchema.safeParse({ ...item, note: 'The payer wrote' }).success).toBe(false);
        // An amount is text, never a number a float could have rounded.
        expect(action.itemSchema.safeParse({ ...item, openItems: [{ openItemId: 'oi1', amount: 480 }] }).success).toBe(false);
    });

    it('asks the bank key beside the key that prepares the books, and keeps no rationale', () => {
        expect(action.permissionKey).toBe('erp_accounting.accounting_manage');
        expect(action.alsoRequires).toEqual(['erp.bank_view']);
        expect(action.withholdsRationale).toBe(true);
        expect(action.explainsApproval).toBe(true);
        expect(action.description).toMatch(/Nothing is posted/);
        expect(action.description).toMatch(/different person/);
    });

    it('stores what the module read, and refuses to store anything the bank said', async () => {
        const stored = await action.prepare(ctx, item);
        expect(readErpBankMatchProposalTarget).toHaveBeenCalledWith(ctx, { bookId: 'book1', movementId: 'mv1', openItems: item.openItems });
        expect(action.storedSchema.safeParse(stored).success).toBe(true);
        for (const member of ['payer', 'narrative', 'reference', 'externalTransactionId', 'payerAccount']) {
            expect(action.storedSchema.safeParse({ ...TARGET, [member]: 'x' }).success).toBe(false);
            expect(action.storedSchema.safeParse({ ...TARGET, openItems: [{ ...TARGET.openItems[0], [member]: 'x' }] }).success).toBe(false);
        }
    });

    it('shows the reviewer labelled fields: the book, what was paid and the total', async () => {
        const fields = action.reviewFields(await action.prepare(ctx, item));
        for (const f of fields) expect((PROPOSAL_FIELD_NAMES as readonly string[]).includes(f.field)).toBe(true);
        expect(fields).toEqual([
            { field: 'book', value: 'Synthetic Ltd' },
            { field: 'openItems', value: '0000000001 · Buyer OOD · 480.00 EUR' },
            { field: 'total', value: '480.00 EUR' },
            { field: 'movementId', value: 'mv1' },
        ]);
    });

    it('stages a match as the approver, marked as an agent’s and keyed by the proposal', async () => {
        const approver = makeRequestContext('ADMIN', { tenantId: 't1', userId: 'u2', heldModules: ['ERP'] });
        await action.check(approver, TARGET);
        expect(assertErpBankMatchProposalHolds).toHaveBeenCalledWith(approver, TARGET);
        await expect(action.apply(approver, TARGET, { proposalId: 'p1' })).resolves.toEqual({ entityId: 'match1' });
        expect(proposeErpBankMatch).toHaveBeenCalledWith(
            approver,
            'book1',
            {
                commandId: 'agent-proposal-p1',
                movements: [{ movementId: 'mv1', amount: '480.00' }],
                targets: [{ kind: 'OPEN_ITEM', openItemId: 'oi1', amount: '480.00' }],
            },
            { source: 'AGENT' },
        );
    });
});
