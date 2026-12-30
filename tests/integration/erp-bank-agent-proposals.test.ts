/**
 * P20.2b — AN AGENT PROPOSES A BANK MATCH THROUGH THE ONE PROPOSAL QUEUE
 * (Inflect Business, U25), against the real database with row-level security
 * live.
 *
 * What the part carries:
 *
 *   1. READING the bank as an agent takes the restricted `erp.bank_view` key
 *      (owner decision U20) on the run's OWN authority. A person who holds it
 *      reads through the screens' usecases; a person without it, every API key
 *      (`*` included, and a key whose creator holds it), another workspace and
 *      a workspace without ERP read nothing;
 *   2. PROPOSING queues one PENDING row that holds no word the bank said, and
 *      no rationale, because everybody who may read the books reads the queue;
 *      it creates no match, and what does not add up is refused;
 *   3. APPROVING stages ONE match as the approver, marked as an agent's, for a
 *      DIFFERENT person to decide. It posts and settles nothing, and a retried
 *      apply stages no second match;
 *   4. REJECTING leaves the transaction as it was;
 *   5. THE BRAKE stops proposing and approving, and a row stays decidable.
 */
let mockMatchingActive = true;
jest.mock('@/lib/erp/bank-brake', () => Object.defineProperty({ ...jest.requireActual('@/lib/erp/bank-brake') }, 'ERP_BANK_MATCHING_ACTIVE', { enumerable: true, get: () => mockMatchingActive }));

import { randomUUID } from 'crypto';
import { NextRequest } from 'next/server';
import { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld, reasonOf, type LedgerPerson } from '../helpers/erp-ledger-fixture';
import { bankBook, bankTables, cmd, IBAN_BUYER, IBAN_MAIN, importLines, postedInvoice, type BankBook } from '../helpers/erp-bank-fixture';
import { POST } from '@/app/api/mcp/route';
import { scanInjection } from '@/app-layer/ai/guard';
import { joinTexts, stringEdges } from '@/app-layer/ai/guard/own-texts';
import { generateApiKey } from '@/lib/auth/api-key-auth';
import { resolveMcpInvocation } from '@/lib/mcp/auth';
import { loadableReadTools, runReadTool } from '@/lib/mcp/tools/registry';
import { loadableProposeTools, runProposeTool } from '@/lib/mcp/tools/propose-tools';
import { moduleProposalAction } from '@/lib/modules/agent-proposals';
import {
    MODULE_PROPOSAL_APPROVER_NEEDS_KEY, MODULE_PROPOSAL_NOT_EDITABLE, approveAgentProposal, createAgentProposal, getAgentProposal, listAgentProposals, rejectAgentProposal,
} from '@/app-layer/usecases/agent-proposals';
import { buildProposalDiffs } from '@/app-layer/usecases/agent-proposal-diff';
import { getErpBankMatch, listErpBankMovements, proposeErpBankMatch, rejectErpBankMatch } from '@/app-layer/usecases/erp/bank-matches';
import { approveErpBankMatch } from '@/app-layer/usecases/erp/bank-match-posting';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(180_000);
const w = ledgerWorld(prisma, 'erpbap');
const LIST = 'erp_list_unmatched_bank_transactions';
const SUGGEST = 'erp_suggest_bank_matches';
const PROPOSE = 'erp_propose_bank_match';
const TOOLS = [LIST, SUGGEST, PROPOSE];
/** Every text the bank gave, none of which the queue may hold. */
const BANK_SAID = ['ZEPHYR PAYER', 'QUARTZ REMITTANCE', 'WALNUT NARRATIVE', 'BANKREF-FULL', IBAN_BUYER, IBAN_MAIN];
let b: BankBook;
let first: Awaited<ReturnType<typeof postedInvoice>>;
let second: typeof first;
const mv: Record<string, string> = {};

const ctxOf = (who: LedgerPerson, tenant = w.T1) => w.ctxOf(tenant, who);
const item = (over: Record<string, unknown> = {}) => ({
    bookId: b.bookId, bankTransactionId: mv['BANKREF-FULL'], openItems: [{ openItemId: first.item.id, amount: '480.00' }], ...over,
});
const queue = async (who: LedgerPerson, over: Record<string, unknown> = {}, tenant = w.T1): Promise<string> =>
    (await createAgentProposal(await ctxOf(who, tenant), { kind: 'MODULE', moduleAction: { module: 'ERP', action: 'bank_match' }, payload: item(over), policyCardVersion: 0, rationale: 'ZEPHYR PAYER paid this' })).id;
const matches = () => prisma.erpBankMatch.count({ where: { tenantId: w.T1 } });
const books = async () => ({
    journals: await prisma.erpJournal.count({ where: { tenantId: w.T1 } }),
    allocations: await prisma.erpAllocation.count({ where: { tenantId: w.T1 } }),
    items: await prisma.erpOpenItem.count({ where: { tenantId: w.T1 } }),
});
const statusOf = async (id: string) => (await prisma.agentProposal.findUniqueOrThrow({ where: { id }, select: { status: true } })).status;

async function seedKey(tenantId: string, createdById: string, scopes: string[]): Promise<string> {
    const aiSystem = await prisma.aiSystem.create({ data: { tenantId, name: `Bank helper host ${randomUUID().slice(0, 6)}`, ownerUserId: createdById } });
    const agent = await prisma.registeredAgent.create({
        data: {
            tenantId, aiSystemId: aiSystem.id, name: `Bank helper ${randomUUID().slice(0, 6)}`, autonomyLevel: 2, dataAccessScope: 'READ_TENANT_DATA', reversibility: 'REVERSIBLE',
            provenance: 'FIRST_PARTY', ownerUserId: createdById, status: 'ACTIVE', riskTier: 'LOW', riskTierScoredAt: new Date(),
        },
    });
    await prisma.registeredAgentTool.createMany({ data: TOOLS.map((toolName) => ({ tenantId, agentId: agent.id, toolName, grantedByUserId: createdById })) });
    const { plaintext, keyHash, keyPrefix } = generateApiKey();
    await prisma.tenantApiKey.create({ data: { tenantId, name: `bank-${randomUUID().slice(0, 6)}`, keyPrefix, keyHash, scopes, createdById, agentId: agent.id } });
    return plaintext;
}

type RpcReply = { result?: { tools?: Array<{ name: string }>; content?: Array<{ text: string }>; isError?: boolean }; error?: { code: number; message: string } };
async function rpc(token: string, method: string, params?: unknown): Promise<RpcReply> {
    const req = new NextRequest('http://localhost/api/mcp', {
        method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, ...(params ? { params } : {}) }),
    });
    const res = await POST(req, { params: Promise.resolve({}) } as never);
    expect(res.status).toBe(200);
    return (await res.json()) as RpcReply;
}

beforeAll(async () => {
    await w.setUp();
    b = await bankBook(prisma, w, { opening: '1000.00' });
    for (const tenantId of w.tenants) await prisma.tenantSecuritySettings.create({ data: { tenantId, requireRegisteredAgent: false, aiGuardMode: 'AUDIT' } });
    const clerk = await ctxOf('clerk');
    first = await postedInvoice(prisma, clerk, b);
    second = await postedInvoice(prisma, clerk, b, 20000);
    await importLines(clerk, b, {
        from: '2026-02-01', to: '2026-02-28', opening: '1000.00', closing: '2020.00',
        lines: [
            { day: '2026-02-10', amount: '480,00', id: 'BANKREF-FULL', reference: `QUARTZ REMITTANCE ${first.doc.documentNumber}`, details: 'WALNUT NARRATIVE', payer: 'ZEPHYR PAYER', account: IBAN_BUYER },
            { day: '2026-02-11', amount: '300,00', id: 'PART' },
            { day: '2026-02-12', amount: '240,00', id: 'SPARE' },
        ],
    });
    for (const m of await prisma.erpBankMovement.findMany({ where: { tenantId: w.T1 } })) mv[m.externalTransactionId as string] = m.id;
});
afterEach(() => { mockMatchingActive = true; });
afterAll(async () => {
    await w.tearDown([
        (q) => prisma.agentProposalApproval.deleteMany(q),
        (q) => prisma.agentProposal.deleteMany(q),
        (q) => prisma.notification.deleteMany(q),
        (q) => prisma.registeredAgentTool.deleteMany(q),
        (q) => prisma.tenantApiKey.deleteMany(q),
        (q) => prisma.registeredAgent.deleteMany(q),
        (q) => prisma.aiSystem.deleteMany(q),
        (q) => prisma.tenantSecuritySettings.deleteMany(q),
        (q) => prisma.tenantModuleOptOut.deleteMany(q),
        ...bankTables(prisma),
    ]);
    await prisma.$disconnect();
});

describe('who may use the tools', () => {
    it('a person’s run reads the bank as that person, through the bank screens', async () => {
        const inv = await resolveMcpInvocation(await ctxOf('clerk'));
        expect(loadableReadTools(inv).map((t) => t.name)).toEqual(expect.arrayContaining([LIST, SUGGEST]));
        expect(loadableProposeTools(inv).map((t) => t.name)).toContain(PROPOSE);
        const list = JSON.stringify(await runReadTool(inv, LIST, { bookId: b.bookId, bankAccountId: b.bankAccountId }));
        expect(list).toContain(mv['BANKREF-FULL']);
        const suggested = JSON.stringify(await runReadTool(inv, SUGGEST, { bankTransactionId: mv['BANKREF-FULL'] }));
        expect(suggested).toContain(first.item.id);
        // The ranking read the reference; the agent, and so the model provider, gets the reason and not the text.
        expect(suggested).toContain('REFERENCE');
        expect(BANK_SAID.filter((text) => list.includes(text) || suggested.includes(text))).toEqual([]);
        // And the AI Guard lets both through to the model: neither has a key it takes for a forgery (#6958).
        for (const [name, args] of [[LIST, { bookId: b.bookId }], [SUGGEST, { bankTransactionId: mv['BANKREF-FULL'] }]] as const) {
            const { text, edges } = joinTexts((await runReadTool(inv, name, args)).content.map((block) => ('text' in block ? block.text : '')), stringEdges);
            expect({ name, verdict: scanInjection(text, edges).verdict }).toEqual({ name, verdict: 'clean' });
        }
        await expect(runReadTool(inv, LIST, { bookId: b.bookId, tenantId: w.T2 })).rejects.toBeDefined();
    });

    it('a person who may read the books and was given no bank key is refused every tool', async () => {
        const reader = await ctxOf('reader');
        expect(reader.appPermissions.erp_accounting.view).toBe(true);
        const inv = await resolveMcpInvocation(reader);
        await expect(runReadTool(inv, LIST, { bookId: b.bookId })).rejects.toBeDefined();
        await expect(runReadTool(inv, SUGGEST, { bankTransactionId: mv['BANKREF-FULL'] })).rejects.toBeDefined();
        await expect(runProposeTool(inv, PROPOSE, { items: [item()] })).rejects.toBeDefined();
        expect(await prisma.agentProposal.count({ where: { tenantId: w.T1 } })).toBe(0);
    });

    it.each([[['mcp:read', 'mcp:propose', 'erp_accounting:read']], [['mcp:read', 'mcp:propose', 'erp_accounting:read', 'erp_accounting:write']], [['*']]])(
        'an agent’s API key scoped %j reads and proposes nothing, though its creator holds the bank key',
        async (scopes) => {
            const token = await seedKey(w.T1, w.user.clerk, scopes);
            const calls: Array<[string, unknown]> = [
                [LIST, { bookId: b.bookId }], [SUGGEST, { bankTransactionId: mv['BANKREF-FULL'] }], [PROPOSE, { items: [item()] }],
            ];
            for (const [name, args] of calls) {
                const reply = await rpc(token, 'tools/call', { name, arguments: args });
                // A refused permission, never an argument or a lookup that failed.
                expect(reply.error?.message).toMatch(/^Permission denied$|^You do not have (permission|access)/);
                expect(reply.result).toBeUndefined();
                for (const text of BANK_SAID) expect(JSON.stringify(reply)).not.toContain(text);
            }
            expect(await prisma.agentProposal.count({ where: { tenantId: w.T1 } })).toBe(0);
        },
    );

    it('another workspace’s person, holding the bank key there, reaches nothing of this one', async () => {
        const inv = await resolveMcpInvocation(await ctxOf('owner2', w.T2));
        await expect(runReadTool(inv, LIST, { bookId: b.bookId })).rejects.toBeDefined();
        await expect(runReadTool(inv, SUGGEST, { bankTransactionId: mv['BANKREF-FULL'] })).rejects.toBeDefined();
        expect(await reasonOf(queue('owner2', {}, w.T2))).toBe('status-404');
        expect(await prisma.agentProposal.count({ where: { tenantId: w.T2 } })).toBe(0);
    });

    it('a workspace without ERP is offered nothing and can queue nothing', async () => {
        const inv = await resolveMcpInvocation(await ctxOf('owner3', w.T3));
        const offered = [...loadableReadTools(inv), ...loadableProposeTools(inv)].map((t) => t.name);
        for (const name of TOOLS) expect(offered).not.toContain(name);
        await expect(queue('owner3', {}, w.T3)).rejects.toBeDefined();
        expect(await prisma.agentProposal.count({ where: { tenantId: w.T3 } })).toBe(0);
    });
});

describe('proposing', () => {
    it('queues one row that holds nothing the bank said, and matches nothing', async () => {
        const before = await books();
        const inv = await resolveMcpInvocation(await ctxOf('clerk'));
        await runProposeTool(inv, PROPOSE, { items: [item()] });
        const row = await prisma.agentProposal.findFirstOrThrow({ where: { tenantId: w.T1, kind: 'MODULE' }, orderBy: { createdAt: 'desc' }, select: { id: true, status: true, sourceModule: true, moduleAction: true } });
        expect([row.status, row.sourceModule, row.moduleAction]).toEqual(['PENDING', 'ERP', 'bank_match']);

        // Read by somebody who reads the books and was never given the bank key.
        const reader = await ctxOf('reader');
        const read = await getAgentProposal(reader, row.id);
        expect(JSON.parse(read.payloadJson)).toEqual({
            book: { id: b.bookId, name: 'Synthetic Ltd' }, movementId: mv['BANKREF-FULL'], total: '480.00', currency: 'EUR',
            openItems: [{ openItemId: first.item.id, documentRef: first.doc.documentNumber, counterparty: 'Buyer OOD', amount: '480.00' }],
        });
        const diff = (await buildProposalDiffs(reader, [read])).get(row.id)!;
        for (const text of BANK_SAID) expect(JSON.stringify([read, diff])).not.toContain(text);
        expect(diff.approvalNote).toBe('ERP_bank_match');
        expect(diff.fields.map((f) => [f.field, f.after])).toEqual([
            ['book', 'Synthetic Ltd'], ['openItems', `${first.doc.documentNumber} · Buyer OOD · 480.00 EUR`], ['total', '480.00 EUR'], ['movementId', mv['BANKREF-FULL']],
        ]);
        expect(await matches()).toBe(0);
        expect(await books()).toEqual(before);
        await rejectAgentProposal(await ctxOf('owner'), row.id);
    });

    it('keeps no rationale: the tool offers none, and one sent anyway is dropped', async () => {
        const inv = await resolveMcpInvocation(await ctxOf('clerk'));
        const tool = loadableProposeTools(inv).find((t) => t.name === PROPOSE)!;
        expect(Object.keys((tool.inputSchema as { properties: object }).properties)).toEqual(['items']);
        const before = new Set((await prisma.agentProposal.findMany({ where: { tenantId: w.T1 }, select: { id: true } })).map((r) => r.id));
        await runProposeTool(inv, PROPOSE, { items: [item()], rationale: 'ZEPHYR PAYER paid this' });
        const [made] = (await prisma.agentProposal.findMany({ where: { tenantId: w.T1 }, select: { id: true } })).filter((r) => !before.has(r.id));
        const read = await getAgentProposal(await ctxOf('owner'), made.id);
        expect(read.rationale ?? null).toBeNull();
        expect(JSON.stringify(read)).not.toContain('ZEPHYR PAYER');
        await rejectAgentProposal(await ctxOf('owner'), made.id);
    });

    it('is not listed to somebody who may not read the books', async () => {
        const id = await queue('clerk');
        const owner = await ctxOf('owner');
        expect((await listAgentProposals(owner, { status: 'PENDING' })).map((p: { id: string }) => p.id)).toContain(id);
        const blind = { ...owner, appPermissions: { ...owner.appPermissions, erp_accounting: { ...owner.appPermissions.erp_accounting, view: false } } };
        expect((await listAgentProposals(blind, { status: 'PENDING' })).map((p: { id: string }) => p.id)).not.toContain(id);
        expect(await reasonOf(getAgentProposal(blind, id))).toBe('status-404');
        await rejectAgentProposal(owner, id);
    });

    it('refuses what does not add up, an item it cannot find and more than an item holds', async () => {
        const before = await prisma.agentProposal.count({ where: { tenantId: w.T1 } });
        const one = (amount: string, openItemId = first.item.id) => ({ openItems: [{ openItemId, amount }] });
        expect(await reasonOf(queue('clerk', one('479.99')))).toBe('ERP_BANK_MATCH_UNBALANCED');
        expect(await reasonOf(queue('clerk', one('480.01')))).toBe('ERP_ALLOCATION_EXCEEDS');
        expect(await reasonOf(queue('clerk', one('-480.00')))).toBe('ERP_ALLOCATION_EXCEEDS');
        expect(await reasonOf(queue('clerk', one('480.001')))).toBe('ERP_AMOUNT_PRECISION');
        expect(await reasonOf(queue('clerk', one('480.00', 'nobody')))).toBe('status-404');
        expect(await reasonOf(queue('clerk', { bankTransactionId: 'nothing' }))).toBe('status-404');
        expect(await reasonOf(queue('clerk', { bookId: 'elsewhere' }))).toBe('status-404');
        expect(await prisma.agentProposal.count({ where: { tenantId: w.T1 } })).toBe(before);
    });
});

describe('approving', () => {
    it('stages one match for a different person to decide, and a retry stages no second', async () => {
        const before = await books();
        const id = await queue('clerk');
        const owner = await ctxOf('owner');
        const outcome = await approveAgentProposal(owner, id);
        expect(outcome.status).toBe('ACCEPTED');
        const match = await getErpBankMatch(await ctxOf('controller'), outcome.createdEntityId as string);
        expect(match).toMatchObject({
            status: 'PROPOSED', source: 'AGENT', cash: '480.00', journalId: null, reasons: expect.arrayContaining(['REFERENCE', 'AMOUNT_EXACT']),
            targets: [{ kind: 'OPEN_ITEM', openNow: '480.00', openAfter: '0.00' }], can: { decide: true },
        });
        // Nothing was posted and no invoice settled, and its approver cannot decide the match they staged.
        expect(await books()).toEqual(before);
        expect(await getErpBankMatch(owner, match.id)).toMatchObject({ can: { decide: false } });

        const stored = JSON.parse((await getAgentProposal(owner, id)).payloadJson);
        expect((await moduleProposalAction('ERP', 'bank_match')!.apply(owner, stored, { proposalId: id })).entityId).toBe(match.id);
        await expect(approveAgentProposal(owner, id)).rejects.toThrow(/already ACCEPTED/);
        expect(await matches()).toBe(1);

        // The match is an ordinary one from here: the second person rejects it.
        await rejectErpBankMatch(await ctxOf('controller'), match.id, { expectedVersion: match.version, rejectionCode: 'WRONG_ITEM' });
        expect(await books()).toEqual(before);
    });

    it('needs the bank key and a person, takes no edits, and each refusal leaves the row pending', async () => {
        const id = await queue('clerk');
        const before = await matches();
        const owner = await ctxOf('owner');
        const blind = { ...owner, appPermissions: { ...owner.appPermissions, erp: { ...owner.appPermissions.erp, bank_view: false } } };
        expect(await reasonOf(approveAgentProposal(blind, id))).toBe(MODULE_PROPOSAL_APPROVER_NEEDS_KEY);
        expect(await reasonOf(approveAgentProposal(await ctxOf('reader'), id))).not.toBe('resolved');
        expect(await reasonOf(approveAgentProposal({ ...owner, apiKeyId: 'key-1' }, id))).not.toBe('resolved');
        expect(await reasonOf(approveAgentProposal(owner, id, { edits: { total: '1.00' } }))).toBe(MODULE_PROPOSAL_NOT_EDITABLE);
        expect(await statusOf(id)).toBe('PENDING');
        expect(await prisma.agentProposalApproval.count({ where: { proposalId: id } })).toBe(0);
        expect(await matches()).toBe(before);
        await rejectAgentProposal(owner, id);
    });
});

describe('rejecting', () => {
    it('leaves the transaction unmatched', async () => {
        const id = await queue('clerk', { bankTransactionId: mv.SPARE, openItems: [{ openItemId: second.item.id, amount: '240.00' }] });
        const before = [await matches(), await books()];
        await rejectAgentProposal(await ctxOf('owner'), id);
        expect(await statusOf(id)).toBe('REJECTED');
        expect([await matches(), await books()]).toEqual(before);
        const open = await listErpBankMovements(await ctxOf('clerk'), b.bookId, { state: 'OPEN' });
        expect(open.items.find((m) => m.id === mv.SPARE)).toMatchObject({ remaining: '240.00', pendingMatchIds: [] });
    });
});

describe('the brake', () => {
    it('stops proposing and approving, and a waiting row can still be read and rejected', async () => {
        const id = await queue('clerk');
        const before = await matches();
        mockMatchingActive = false;
        expect(await reasonOf(queue('clerk'))).toBe('ERP_BANK_MATCHING_PAUSED');
        const owner = await ctxOf('owner');
        expect(await reasonOf(approveAgentProposal(owner, id))).toBe('ERP_BANK_MATCHING_PAUSED');
        expect((await getAgentProposal(owner, id)).status).toBe('PENDING');
        expect(await matches()).toBe(before);
        await rejectAgentProposal(owner, id);
        expect(await statusOf(id)).toBe('REJECTED');
    });
});

test('approving asks the books again: a proposal overtaken by a person’s match stays pending and stages nothing', async () => {
    const id = await queue('clerk', { bankTransactionId: mv.SPARE, openItems: [{ openItemId: second.item.id, amount: '240.00' }] });
    const { match } = await proposeErpBankMatch(await ctxOf('clerk'), b.bookId, {
        commandId: cmd(), movements: [{ movementId: mv.SPARE }], targets: [{ kind: 'OPEN_ITEM', openItemId: second.item.id, amount: '240.00' }],
    });
    await approveErpBankMatch(await ctxOf('controller'), match.id, { expectedVersion: match.version });
    const before = await matches();
    expect(await reasonOf(approveAgentProposal(await ctxOf('owner'), id))).not.toBe('resolved');
    expect(await statusOf(id)).toBe('PENDING');
    expect(await matches()).toBe(before);
});

test('a workspace that switches ERP off no longer shows or approves what it queued', async () => {
    const id = await queue('clerk');
    await prisma.tenantModuleOptOut.create({ data: { tenantId: w.T1, module: 'ERP' } });
    try {
        const owner = await ctxOf('owner');
        expect(owner.heldModules ?? []).not.toContain('ERP');
        expect(await reasonOf(getAgentProposal(owner, id))).toBe('status-404');
        expect(await reasonOf(approveAgentProposal(owner, id))).toBe('status-404');
        expect(await statusOf(id)).toBe('PENDING');
    } finally {
        await prisma.tenantModuleOptOut.deleteMany({ where: { tenantId: w.T1, module: 'ERP' } });
    }
});
