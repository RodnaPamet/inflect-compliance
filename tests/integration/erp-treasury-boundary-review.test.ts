/**
 * P21.H, WHO SEES WHAT AND WHERE (Inflect Business): the boundaries of payments
 * and cash in ERP standing alone, through every one of their route handlers
 * against the real database with row-level security live. The route list is
 * read from disk, so a route added later is asked here or fails the suite.
 *
 * What is held: a salary run shows a reader without the payroll key its count
 * and its total and nothing else; no API key, no other workspace and no
 * workspace without ERP reaches a payment; a read-only term reads and writes
 * nothing; and an accepted declaration to НАП releases no money.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { PrismaClient } from '@prisma/client';
import { NextRequest } from 'next/server';
import type { RequestContext } from '@/app-layer/types';
import { prismaTestClient } from '../helpers/db';
import { deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { makeRequestContext } from '../helpers/make-context';
import { repoRelativeFiles } from '../helpers/repo-files';
import { codeOf } from '../helpers/source-blocks';
import { ledgerWorld, reasonOf, type LedgerPerson } from '../helpers/erp-ledger-fixture';
import { cmd, CODES, grantRestricted } from '../helpers/erp-bank-fixture';
import { PAY_BIC, payDay, payeeIban, paymentBook, paymentTables, TREASURY_KEYS, type PaymentBook } from '../helpers/erp-payment-fixture';
import { resolveTenantContext } from '@/lib/tenant-context';
import { generateApiKey } from '@/lib/auth/api-key-auth';
import { ERP_MANIFEST } from '@/lib/modules/erp/manifest';
import { MODULE_EXPORTERS } from '@/lib/modules/exports';
import { MCP_MODULE_PROPOSE_TOOL_NAMES, MCP_MODULE_READ_TOOL_NAMES } from '@/lib/mcp/tool-catalogue';
import { readModuleAccess } from '@/lib/server/module-grants.server';
import { recordModuleBillingEvent } from '@/app-layer/usecases/module-subscriptions';
import { createErpAccount } from '@/app-layer/usecases/erp/ledger-accounts';
import { createErpPayee, decideErpPayee } from '@/app-layer/usecases/erp/payment-payees';
import { createErpPaymentObligation, decideErpPaymentObligation, listErpPaymentObligations } from '@/app-layer/usecases/erp/payment-obligations';
import { createErpPaymentBatch, listErpPaymentBatches } from '@/app-layer/usecases/erp/payment-batches';
import { decideErpPaymentBatch, submitErpPaymentBatch } from '@/app-layer/usecases/erp/payment-approvals';
import { releaseErpPaymentBatch } from '@/app-layer/usecases/erp/payment-dispatch';
import { readErpCashForecast } from '@/app-layer/usecases/erp/cash-forecast';
import { createErpCashBox, listErpCashBoxes } from '@/app-layer/usecases/erp/cash-boxes';
import { decideErpCashVoucher, proposeErpCashVoucher } from '@/app-layer/usecases/erp/cash-vouchers';
import { SORTS } from '@/app-layer/usecases/erp/owner-export';
import { recordErpCashCount } from '@/app-layer/usecases/erp/cash-counts';
import { proposeErpBankMatch } from '@/app-layer/usecases/erp/bank-matches';
import { approveErpBankMatch } from '@/app-layer/usecases/erp/bank-match-posting';
import { activateNapAuthority, createErpFiling, handOffErpFiling, recordErpFilingOutcome, requestNapAuthority } from '@/app-layer/usecases/erp/filings';
import * as crmAccountsRoute from '@/app/api/t/[tenantSlug]/crm/accounts/route';
import * as controlsRoute from '@/app/api/t/[tenantSlug]/controls/route';
import * as searchRoute from '@/app/api/t/[tenantSlug]/search/route';
import * as booksRoute from '@/app/api/t/[tenantSlug]/erp/books/route';

/**
 * A session is a cookie the edge has checked; here it is the context it gives.
 * The module gate is the real one, asked as the real context builder asks it.
 */
const mockSession = { ctx: null as RequestContext | null, organizationId: null as string | null };
jest.mock('@/app-layer/context', () => {
    const actual = jest.requireActual('@/app-layer/context');
    return {
        ...actual,
        getTenantCtx: async (...args: unknown[]) => {
            const { ctx, organizationId } = mockSession;
            if (!ctx) return actual.getTenantCtx(...args);
            const gate = jest.requireActual('@/lib/server/module-grants.server');
            await gate.assertModuleAdmitsRequest({ id: ctx.tenantId, slug: ctx.tenantSlug, organizationId }, args[1], { userId: ctx.userId });
            return ctx;
        },
    };
});
let mockBillingMode: 'SAAS' | 'SELFHOSTED' = 'SELFHOSTED';
jest.mock('@/lib/billing/billing-mode', () => ({ getBillingMode: () => mockBillingMode }));

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);
const API = 'src/app/api/t/[tenantSlug]/erp/';
const PAYROLL_KEYS = [...TREASURY_KEYS, 'erp.payroll_view'];
let n = 0;
let w: ReturnType<typeof ledgerWorld>;
let b: PaymentBook;

beforeEach(async () => {
    mockBillingMode = 'SELFHOSTED';
    // An organization that bought ERP alone: no CRM, no GRC, no Audit.
    w = ledgerWorld(prisma, `erptb${++n}`, { explicitT1: true });
    await w.setUp();
    b = await paymentBook(prisma, w, { opening: '9000.00' });
});
afterEach(async () => {
    const orgs = (await prisma.tenant.findMany({ where: { id: { in: w.tenants } }, select: { organizationId: true } })).flatMap((t) => t.organizationId ?? []);
    const { filing, authority } = { filing: prisma.erpFilingObligation, authority: prisma.erpNapAuthority };
    await w.tearDown([
        (q) => prisma.tenantApiKey.deleteMany(q), (q) => prisma.erpCashCount.deleteMany(q), (q) => prisma.erpCashVoucher.deleteMany(q), (q) => prisma.erpCashBox.deleteMany(q),
        ...paymentTables(prisma), (q) => filing.deleteMany(q), (q) => authority.deleteMany(q),
        () => deleteOrgAuditRowsForOrganizations(prisma, orgs),
    ]);
});
afterAll(async () => { await prisma.$disconnect(); });

type Json = Record<string, unknown>;
type Answer = { status: number; text: string; json: Json | null; reason: string | undefined };
interface Ask { file: string; method: string; body?: unknown; query?: string }
type Ids = Record<string, string>;

async function send(ask: Ask, tenant: string, ids: Ids, key?: string): Promise<Answer> {
    const handler = (require(path.join(process.cwd(), ask.file)) as Record<string, unknown>)[ask.method];
    const url = ask.file.slice('src/app/'.length, -'/route.ts'.length).replace('[tenantSlug]', tenant).replace(/\[(\w+)\]/g, (_, k: string) => ids[k] ?? 'missing');
    return handle(handler, ask.method, `/${url}${ask.query ? `?${ask.query}` : ''}`, tenant, ids, ask.body, key);
}
async function handle(handler: unknown, method: string, url: string, tenant: string, ids: Ids = {}, body?: unknown, key?: string): Promise<Answer> {
    const headers = new Headers();
    if (key) headers.set('authorization', `Bearer ${key}`);
    if (body !== undefined) headers.set('content-type', 'application/json');
    const req = new NextRequest(`http://localhost${url}`, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const res = await (handler as (r: NextRequest, c: { params: Promise<Ids> }) => Promise<Response>)(req, { params: Promise.resolve({ tenantSlug: tenant, ...ids }) });
    const text = await res.text();
    const json = (res.headers.get('content-type') ?? '').includes('json') ? (JSON.parse(text) as Json) : null;
    return { status: res.status, text, json, reason: (json?.error as { details?: { reason?: string } } | undefined)?.details?.reason };
}
/** The context a signed-in person has now, a read-only term included. */
async function sessionOf(tenant: string, person: LedgerPerson): Promise<RequestContext> {
    const t = await resolveTenantContext({ tenantId: tenant }, w.user[person]);
    return makeRequestContext(t.role, {
        requestId: `req-${cmd()}`, userId: w.user[person], tenantId: t.tenant.id, tenantSlug: t.tenant.slug, role: t.role, membershipRole: t.membership.role,
        permissions: t.permissions, appPermissions: t.appPermissions, heldModules: t.heldModules, ...(t.readOnlyModules?.length ? { readOnlyModules: t.readOnlyModules } : {}),
    });
}
async function asPerson<T>(tenant: string, person: LedgerPerson, run: () => Promise<T>): Promise<T> {
    mockSession.ctx = await sessionOf(tenant, person);
    mockSession.organizationId = (await prisma.tenant.findUniqueOrThrow({ where: { id: tenant }, select: { organizationId: true } })).organizationId;
    try {
        return await run();
    } finally {
        Object.assign(mockSession, { ctx: null, organizationId: null });
    }
}
async function keyFor(tenant: string, createdById: string): Promise<string> {
    const { plaintext, keyHash, keyPrefix } = generateApiKey();
    await prisma.tenantApiKey.create({ data: { tenantId: tenant, name: 'every scope', keyPrefix, keyHash, scopes: ['*'], createdById } });
    return plaintext;
}

/** Every route of payments and cash with a body or query its schema takes, so a refusal is never a 400. */
function asks(ids: Ids): Ask[] {
    const v = { expectedVersion: 1 };
    const iban = payeeIban();
    const lines = [{ openItemId: ids.openItemId, payeeId: ids.payeeId, amount: '1.00', remittance: 'Invoice' }];
    const table: Array<[string, string, unknown?, string?]> = [
        ['books/[bookId]/payable-items', 'GET', undefined, 'kind=SUPPLIER&currency=EUR'],
        ['books/[bookId]/payment-accounts', 'GET'],
        ['books/[bookId]/payment-batches', 'GET'],
        ['books/[bookId]/payment-batches', 'POST', { batchKind: 'SUPPLIER', bankAccountId: ids.bankAccountId, executionDay: payDay(), lines, commandId: cmd() }],
        ['books/[bookId]/payment-limits', 'GET'],
        ['books/[bookId]/payment-limits', 'POST', { bankAccountId: ids.bankAccountId, debtorBic: PAY_BIC, instructionMax: '1.00', batchMax: '1.00', dayMax: '1.00', approvalDays: 1, commandId: cmd() }],
        ['books/[bookId]/payment-obligations', 'GET'],
        ['books/[bookId]/payment-obligations', 'POST', { obligationKind: 'TAX', sourceKey: 'S-1', sourceRevision: 1, label: 'Tax', payeeId: ids.payeeId, ledgerAccountId: ids.ledgerAccountId, amount: '1.00', currency: 'EUR', dueDay: payDay(), commandId: cmd() }],
        ['books/[bookId]/payees', 'GET'],
        ['books/[bookId]/payees', 'POST', { payeeKind: 'SUPPLIER', supplierId: ids.supplierId, legalName: 'Taken EOOD', iban, bic: PAY_BIC, commandId: cmd() }],
        ['books/[bookId]/cash-boxes', 'GET'],
        ['books/[bookId]/cash-boxes', 'POST', { boxLabel: 'Taken', currency: 'EUR', ledgerAccountId: ids.ledgerAccountId, custodianUserId: ids.custodianUserId }],
        ['books/[bookId]/cash-vouchers', 'GET'],
        ['books/[bookId]/cash-vouchers', 'POST', { commandId: cmd(), cashBoxId: ids.cashBoxId, kind: 'RECEIPT', amount: '1.00', day: payDay(), counterAccountId: ids.ledgerAccountId, memo: 'Taken' }],
        ['books/[bookId]/cash-counts', 'GET'],
        ['books/[bookId]/cash-counts', 'POST', { commandId: cmd(), cashBoxId: ids.cashBoxId, countDay: payDay(), denominations: [{ value: '5', pieces: 1 }] }],
        ['books/[bookId]/cash-forecast', 'GET'],
        ['payment-batches/[batchId]', 'GET'],
        ['payment-batches/[batchId]/file', 'GET'],
        ['payment-batches/[batchId]/edit', 'POST', { ...v, lines }],
        ['payment-batches/[batchId]/submit', 'POST', v],
        ['payment-batches/[batchId]/decision', 'POST', { ...v, decision: 'APPROVE', contentHash: 'a'.repeat(64) }],
        ['payment-batches/[batchId]/cancel', 'POST', { ...v, cancelCode: 'NOT_NEEDED' }],
        ['payment-batches/[batchId]/release', 'POST', { ...v, channel: 'BANK_FILE' }],
        ['payment-batches/[batchId]/refresh', 'POST', {}],
        ['payment-instructions/[instructionId]/notices', 'GET'],
        ['payment-instructions/[instructionId]/notices', 'POST', { ...v, state: 'ACCEPTED', at: new Date().toISOString(), evidenceRef: 'LETTER-1', commandId: cmd() }],
        ['payment-instructions/[instructionId]/settlement', 'POST', { ...v, matchId: 'match-none' }],
        ['payees/[payeeId]', 'GET'],
        ['payees/[payeeId]/decision', 'POST', { ...v, decision: 'VERIFY', verifyMethod: 'BANK_CONFIRMATION', verifyEvidenceRef: 'LETTER-1' }],
        ['payees/[payeeId]/retire', 'POST', { ...v, retireCode: 'NO_LONGER_PAID' }],
        ['payment-limits/[limitId]', 'GET'],
        ['payment-limits/[limitId]/decision', 'POST', { ...v, decision: 'REJECTED' }],
        ['payment-limits/[limitId]/withdraw', 'POST', v],
        ['payment-obligations/[obligationId]', 'GET'],
        ['payment-obligations/[obligationId]/decision', 'POST', { ...v, decision: 'APPROVE' }],
        ['payment-obligations/[obligationId]/withdraw', 'POST', v],
        ['cash-boxes/[cashBoxId]', 'GET'],
        ['cash-boxes/[cashBoxId]/close', 'POST', v],
        ['cash-boxes/[cashBoxId]/custodian', 'POST', { ...v, custodianUserId: ids.custodianUserId }],
        ['cash-vouchers/[voucherId]', 'GET'],
        ['cash-vouchers/[voucherId]/decide', 'POST', { ...v, decision: 'APPROVE' }],
        ['cash-counts/[countId]', 'GET'],
        ['cash-counts/[countId]/review', 'POST', { ...v, decision: 'ACCEPT' }],
    ];
    return table.map(([at, method, body, query]) => ({ file: `${API}${at}/route.ts`, method, body, query }));
}
const nameOf = (a: Ask) => `${a.method} ${a.file.slice(API.length, -'/route.ts'.length)}`;

/** The same routes, read from disk. Payroll's own routes, under `hr`, have their own review. */
function onDisk(): string[] {
    const files = repoRelativeFiles().filter((f) => f.startsWith(API) && !f.startsWith(`${API}hr/`) && f.endsWith('/route.ts') && /\/(pay|cash)/.test(f.slice(API.length - 1)));
    return files.flatMap((f) => ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].filter((m) => m in require(path.join(process.cwd(), f))).map((m) => nameOf({ file: f, method: m }))).sort();
}

/** Every table of payments and cash in every workspace of this world, and the journals. */
async function written() {
    const q = { where: { tenantId: { in: w.tenants } } };
    const [payees, limits, obligations, batches, lines, approvals, dispatches, notices, boxes, vouchers, counts, journals] = await Promise.all([
        prisma.erpPayee.findMany({ ...q, select: { id: true, version: true }, orderBy: { id: 'asc' } }), prisma.erpPaymentLimit.findMany({ ...q, select: { id: true, version: true }, orderBy: { id: 'asc' } }),
        prisma.erpPaymentObligation.findMany({ ...q, select: { id: true, version: true }, orderBy: { id: 'asc' } }), prisma.erpPaymentBatch.findMany({ ...q, select: { id: true, version: true }, orderBy: { id: 'asc' } }),
        prisma.erpPaymentInstruction.findMany({ ...q, select: { id: true, version: true, lineState: true }, orderBy: { id: 'asc' } }),
        prisma.erpPaymentApproval.count(q), prisma.erpPaymentDispatch.count(q), prisma.erpPaymentNotice.count(q),
        prisma.erpCashBox.findMany({ ...q, select: { id: true, version: true }, orderBy: { id: 'asc' } }), prisma.erpCashVoucher.count(q), prisma.erpCashCount.count(q), prisma.erpJournal.count(q),
    ]);
    return { payees, limits, obligations, batches, lines, approvals, dispatches, notices, boxes, vouchers, counts, journals };
}

const liability = async (code: string, label: string) =>
    (await createErpAccount(await b.clerk(), b.bookId, { code, label, nature: 'CREDIT', kind: 'POSTING', effectiveFrom: '2026-01-01' })).id;
async function owedTo(kind: 'TAX' | 'PAYROLL', accountId: string, who: { name: string; iban: string; label: string; key: string; amount: string; filingId?: string; dueDay?: string }, approve = true) {
    const { payee } = await createErpPayee(await b.clerk(), b.bookId, { payeeKind: kind === 'TAX' ? 'TAX_AUTHORITY' : 'EMPLOYEE', legalName: who.name, iban: who.iban, bic: PAY_BIC, commandId: cmd() });
    await decideErpPayee(await b.owner(), payee.id, { expectedVersion: 1, decision: 'VERIFY', verifyMethod: 'OFFICIAL_REGISTER', verifyEvidenceRef: 'REG-1' });
    const { obligation } = await createErpPaymentObligation(await b.clerk(), b.bookId, {
        obligationKind: kind, sourceKey: who.key, sourceRevision: 1, label: who.label, payeeId: payee.id, ledgerAccountId: accountId, amount: who.amount, currency: 'EUR', dueDay: who.dueDay ?? payDay(), commandId: cmd(),
        ...(who.filingId ? { filingId: who.filingId } : {}),
    });
    if (approve) await decideErpPaymentObligation(await b.owner(), obligation.id, { expectedVersion: 1, decision: 'APPROVE' });
    return { payeeId: payee.id, obligationId: obligation.id };
}
/** One of everything: a batch sent as a bank file, its line, a tax, a cash box with a float and a count. */
async function filled(): Promise<Ids> {
    const payeeId = await b.payee('Findable Supplier EOOD');
    const openItemId = await b.payable('F-1', '40.00');
    const batch = await b.approved([b.line(openItemId, payeeId, '40.00')]);
    await releaseErpPaymentBatch(await b.owner(), batch.id, { expectedVersion: batch.version, channel: 'BANK_FILE' });
    const { obligationId } = await owedTo('TAX', await liability('454', 'Tax payable'), { name: 'Tax office', iban: payeeIban(), label: 'VAT', key: 'VAT/1', amount: '30.00' });
    const till = (await createErpAccount(await b.clerk(), b.bookId, { code: '501', label: 'Till', nature: 'DEBIT', kind: 'POSTING', effectiveFrom: '2026-01-01' })).id;
    const counter = (await prisma.erpAccount.findFirstOrThrow({ where: { bookId: b.bookId, code: CODES.transit } })).id;
    const box = await createErpCashBox(await b.clerk(), b.bookId, { boxLabel: 'Front desk', currency: 'EUR', ledgerAccountId: till, custodianUserId: w.user.controller });
    const { voucher } = await proposeErpCashVoucher(await b.clerk(), b.bookId, { commandId: cmd(), cashBoxId: box.id, kind: 'RECEIPT', amount: '80.00', day: payDay(), counterAccountId: counter, memo: 'Float' });
    await decideErpCashVoucher(await b.owner(), voucher.id, { expectedVersion: 1, decision: 'APPROVE' });
    const { count } = await recordErpCashCount(await b.owner(), b.bookId, { commandId: cmd(), cashBoxId: box.id, countDay: payDay(), denominations: [{ value: '20', pieces: 4 }] });
    return {
        bookId: b.bookId, bankAccountId: b.bankAccountId, supplierId: b.supplierId, openItemId, payeeId, obligationId, batchId: batch.id, ledgerAccountId: counter, custodianUserId: w.user.controller,
        instructionId: (await prisma.erpPaymentInstruction.findFirstOrThrow({ where: { batchId: batch.id } })).id,
        limitId: (await prisma.erpPaymentLimit.findFirstOrThrow({ where: { bookId: b.bookId } })).id, cashBoxId: box.id, voucherId: voucher.id, countId: count.id,
    };
}

const SALARIES = [
    { name: 'Ivan Petrov', iban: payeeIban(), label: 'Net pay I. Petrov', key: 'PAYROLL/2026-12/7001', amount: '1234.56' },
    { name: 'Maria Koleva', iban: payeeIban(), label: 'Net pay M. Koleva', key: 'PAYROLL/2026-12/7002', amount: '2345.67' },
] as const;
const TOTAL = '3580.23';
/** Two salaries paid in one batch through the provider, by people who may read payroll; the controller may not. */
async function salaryRun() {
    for (const who of ['owner', 'clerk'] as const) await grantRestricted(prisma, w.T1, w.user[who], PAYROLL_KEYS);
    const account = await liability('421', 'Salaries payable');
    const paid = [];
    for (const s of SALARIES) paid.push(await owedTo('PAYROLL', account, s));
    const draft = (await createErpPaymentBatch(await b.clerk(), b.bookId, {
        batchKind: 'PAYROLL', bankAccountId: b.bankAccountId, executionDay: payDay(), commandId: cmd(), lines: paid.map((p, i) => ({ ...p, amount: SALARIES[i].amount, remittance: SALARIES[i].label })),
    })).batch;
    const sent = (await submitErpPaymentBatch(await b.clerk(), draft.id, { expectedVersion: draft.version, approverUserId: w.user.owner })).batch;
    const approved = (await decideErpPaymentBatch(await b.owner(), draft.id, { expectedVersion: sent.version, decision: 'APPROVE', contentHash: sent.contentHash as string })).batch;
    return { batchId: draft.id, version: approved.version, paid };
}
const PRIVATE = SALARIES.flatMap((s) => [s.name, s.iban, s.label, s.key]);
const leaks = (text: string, secrets: readonly string[]) => secrets.filter((s) => text.includes(s));

describe('a salary run and a reader without the payroll key', () => {
    test('every route gives the run\'s count and total, and no name, account, label, source or line', async () => {
        const run = await salaryRun();
        const line = async () => (await prisma.erpPaymentInstruction.findFirstOrThrow({ where: { batchId: run.batchId }, orderBy: { position: 'asc' } })).id;
        const ids = { bookId: b.bookId, bankAccountId: b.bankAccountId, batchId: run.batchId, instructionId: await line(), payeeId: run.paid[0].payeeId, obligationId: run.paid[0].obligationId };
        const read = (person: LedgerPerson) => asPerson(w.T1, person, async () => {
            const out: Record<string, Answer> = {};
            const reads = asks(ids).filter((a) => a.method === 'GET' && !/limit|cash-(box|voucher|count)/.test(a.file));
            for (const a of reads) out[nameOf(a)] = await send(a, w.T1, ids);
            out['GET payroll items'] = await send({ file: `${API}books/[bookId]/payable-items/route.ts`, method: 'GET', query: 'kind=PAYROLL&currency=EUR' }, w.T1, ids);
            return out;
        });
        const amounts = SALARIES.map((s) => s.amount);
        for (const released of [false, true]) {
            if (released) await releaseErpPaymentBatch(await b.owner(), run.batchId, { expectedVersion: run.version, channel: 'PROVIDER', provider: 'SYNTHETIC' });
            const seen = await read('controller');
            for (const [route, r] of Object.entries(seen)) {
                expect([route, leaks(r.text, [...PRIVATE, ...amounts])]).toEqual([route, []]);
            }
            const batch = { kind: 'PAYROLL', lineCount: 2, total: TOTAL, lines: null, linesWithheld: true };
            expect(seen['GET payment-batches/[batchId]']).toMatchObject({ status: 200, json: { ...batch, can: { edit: false, approve: false, return: false } } });
            const { kind, lineCount, total } = batch;
            expect(seen['GET books/[bookId]/payment-batches']).toMatchObject({ status: 200, json: { items: [{ kind, lineCount, total }] } });
            expect(seen['GET books/[bookId]/payees']).toMatchObject({ status: 200, json: { items: [] } });
            expect(seen['GET payees/[payeeId]'].status).toBe(404);
            for (const route of ['GET payroll items', 'GET payment-batches/[batchId]/file', 'GET payment-instructions/[instructionId]/notices']) {
                expect([route, seen[route].status, seen[route].reason]).toEqual([route, 403, 'ERP_PAYROLL_VIEW_REQUIRED']);
            }
            // Somebody who may read payroll sees who is paid: the silence above is the key's.
            expect(leaks((await read('clerk'))['GET payment-batches/[batchId]'].text, [SALARIES[0].name, ...amounts])).toEqual([SALARIES[0].name, ...amounts]);
        }
        const tasks = await prisma.task.findMany({ where: { tenantId: w.T1 }, select: { title: true, description: true } });
        const bells = await prisma.notification.findMany({ where: { tenantId: w.T1 }, select: { title: true, message: true } });
        const trail = await prisma.auditLog.findMany({ where: { tenantId: w.T1 }, select: { details: true, detailsJson: true, diffJson: true } });
        expect(tasks.length).toBeGreaterThan(0);
        expect(leaks(JSON.stringify([tasks, bells]), [...PRIVATE, ...amounts])).toEqual([]);
        expect(leaks(JSON.stringify(trail), PRIVATE)).toEqual([]);
    });

    test('approved salaries no batch carries yet are one figure in the forecast', async () => {
        await grantRestricted(prisma, w.T1, w.user.owner, PAYROLL_KEYS);
        await grantRestricted(prisma, w.T1, w.user.clerk, PAYROLL_KEYS);
        const account = await liability('421', 'Salaries payable');
        // Due on two days: a figure per day would give each salary away.
        const later = new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10);
        for (const [i, s] of SALARIES.entries()) await owedTo('PAYROLL', account, { ...s, dueDay: i === 0 ? payDay() : later });
        const seen = await readErpCashForecast(await b.controller(), b.bookId, { days: 30 });
        expect(seen.salaries).toMatchObject({ withheld: true, totals: [{ currency: 'EUR', amount: TOTAL }] });
        expect(leaks(JSON.stringify(seen), [...PRIVATE, ...SALARIES.map((s) => s.amount)])).toEqual([]);
        expect((await readErpCashForecast(await b.clerk(), b.bookId, { days: 30 })).obligations).toHaveLength(2);
    });

    test('the list of what is owed gives no single salary\'s amount or day to a reader without the payroll key', async () => {
        const { paid } = await salaryRun();
        const seen = await asPerson(w.T1, 'controller', async () => ({
            list: await send({ file: `${API}books/[bookId]/payment-obligations/route.ts`, method: 'GET' }, w.T1, { bookId: b.bookId }),
            one: await send({ file: `${API}payment-obligations/[obligationId]/route.ts`, method: 'GET' }, w.T1, { obligationId: paid[0].obligationId }),
        }));
        expect(leaks(seen.list.text, SALARIES.map((s) => s.amount))).toEqual([]);
        expect(leaks(seen.one.text, SALARIES.map((s) => s.amount))).toEqual([]);
        // Withheld, and never said to be nothing.
        const withheld = { redacted: true, amount: null, inPayments: null, paid: null, remaining: null, dueDay: null };
        expect(seen.one.json).toMatchObject(withheld);
        expect(seen.list.json).toMatchObject({ items: [withheld, withheld] });
    });

    test('the audit trail of a salary run names no single salary', async () => {
        const run = await salaryRun();
        await releaseErpPaymentBatch(await b.owner(), run.batchId, { expectedVersion: run.version, channel: 'PROVIDER', provider: 'SYNTHETIC' });
        const [first] = await prisma.erpPaymentInstruction.findMany({ where: { batchId: run.batchId }, orderBy: { position: 'asc' }, select: { endToEndRef: true } });
        const movementId = await b.movedOut(SALARIES[0].amount, first.endToEndRef);
        const { match } = await proposeErpBankMatch(await b.clerk(), b.bookId, { commandId: cmd(), movements: [{ movementId }], targets: [{ kind: 'OTHER', accountCode: '421', amount: `-${SALARIES[0].amount}` }] });
        await approveErpBankMatch(await b.owner(), match.id, { expectedVersion: 1 });
        const states = await prisma.erpPaymentInstruction.findMany({ where: { batchId: run.batchId }, orderBy: { position: 'asc' }, select: { lineState: true } });
        expect(states.map((l) => l.lineState)).toEqual(['SETTLED', 'ACCEPTED']);
        const trail = await prisma.auditLog.findMany({ where: { tenantId: w.T1, entity: { startsWith: 'ErpPay' } }, select: { action: true, entity: true, details: true, detailsJson: true, diffJson: true } });
        const written = SALARIES.flatMap((s) => [s.amount, s.amount.replace('.', '')]);
        const naming = trail.filter((r) => leaks(JSON.stringify(r), written).length > 0).map((r) => `${r.action} ${r.entity}`);
        expect([...new Set(naming)].sort()).toEqual([]);
    });
});

describe('who reaches a payment or a cash box at all', () => {
    test('no API key, no workspace without ERP and no other workspace, on every route; nothing is written', async () => {
        const ids = await filled();
        const all = asks(ids);
        expect(all.map(nameOf).sort()).toEqual(onDisk());
        const [key, keyless] = [await keyFor(w.T1, w.user.owner), await keyFor(w.T3, w.user.owner3)];
        const before = await written();
        // A key with every scope reads the books, and nothing of the money: that key is given to a person.
        expect((await handle(booksRoute.GET, 'GET', `/api/t/${w.T1}/erp/books`, w.T1, {}, undefined, key)).status).toBe(200);
        for (const a of all) {
            expect([nameOf(a), (await send(a, w.T1, ids, key)).status]).toEqual([nameOf(a), 403]);
            // ERP was never here: the same address is not there.
            expect([nameOf(a), (await send(a, w.T3, ids, keyless)).status]).toEqual([nameOf(a), 404]);
        }
        // Another workspace that holds ERP and the treasury key: this one's records are not there.
        await asPerson(w.T2, 'owner2', async () => {
            for (const a of all) {
                const r = await send(a, w.T2, ids);
                expect([nameOf(a), r.status, r.reason === 'MODULE_NOT_GRANTED']).toEqual([nameOf(a), 404, false]);
            }
        });
        // Within the workspace, a reader without the key.
        await asPerson(w.T1, 'reader', async () => {
            for (const a of all) expect([nameOf(a), (await send(a, w.T1, ids)).status]).toEqual([nameOf(a), 403]);
        });
        // ERP switched off for the workspace that has all of it, asked by its own owner.
        await prisma.tenantModuleOptOut.create({ data: { tenantId: w.T1, module: 'ERP' } });
        await asPerson(w.T1, 'owner', async () => {
            for (const a of all) {
                const r = await send(a, w.T1, ids);
                expect([nameOf(a), r.status, r.reason]).toEqual([nameOf(a), 404, 'MODULE_NOT_GRANTED']);
            }
            const off = mockSession.ctx as RequestContext;
            for (const refused of [() => listErpPaymentBatches(off, b.bookId), () => listErpCashBoxes(off, b.bookId), () => readErpCashForecast(off, b.bookId), () => listErpPaymentObligations(off, b.bookId)]) {
                expect(await reasonOf(refused())).toMatch(/MODULE_NOT_GRANTED|MODULE_NOT_HELD/);
            }
        });
        expect(await written()).toEqual(before);
    });

    test('with ERP alone nothing of CRM or GRC answers, a legacy workspace works as before, no search, job or agent tool has a payment, and an export asks for the treasury key', async () => {
        await filled();
        const [key, legacy] = [await keyFor(w.T1, w.user.owner), await keyFor(w.T3, w.user.owner3)];
        const get = (handler: unknown, tenant: string, at: string, k: string) => handle(handler, 'GET', `/api/t/${tenant}${at}`, tenant, {}, undefined, k);
        expect((await get(crmAccountsRoute.GET, w.T1, '/crm/accounts', key)).status).toBe(404);
        expect((await get(controlsRoute.GET, w.T1, '/controls', key)).status).toBe(404);
        expect((await get(controlsRoute.GET, w.T3, '/controls', legacy)).status).toBe(200);
        for (const [tenant, k] of [[w.T1, key], [w.T3, legacy]]) {
            for (const word of ['Findable', 'Front desk']) {
                expect(await get(searchRoute.GET, tenant, `/search?q=${encodeURIComponent(word)}`, k)).toMatchObject({ status: 200, json: { hits: [] } });
            }
        }
        const erp = Object.entries((await sessionOf(w.T3, 'owner3')).appPermissions as unknown as Record<string, Record<string, boolean>>).filter(([d]) => /^erp/.test(d));
        expect(erp.length).toBeGreaterThan(0);
        expect(erp.flatMap(([d, keys]) => Object.keys(keys).filter((k) => keys[k]).map((k) => `${d}.${k}`))).toEqual([]);
        expect(ERP_MANIFEST.jobs.filter((j) => /pay|cash|treasury|forecast|voucher/.test(j))).toEqual([]);
        // The palette's search reads items, orders, accounts and assets alone (tests/unit/erp/search-reads.test.ts).
        expect(ERP_MANIFEST.search).toEqual(['erp.search.quick']);
        // An Owner's export of ERP (#6956) has the payments and the cash, only with the treasury key (tests/integration/erp-owner-export.test.ts).
        const paying = Object.entries(SORTS).filter(([, sorts]) => sorts.some((s) => /^(payee|payment|cash)/.test(s.record))).map(([kind]) => kind);
        expect(paying).toEqual(['payments', 'payroll-payments']);
        for (const kind of paying) expect([kind, MODULE_EXPORTERS.ERP?.needs?.[kind]]).toEqual([kind, expect.arrayContaining(['erp.treasury_view'])]);
        const tools = [...MCP_MODULE_READ_TOOL_NAMES.ERP, ...MCP_MODULE_PROPOSE_TOOL_NAMES.ERP];
        expect(tools.filter((t) => /pay|cash|treasury|forecast|salary|voucher/.test(t))).toEqual([]);
        const jobs = repoRelativeFiles().filter((f) => /^src\/(app-layer\/jobs|lib\/modules\/erp)\//.test(f) && /payment|cash|treasury/.test(path.basename(f)));
        expect(jobs).toEqual([]);
    });

    test('a lapsed term reads every payment and cash route and writes to none', async () => {
        const ids = await filled();
        const organizationId = (await prisma.tenant.findUniqueOrThrow({ where: { id: w.T1 } })).organizationId as string;
        const organizationSlug = (await prisma.organization.findUniqueOrThrow({ where: { id: organizationId } })).slug;
        mockBillingMode = 'SAAS';
        await recordModuleBillingEvent({
            organizationSlug, provider: 'SANDBOX', providerEventId: `evt-${cmd()}`, offer: 'ERP', kind: 'TRIAL_STARTED', occurredAt: new Date(Date.now() - 60 * 86_400_000), trialDays: 14, graceDays: 7,
        });
        expect(await readModuleAccess({ id: w.T1, slug: w.T1, organizationId })).toMatchObject({ full: [], readOnly: ['ERP'] });
        const before = await written();
        for (const person of ['owner', 'clerk'] as const) {
            await asPerson(w.T1, person, async () => {
                // The bank file is a way for money to leave, and the accounts are what a payment is prepared from: both take the key that prepares payments.
                for (const a of asks(ids)) {
                    const r = await send(a, w.T1, ids);
                    const refused = a.method !== 'GET' ? 'MODULE_READ_ONLY' : /\/(file|payment-accounts)\/route\.ts$/.test(a.file) ? 'ERP_ACCOUNTING_MANAGE_REQUIRED' : undefined;
                    expect([nameOf(a), r.status, r.reason]).toEqual([nameOf(a), refused ? 403 : 200, refused]);
                }
            });
        }
        // The usecases say no as well, whatever reached them: the keys that write are off.
        const owner = await sessionOf(w.T1, 'owner');
        const batch = await prisma.erpPaymentBatch.findUniqueOrThrow({ where: { id: ids.batchId } });
        const blocked = [
            () => releaseErpPaymentBatch(owner, ids.batchId, { expectedVersion: batch.version, channel: 'BANK_FILE' }),
            () => decideErpPayee(owner, ids.payeeId, { expectedVersion: 1, decision: 'REJECT', rejectCode: 'OTHER' }),
            () => createErpCashBox(owner, b.bookId, { boxLabel: 'Second', currency: 'EUR', ledgerAccountId: ids.ledgerAccountId, custodianUserId: w.user.owner }),
        ];
        for (const act of blocked) expect(await reasonOf(act())).toMatch(/ERP_ACCOUNTING_(MANAGE|APPROVE)_REQUIRED|ERP_TREASURY_VIEW_REQUIRED/);
        expect(await written()).toEqual(before);
    });
});

describe('НАП: an accepted declaration releases no money', () => {
    test('recording that a social insurance declaration was accepted creates, approves and pays nothing; the tax still waits for a second person', async () => {
        const fetchSpy = jest.spyOn(globalThis, 'fetch');
        try {
            const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
            const owner = await b.owner();
            const asked = await requestNapAuthority(owner, {
                taxpayerId: '123456781', representativeRef: 'MANDATE-1', services: ['SOCIAL_INSURANCE_DECLARATION'], secretRef: 'vault://synthetic/none', delegationEvidenceRef: 'DOC-1', validFrom: day(-1), validTo: day(300),
            });
            const authority = await activateNapAuthority(await b.controller(), asked.authority.id, { activationCode: asked.activationCode, expectedVersion: 1 });
            const filing = await createErpFiling(owner, { bookId: b.bookId, service: 'SOCIAL_INSURANCE_DECLARATION', periodLabel: '2026-11', deadline: '2026-12-28' });
            // The amount somebody already typed in for that return, not approved by anybody.
            const tax = await owedTo('TAX', await liability('454', 'Tax payable'), { name: 'Tax office', iban: payeeIban(), label: 'Contributions 2026-11', key: 'SOCIAL/2026-11', amount: '700.00', filingId: filing.id }, false);
            const before = await written();

            const handed = await handOffErpFiling(owner, filing.id, { authorityId: authority.id, expectedVersion: 1 });
            const filed = await recordErpFilingOutcome(owner, filing.id, { outcome: 'FILED', filingReference: 'SYNTHETIC-000123', filedOn: day(0), expectedVersion: handed.version });
            expect(filed).toMatchObject({ status: 'FILED', filingReference: 'SYNTHETIC-000123' });
            expect(await written()).toEqual(before);

            const pay = async () => createErpPaymentBatch(await b.clerk(), b.bookId, {
                batchKind: 'TAX', bankAccountId: b.bankAccountId, executionDay: payDay(), lines: [{ obligationId: tax.obligationId, payeeId: tax.payeeId, amount: '700.00', remittance: 'Contributions 2026-11' }], commandId: cmd(),
            });
            expect(await prisma.erpPaymentObligation.findUniqueOrThrow({ where: { id: tax.obligationId } })).toMatchObject({ obligationStatus: 'PROPOSED', decidedByUserId: null });
            expect(await reasonOf(pay())).toBe('ERP_PAYMENT_ITEM_INVALID');
            expect(await reasonOf(decideErpPaymentObligation(await b.clerk(), tax.obligationId, { expectedVersion: 1, decision: 'APPROVE' }))).toBe('ERP_ACCOUNTING_APPROVE_REQUIRED');
            expect(await written()).toEqual(before);
            await decideErpPaymentObligation(owner, tax.obligationId, { expectedVersion: 1, decision: 'APPROVE' });
            // Approved by a person, it may be prepared, and still only that.
            expect((await pay()).batch).toMatchObject({ status: 'PREPARED', total: '700.00' });
            expect(await prisma.erpPaymentDispatch.count({ where: { tenantId: w.T1 } })).toBe(0);
            expect(fetchSpy).not.toHaveBeenCalled();
        } finally {
            fetchSpy.mockRestore();
        }
        // No payment, cash or filing code on the server calls the network or asks for a signing credential.
        const files = repoRelativeFiles().filter((f) => /^src\/(app-layer\/usecases\/erp|lib\/erp)\/.*(pay|cash|filing)/.test(f) && /\.tsx?$/.test(f) && !/-(ui|screens)\.tsx?$/.test(f));
        expect(files.length).toBeGreaterThan(15);
        expect(files.filter((f) => /\bfetch\(|https?:\/\/(?!localhost|www\.w3\.org\/)|privateKey|signingKey|\bPIN\b/.test(codeOf(fs.readFileSync(path.join(process.cwd(), f), 'utf8'))))).toEqual([]);
    });
});
