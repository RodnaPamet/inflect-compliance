/**
 * SIDE DOORS TO THE INVOICE EVIDENCE CHAIN (roadmap F5). The chain is a finance
 * reviewer's, a person, never a key. This asks every other way out of CRM for
 * it, through the REAL routes and the real `/api/mcp`, with the session alone
 * mocked: search, the sales report with its records and CSV exports, the
 * pipeline report, the migration export, the owner's export, the finance
 * queue, an entry's own page, and CRM's agent tools.
 *
 * Asked by a seller without finance review, by an API key carrying every scope
 * and made BY a finance reviewer, by an agent's key, and, for the owner's
 * export, by the owner.
 *
 * WHAT COUNTS AS A LEAK, in any answer, refusals included:
 *   - a gap code, a next step or a field only the chain has;
 *   - THE HIDDEN ENTRY: one whose account was made private after finance took
 *     it. Finance's sheet lists it and nobody else sees its deal, so its ids and
 *     its customer must appear nowhere else.
 *   - WHAT A CUSTOMER PAID (owner decision, 31 December 2026): how much is
 *     unpaid or settled on an invoice. Whether it is paid, partly paid or
 *     unpaid is everybody's who sees the deal, and the last test asks for it.
 * A seller's own entries are theirs to open, so an entry's id is no leak: the
 * reports do name them, and that is asserted, so a door is known to have been
 * open when nothing came through.
 */
jest.mock('@/lib/crm/accounting/resolve', () => jest.requireActual('../helpers/crm-finance-workspace').fixtureAccounting());
const authMock = jest.fn();
let sessionId: string | null = null;
jest.mock('@/auth', () => ({ __esModule: true, auth: () => authMock(), authOptions: {}, signOut: jest.fn() }));
jest.mock('@/lib/security/session-tracker', () => ({
    ...jest.requireActual('@/lib/security/session-tracker'),
    currentSessionIdOf: async () => sessionId,
    currentSessionIdFromCookies: async () => sessionId,
}));

import { randomUUID } from 'crypto';
import { readFileSync } from 'fs';
import path from 'path';
import { NextRequest } from 'next/server';
import { Role, type PrismaClient } from '@prisma/client';

import { ageEvidenceRecord, makeEvidenceRecord, type EvidenceRecordKind } from '../helpers/crm-evidence-chain-records';
import { command, minutesAgo, openCrmFinanceWorkspace, type CrmFinanceWorkspace } from '../helpers/crm-finance-workspace';
import { previewAndCommitHandoff } from '../helpers/crm-invoice-handoff';
import { deleteAuditRowsForUsers } from '../helpers/audit-cleanup';
import { prismaTestClient } from '../helpers/db';
import { REPO_ROOT, repoRelativeFiles } from '../helpers/repo-files';
import { generateApiKey } from '@/lib/auth/api-key-auth';
import { hashForLookup } from '@/lib/security/encryption';
import { CRM_EVIDENCE_GAP_CODES, CRM_EVIDENCE_NEXT_STEPS } from '@/lib/crm/invoice-evidence-chain';
import { CRM_MIGRATION_KINDS } from '@/lib/crm/migration';
import { CRM_SALES_METRIC_IDS } from '@/lib/crm/sales-metrics';
import { CRM_EXPORT_KINDS } from '@/lib/modules/crm/exports';
import { MCP_MODULE_READ_TOOL_NAMES } from '@/lib/mcp/tool-catalogue';
import { createCrmAccount, updateCrmAccount } from '@/app-layer/usecases/crm/accounts';
import { createCrmDeal } from '@/app-layer/usecases/crm/deals';
import { getCrmInvoiceIntent, offerCrmInvoiceIntents } from '@/app-layer/usecases/crm/invoice-intents';
import { recordCrmInvoiceBalanceCheck } from '@/app-layer/usecases/crm/invoice-status';
import { getCrmInvoiceEvidenceChain, type CrmEvidenceGapView } from '@/app-layer/usecases/crm/invoice-evidence-chain';
import { POST as mcpPost } from '@/app/api/mcp/route';
import * as chainRoute from '@/app/api/t/[tenantSlug]/crm/finance/evidence-chain/route';
import * as queueRoute from '@/app/api/t/[tenantSlug]/crm/finance/intents/route';
import * as entryRoute from '@/app/api/t/[tenantSlug]/crm/finance/intents/[intentId]/route';
import * as handoffsRoute from '@/app/api/t/[tenantSlug]/crm/finance/handoffs/route';
import * as handoffRoute from '@/app/api/t/[tenantSlug]/crm/finance/handoffs/[batchId]/route';
import * as handoffFileRoute from '@/app/api/t/[tenantSlug]/crm/finance/handoffs/[batchId]/download/route';
import * as quoteRoute from '@/app/api/t/[tenantSlug]/crm/quotes/[quoteId]/route';
import * as timelineRoute from '@/app/api/t/[tenantSlug]/crm/accounts/[accountId]/timeline/route';
import * as accountRoute from '@/app/api/t/[tenantSlug]/crm/accounts/[accountId]/route';
import * as notificationsRoute from '@/app/api/t/[tenantSlug]/notifications/route';
import * as crmSearchRoute from '@/app/api/t/[tenantSlug]/crm/search/route';
import * as searchRoute from '@/app/api/t/[tenantSlug]/search/route';
import * as dealsRoute from '@/app/api/t/[tenantSlug]/crm/deals/route';
import * as metricsRoute from '@/app/api/t/[tenantSlug]/crm/reports/metrics/route';
import * as metricRecordsRoute from '@/app/api/t/[tenantSlug]/crm/reports/metrics/[metricId]/records/route';
import * as metricExportRoute from '@/app/api/t/[tenantSlug]/crm/reports/metrics/[metricId]/export/route';
import * as pipelineReportRoute from '@/app/api/t/[tenantSlug]/crm/reports/pipeline/route';
import * as migrationExportRoute from '@/app/api/t/[tenantSlug]/crm/migration/export/route';
import * as migrationSummaryRoute from '@/app/api/t/[tenantSlug]/crm/migration/summary/route';
import * as moduleExportRoute from '@/app/api/t/[tenantSlug]/admin/module-exports/[moduleId]/route';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);

const DAY = 86_400_000;
const HIDDEN_CUSTOMER = 'Скрит Клиент ООД';
let w: CrmFinanceWorkspace;
/** Sells here, owns nothing of the hidden entry, holds no finance review. */
let colleague = '';
const key = { everything: '', agent: '' };
/** Finance took it, then its account was made private: the sheet is the only list it is on. */
const hidden = { accountId: '', dealId: '', quoteId: '', revisionId: '', intentId: '' };
let batchId = '';
let gaps: CrmEvidenceGapView[] = [];

type Handler = (req: NextRequest, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;
type Door = [name: string, module: { GET: unknown }, url: string, params?: Record<string, string>];
type Asker = 'seller' | 'owner' | 'key' | 'agentKey';

async function signIn(userId: string): Promise<void> {
    sessionId = `evdoor-${userId}`;
    await prisma.userSession.upsert({
        where: { sessionId }, update: {},
        create: { sessionId, userId, tenantId: w.tenantId, expiresAt: new Date(Date.now() + 3_600_000) },
    });
    authMock.mockResolvedValue({
        user: {
            id: userId, tenantId: w.tenantId, role: 'EDITOR', mfaPending: false, mfaPendingTenantIds: [], signInMethod: 'oauth',
            memberships: [{ slug: w.tenantId, role: 'EDITOR', tenantId: w.tenantId }], membershipsTruncated: false,
        },
    });
}

async function ask(asker: Asker, [, module, url, params = {}]: Door): Promise<{ status: number; text: string }> {
    let bearer: string | null = null;
    if (asker === 'seller' || asker === 'owner') await signIn(asker === 'seller' ? colleague : w.user.finance);
    else {
        authMock.mockResolvedValue(null);
        sessionId = null;
        bearer = asker === 'key' ? key.everything : key.agent;
    }
    const req = new NextRequest(`http://localhost/api/t/${w.tenantId}/${url}`, bearer ? { headers: { authorization: `Bearer ${bearer}` } } : {});
    const res = await (module.GET as Handler)(req, { params: Promise.resolve({ tenantSlug: w.tenantId, ...params }) });
    return { status: res.status, text: await res.text() };
}

/** What of the chain a text carries. The sheet's own words, and the entry only it lists. */
function leaked(text: string): string[] {
    const words = [...CRM_EVIDENCE_GAP_CODES, ...CRM_EVIDENCE_NEXT_STEPS].filter((word) => new RegExp(`\\b${word}\\b`).test(text));
    const fields = ['openOffers', 'reconcileCut', 'offersCut', 'cutReads', 'ageDays', 'mayAct', 'lastUnread'].filter((f) => text.includes(`"${f}"`));
    const entry = [...Object.entries(hidden).map(([k, v]) => [`hidden ${k}`, v]), ['hidden customer', HIDDEN_CUSTOMER]].filter(([, v]) => text.includes(v)).map(([k]) => k);
    return [...words, ...fields, ...entry];
}

const KIND_OF_GAP: EvidenceRecordKind[] = ['UNKNOWN', 'SECOND_NUMBER', 'HANDED_OFF', 'REFUSED', 'ACCEPTED', 'LINKED', 'HANDED_OFF_ALTERED', 'ERP_ALSO_ISSUED'];

beforeAll(async () => {
    w = await openCrmFinanceWorkspace(prisma, 'evdoor');
    const { tenantId } = w;
    const old = new Date(Date.now() - 20 * DAY);
    for (const kind of KIND_OF_GAP) await ageEvidenceRecord(prisma, await makeEvidenceRecord(prisma, w, kind), old);

    const seller = await w.sellerCtx();
    const finance = await w.financeCtx();
    hidden.accountId = (await createCrmAccount(seller, { name: HIDDEN_CUSTOMER })).id;
    hidden.dealId = (await createCrmDeal(seller, { accountId: hidden.accountId, title: 'Quiet deal', amount: '7900' })).deal.id;
    Object.assign(hidden, await w.accepted(hidden.dealId));
    const { rows } = await offerCrmInvoiceIntents(seller, { revisionIds: [hidden.revisionId] });
    hidden.intentId = rows[0].intent!.id;
    batchId = (await previewAndCommitHandoff(finance, { intentIds: [hidden.intentId], commandId: command() })).batch.id;
    // Issued, so the sales report's invoices would name it too if it were anybody's to see.
    await w.typeReference((await getCrmInvoiceIntent(finance, hidden.intentId)).intent);
    await ageEvidenceRecord(prisma, { intentId: hidden.intentId }, old);
    const { version } = await prisma.crmAccount.findUniqueOrThrow({ where: { id: hidden.accountId }, select: { version: true } });
    await updateCrmAccount(seller, hidden.accountId, { version, visibility: 'PRIVATE' });

    const email = `${tenantId}-colleague@example.test`;
    colleague = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: 'evdoor colleague' } })).id;
    await prisma.tenantMembership.create({ data: { tenantId, userId: colleague, role: Role.EDITOR } });

    const aiSystem = await prisma.aiSystem.create({ data: { tenantId, name: 'evdoor host', ownerUserId: w.user.finance } });
    const agent = await prisma.registeredAgent.create({
        data: {
            tenantId, aiSystemId: aiSystem.id, name: 'evdoor agent', autonomyLevel: 2, dataAccessScope: 'READ_TENANT_DATA', reversibility: 'REVERSIBLE',
            provenance: 'FIRST_PARTY', ownerUserId: w.user.finance, status: 'ACTIVE', riskTier: 'LOW', riskTierScoredAt: new Date(),
        },
    });
    await prisma.registeredAgentTool.createMany({
        data: MCP_MODULE_READ_TOOL_NAMES.CRM.map((toolName) => ({ tenantId, agentId: agent.id, toolName, grantedByUserId: w.user.finance })),
    });
    // Both made by the finance reviewer: a key never inherits the review from its maker.
    const mint = async (scopes: string[], agentId?: string) => {
        const { plaintext, keyHash, keyPrefix } = generateApiKey();
        await prisma.tenantApiKey.create({ data: { tenantId, name: randomUUID(), keyPrefix, keyHash, scopes, createdById: w.user.finance, agentId } });
        return plaintext;
    };
    key.everything = await mint(['*']);
    key.agent = await mint(['mcp:read', 'crm:read', 'crm:write', 'crm:admin'], agent.id);

    const chain = await getCrmInvoiceEvidenceChain(finance);
    if (chain.status !== 'COMPLETE') throw new Error(`the chain answered ${chain.status}`);
    gaps = chain.gaps;
});

afterAll(async () => {
    const inTenant = { where: { tenantId: w.tenantId } };
    await prisma.userSession.deleteMany({ where: { sessionId: { startsWith: 'evdoor-' } } });
    await prisma.registeredAgentTool.deleteMany(inTenant);
    await prisma.tenantApiKey.deleteMany(inTenant);
    await prisma.registeredAgent.deleteMany(inTenant);
    await prisma.aiSystem.deleteMany(inTenant);
    await w.cleanup();
    await deleteAuditRowsForUsers(prisma, [colleague]);
    await prisma.user.delete({ where: { id: colleague } });
    await prisma.$disconnect();
});

it('finance sees every kind of gap, and the entry nobody else can open: there is something to leak', () => {
    expect(new Set(gaps.map((g) => g.code))).toEqual(new Set(CRM_EVIDENCE_GAP_CODES));
    expect(gaps.filter((g) => g.intentId === hidden.intentId)).toMatchObject([{ code: 'LINKED_NO_RECORD', next: 'RECORD_STANDING', buyerName: HIDDEN_CUSTOMER }]);
    expect(leaked(JSON.stringify({ gaps }))).toEqual(expect.arrayContaining([...CRM_EVIDENCE_GAP_CODES, 'hidden intentId', 'hidden customer']));
});

/** An issued entry at the team's account, which the sales report names to everybody. */
const shownEntry = () => gaps.find((g) => g.code === 'LINKED_NO_RECORD' && g.intentId !== hidden.intentId)!.intentId!;

/** The doors that are finance's own: refused, and the refusal says nothing. */
const financeDoors = (): Door[] => [
    ['the chain', chainRoute, 'crm/finance/evidence-chain'],
    ['the finance queue', queueRoute, 'crm/finance/intents'],
    ['the handoffs', handoffsRoute, 'crm/finance/handoffs'],
    ['one handoff', handoffRoute, `crm/finance/handoffs/${batchId}`, { batchId }],
    ['its file', handoffFileRoute, `crm/finance/handoffs/${batchId}/download`, { batchId }],
];
/** Every door a seller or a key does hold. */
const openDoors = (): Door[] => {
    const own = gaps.find((g) => g.code === 'ATTEMPT_UNRESOLVED')!.intentId!;
    const quoteId = gaps.find((g) => g.code === 'ACCEPTED_NOT_OFFERED')!.quoteId!;
    return [
        ['one entry', entryRoute, `crm/finance/intents/${own}`, { intentId: own }],
        ['one quote', quoteRoute, `crm/quotes/${quoteId}`, { quoteId }],
        ['the deals', dealsRoute, 'crm/deals?outcome=all&limit=100'],
        ...['Пример', 'Скрит', gaps[0].quoteReference].flatMap((q): Door[] => [
            [`CRM search for ${q}`, crmSearchRoute, `crm/search?q=${encodeURIComponent(q)}`],
            [`search for ${q}`, searchRoute, `search?q=${encodeURIComponent(q)}`],
        ]),
        ['the sales report', metricsRoute, 'crm/reports/metrics?days=366'],
        ['the pipeline report', pipelineReportRoute, 'crm/reports/pipeline'],
        ...CRM_SALES_METRIC_IDS.flatMap((metricId): Door[] => [
            [`${metricId} records`, metricRecordsRoute, `crm/reports/metrics/${metricId}/records?days=366`, { metricId }],
            [`${metricId} CSV`, metricExportRoute, `crm/reports/metrics/${metricId}/export?days=366`, { metricId }],
        ]),
    ];
};
/** `crm.import`: a sales manager's or a key's, not a seller's. */
const migrationDoors = (): Door[] => [
    ['the migration summary', migrationSummaryRoute, 'crm/migration/summary'],
    ...CRM_MIGRATION_KINDS.map((kind): Door => [`migration ${kind}`, migrationExportRoute, `crm/migration/export?kind=${kind}&take=500`]),
];
const ownerExportDoors = (): Door[] =>
    CRM_EXPORT_KINDS.map((kind): Door => [`owner export ${kind}`, moduleExportRoute, `admin/module-exports/CRM?kind=${kind}`, { moduleId: 'CRM' }]);

async function sweep(asker: Asker, doors: Door[], status: number): Promise<string> {
    let all = '';
    for (const door of doors) {
        const answer = await ask(asker, door);
        expect({ door: door[0], status: answer.status, leaked: leaked(answer.text) }).toEqual({ door: door[0], status, leaked: [] });
        all += answer.text;
    }
    return all;
}

it.each(['seller', 'key'] as const)('a %s without finance review: finance’s own doors are shut, and every other says nothing of the chain', async (asker) => {
    await sweep(asker, [...financeDoors(), ...ownerExportDoors()], 403);
    const answers = await sweep(asker, openDoors(), 200);
    // The doors were open: the entries at the team's account are in what came back.
    expect(answers).toContain(shownEntry());
    expect(answers).toContain('Пример Трейд ООД');
    const migrated = await sweep(asker, migrationDoors(), asker === 'seller' ? 403 : 200);
    if (asker === 'key') expect(migrated).toContain('Пример Трейд ООД');

    // The hidden entry asked for by name is as absent as one that never was.
    const entry = await ask(asker, ['the hidden entry', entryRoute, `crm/finance/intents/${hidden.intentId}`, { intentId: hidden.intentId }]);
    const nobody = await ask(asker, ['no entry', entryRoute, 'crm/finance/intents/cmissing0000000000000000', { intentId: 'cmissing0000000000000000' }]);
    expect([entry.status, nobody.status]).toEqual([404, 404]);
    expect(leaked(entry.text)).toEqual([]);
});

it('the owner’s export of CRM’s records carries none of it, though the owner may read the chain', async () => {
    expect(await sweep('owner', ownerExportDoors(), 200)).toContain('Пример Трейд ООД');
});

/** The agent's call of one CRM tool, and what it answered. */
async function callAgentTool(name: string, args: Record<string, unknown>): Promise<string> {
    const res = await mcpPost(new NextRequest('http://localhost/api/mcp', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${key.agent}` },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
    }), { params: Promise.resolve({}) } as never);
    return JSON.parse(await res.text()).result.content[0].text;
}

it('an agent: its key is refused the chain at REST, and none of CRM’s agent tools returns any of it', async () => {
    await sweep('agentKey', financeDoors(), 403);

    const rpc = async (body: Record<string, unknown>) => {
        const res = await mcpPost(new NextRequest('http://localhost/api/mcp', {
            method: 'POST',
            headers: { 'content-type': 'application/json', authorization: `Bearer ${key.agent}` },
            body: JSON.stringify({ jsonrpc: '2.0', id: 1, ...body }),
        }), { params: Promise.resolve({}) } as never);
        return { status: res.status, text: await res.text() };
    };
    const offered = JSON.parse((await rpc({ method: 'tools/list' })).text).result.tools as Array<{ name: string }>;
    const crmTools = offered.map((t) => t.name).filter((name) => name.startsWith('crm_')).sort();
    // A tool added to CRM fails here until it is asked below.
    const calls: Record<string, Array<Record<string, unknown>>> = {
        crm_get_sales_metrics: [{ days: 366 }],
        crm_list_deals: [{ outcome: 'all', limit: 100 }, { outcome: 'all', q: 'Скрит' }],
        crm_list_sales_metric_records: CRM_SALES_METRIC_IDS.map((metricId) => ({ metricId, days: 366, limit: 100 })),
    };
    expect(crmTools).toEqual(Object.keys(calls).sort());
    expect([...MCP_MODULE_READ_TOOL_NAMES.CRM].sort()).toEqual(crmTools);

    let answers = JSON.stringify(offered);
    for (const [name, asked] of Object.entries(calls)) {
        for (const args of asked) {
            const { status, text } = await rpc({ method: 'tools/call', params: { name, arguments: args } });
            expect({ name, args, status, answered: 'result' in JSON.parse(text) }).toEqual({ name, args, status: 200, answered: true });
            answers += JSON.parse(text).result.content[0].text;
        }
    }
    expect(leaked(answers)).toEqual([]);
    expect(answers).toContain(shownEntry());
});

describe('what a customer paid', () => {
    /** €7,900.00 with €2,345.67 unpaid, so €5,554.33 settled: figures nothing else in the workspace has. */
    const AMOUNTS = /2[ ,.\u00a0]?345[.,]67|5[ ,.\u00a0]?554[.,]33|\b234567\b|\b555433\b/;
    let intentId = '';
    let quoteId = '';

    beforeAll(async () => {
        const record = await makeEvidenceRecord(prisma, w, 'LINKED');
        intentId = 'intentId' in record ? record.intentId : '';
        const finance = await w.financeCtx();
        const read = await recordCrmInvoiceBalanceCheck(finance, intentId, { unpaid: '2345.67', sourceTimestamp: minutesAgo(1), commandId: command() });
        // There is something to leak, and finance is given it.
        expect(read.status.dimensions.payment).toMatchObject({ state: 'PARTIAL', unpaidMinor: 234_567, settledMinor: 555_433 });
        const entry = await getCrmInvoiceIntent(finance, intentId);
        expect(JSON.stringify(entry)).toMatch(AMOUNTS);
        quoteId = entry.intent.quoteId;
    });

    const doors = (): Door[] => [
        ['the entry', entryRoute, `crm/finance/intents/${intentId}`, { intentId }],
        ['its quote', quoteRoute, `crm/quotes/${quoteId}`, { quoteId }],
        ['its customer', accountRoute, `crm/accounts/${w.accountId}`, { accountId: w.accountId }],
        ['its timeline', timelineRoute, `crm/accounts/${w.accountId}/timeline`, { accountId: w.accountId }],
        ...openDoors(),
    ];

    it.each(['seller', 'key'] as const)('a %s is told the invoice is partly paid, and no door gives an amount', async (asker) => {
        const said: Record<string, string> = {};
        for (const door of doors()) {
            const { status, text } = await ask(asker, door);
            expect({ door: door[0], status, amount: AMOUNTS.exec(text)?.[0] ?? null }).toEqual({ door: door[0], status: 200, amount: null });
            said[door[0]] = text;
        }
        expect(JSON.parse(said['the entry']).status).toMatchObject({ amounts: 'FINANCE_ONLY', dimensions: { payment: { state: 'PARTIAL', unpaidMinor: null, settledMinor: null } } });
        expect(JSON.parse(said['its quote']).finance.invoice).toMatchObject({ payment: 'PARTIAL', stale: false, voided: false });
        expect(JSON.parse(said['the sales report']).metrics.outstanding_invoices).toMatchObject({ amounts: 'FINANCE_ONLY', partlyPaid: 1, outstanding: null, settled: null });
        expect(said['outstanding_invoices records']).toContain('"PARTIAL"');
        expect(said['outstanding_invoices CSV'].split('\n')[0]).not.toMatch(/unpaid|settled/);
        expect(said['outstanding_invoices CSV']).toContain('PARTIAL');
        if (asker === 'key') {
            for (const door of migrationDoors()) expect((await ask(asker, door)).text).not.toMatch(AMOUNTS);
        } else {
            const bell = await ask(asker, ['the bell', notificationsRoute, 'notifications']);
            expect(bell.status).toBe(200);
            expect(bell.text).not.toMatch(AMOUNTS);
        }
    });

    it('an agent’s tools say it is partly paid, and no amount', async () => {
        const figures = await callAgentTool('crm_get_sales_metrics', { days: 366 });
        const records = await callAgentTool('crm_list_sales_metric_records', { metricId: 'outstanding_invoices', limit: 100 });
        expect(`${figures}${records}`).not.toMatch(AMOUNTS);
        expect(JSON.parse(figures).metrics.outstanding_invoices).toMatchObject({ amounts: 'FINANCE_ONLY', partlyPaid: 1 });
        const page = JSON.parse(records) as { amounts: string; items: Array<{ intentId: string }> };
        expect(page.amounts).toBe('FINANCE_ONLY');
        expect(page.items.find((i) => i.intentId === intentId)).toMatchObject({ payment: 'PARTIAL', unpaid: null, settled: null });
    });

    it('the owner’s migration export carries no amount paid either', async () => {
        for (const door of ownerExportDoors()) {
            const { status, text } = await ask('owner', door);
            expect({ door: door[0], status, amount: AMOUNTS.exec(text)?.[0] ?? null }).toEqual({ door: door[0], status: 200, amount: null });
        }
    });
});

it('only the chain’s route asks for the chain’s answer: no tool, search, report or export does', () => {
    const callers = repoRelativeFiles()
        .filter((f) => /^src\/.*\.tsx?$/.test(f))
        .filter((f) => /\b(?:getCrmInvoiceEvidenceChain|evidenceChainVerdict)\(/.test(readFileSync(path.join(REPO_ROOT, f), 'utf8')));
    expect(callers.sort()).toEqual([
        'src/app-layer/usecases/crm/invoice-evidence-chain.ts',
        'src/app/api/t/[tenantSlug]/crm/finance/evidence-chain/route.ts',
        'src/lib/crm/invoice-evidence-chain.ts',
    ]);
});
