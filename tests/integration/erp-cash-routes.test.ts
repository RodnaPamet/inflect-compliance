/**
 * The routes for cash boxes, cash vouchers, drawer counts and the cash
 * forecast (Inflect Business P21): the real handlers against the real
 * database. A person's requests carry the context a session gives them; an
 * API key, whatever its scopes, never holds the treasury key; anything not
 * named in a schema is refused.
 */
import type { PrismaClient } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld } from '../helpers/erp-ledger-fixture';
import { bankBook, bankTables, cmd, CODES, grantRestricted, type BankBook } from '../helpers/erp-bank-fixture';
import { callRoute } from '../helpers/erp-payment-master-fixture';
import { generateApiKey } from '@/lib/auth/api-key-auth';
import { createErpAccount } from '@/app-layer/usecases/erp/ledger-accounts';
import * as boxesRoute from '@/app/api/t/[tenantSlug]/erp/books/[bookId]/cash-boxes/route';
import * as vouchersRoute from '@/app/api/t/[tenantSlug]/erp/books/[bookId]/cash-vouchers/route';
import * as countsRoute from '@/app/api/t/[tenantSlug]/erp/books/[bookId]/cash-counts/route';
import * as forecastRoute from '@/app/api/t/[tenantSlug]/erp/books/[bookId]/cash-forecast/route';
import * as boxRoute from '@/app/api/t/[tenantSlug]/erp/cash-boxes/[cashBoxId]/route';
import * as custodianRoute from '@/app/api/t/[tenantSlug]/erp/cash-boxes/[cashBoxId]/custodian/route';
import * as closeRoute from '@/app/api/t/[tenantSlug]/erp/cash-boxes/[cashBoxId]/close/route';
import * as voucherRoute from '@/app/api/t/[tenantSlug]/erp/cash-vouchers/[voucherId]/route';
import * as decideRoute from '@/app/api/t/[tenantSlug]/erp/cash-vouchers/[voucherId]/decide/route';
import * as countRoute from '@/app/api/t/[tenantSlug]/erp/cash-counts/[countId]/route';
import * as reviewRoute from '@/app/api/t/[tenantSlug]/erp/cash-counts/[countId]/review/route';

// A session is a cookie the edge has checked; here it is the context it gives.
const mockSession = { ctx: null as RequestContext | null };
jest.mock('@/app-layer/context', () => {
    const actual = jest.requireActual('@/app-layer/context');
    return { ...actual, getTenantCtx: (...args: unknown[]) => (mockSession.ctx ? Promise.resolve(mockSession.ctx) : actual.getTenantCtx(...args)) };
});

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(180_000);
const w = ledgerWorld(prisma, 'erpcr');
let b: BankBook;
let key = '';
let tillId = '';
const accountId = async (code: string) => (await prisma.erpAccount.findFirstOrThrow({ where: { tenantId: w.T1, code } })).id;

beforeAll(async () => {
    await w.setUp();
    b = await bankBook(prisma, w, { opening: '1000.00' });
    for (const who of ['owner', 'controller', 'clerk'] as const) await grantRestricted(prisma, w.T1, w.user[who], ['erp.treasury_view']);
    tillId = (await createErpAccount(await w.ctxOf(w.T1, 'clerk'), b.bookId, { code: '501', label: 'Till', nature: 'DEBIT', kind: 'POSTING', effectiveFrom: '2026-01-01' })).id;
    const { plaintext, keyHash, keyPrefix } = generateApiKey();
    await prisma.tenantApiKey.create({ data: { tenantId: w.T1, name: 'all scopes', keyPrefix, keyHash, scopes: ['*'], createdById: w.user.owner } });
    key = plaintext;
});
afterAll(async () => {
    await w.tearDown([
        (q) => prisma.tenantApiKey.deleteMany(q), (q) => prisma.erpCashCount.deleteMany(q), (q) => prisma.erpCashVoucher.deleteMany(q), (q) => prisma.erpCashBox.deleteMany(q),
        ...bankTables(prisma),
    ]);
    await prisma.$disconnect();
});

type Params = Record<string, string>;
async function as(person: 'clerk' | 'owner' | 'reader', handler: unknown, method: string, url: string, params: Params, body?: unknown) {
    mockSession.ctx = await w.ctxOf(w.T1, person);
    try {
        return await callRoute(handler, method, w.T1, url, params, { body });
    } finally {
        mockSession.ctx = null;
    }
}
const book = () => ({ bookId: b.bookId });
type Made = { id: string; version: number };

test('a box is opened, money moves by vouchers, the drawer is counted and the forecast shows it', async () => {
    const opened = await as('clerk', boxesRoute.POST, 'POST', 'erp/books/x/cash-boxes', book(), { boxLabel: 'Till', currency: 'EUR', ledgerAccountId: tillId, custodianUserId: w.user.controller });
    expect(opened).toMatchObject({ status: 200, json: { label: 'Till', version: 1 } });
    const cashBoxId = (opened.json as unknown as Made).id;
    const input = { cashBoxId, kind: 'RECEIPT', amount: '40.00', day: '2026-02-05', counterAccountId: await accountId(CODES.transit), memo: 'From the bank', commandId: cmd() };
    const first = await as('clerk', vouchersRoute.POST, 'POST', 'erp/books/x/cash-vouchers', book(), input);
    expect(first).toMatchObject({ status: 200, json: { replayed: false, voucher: { status: 'PROPOSED', fiscalReceipt: { isFiscalReceipt: false } } } });
    const voucher = first.json?.voucher as Made;
    expect(await as('clerk', vouchersRoute.POST, 'POST', 'erp/books/x/cash-vouchers', book(), input)).toMatchObject({ status: 200, json: { replayed: true, voucher: { id: voucher.id } } });
    const approve = { decision: 'APPROVE', expectedVersion: 1 };
    expect((await as('clerk', decideRoute.POST, 'POST', 'erp/cash-vouchers/x/decide', { voucherId: voucher.id }, approve)).status).toBe(403);
    expect((await as('owner', decideRoute.POST, 'POST', 'erp/cash-vouchers/x/decide', { voucherId: voucher.id }, { ...approve, expectedVersion: 3 })).status).toBe(409);
    expect(await as('owner', decideRoute.POST, 'POST', 'erp/cash-vouchers/x/decide', { voucherId: voucher.id }, approve)).toMatchObject({ status: 200, json: { voucher: { status: 'APPROVED' } } });
    expect(await as('clerk', voucherRoute.GET, 'GET', 'erp/cash-vouchers/x', { voucherId: voucher.id })).toMatchObject({ status: 200, json: { id: voucher.id, drawer: null } });
    expect(await as('clerk', vouchersRoute.GET, 'GET', `erp/books/x/cash-vouchers?status=APPROVED&limit=5&cashBoxId=${cashBoxId}`, book())).toMatchObject({ status: 200, json: { items: [{ id: voucher.id }], nextCursor: null } });

    const counted = await as('clerk', countsRoute.POST, 'POST', 'erp/books/x/cash-counts', book(), { commandId: cmd(), cashBoxId, countDay: '2026-02-05', denominations: [{ value: '20', pieces: 2 }] });
    expect(counted).toMatchObject({ status: 200, json: { count: { counted: '40.00', variance: '0.00' } } });
    const countId = (counted.json?.count as Made).id;
    expect(await as('owner', reviewRoute.POST, 'POST', 'erp/cash-counts/x/review', { countId }, { expectedVersion: 1, decision: 'ACCEPT' })).toMatchObject({ status: 200, json: { count: { status: 'ACCEPTED' } } });
    expect(await as('clerk', countRoute.GET, 'GET', 'erp/cash-counts/x', { countId })).toMatchObject({ status: 200, json: { id: countId } });
    expect(await as('clerk', countsRoute.GET, 'GET', 'erp/books/x/cash-counts?status=ACCEPTED', book())).toMatchObject({ json: { items: [{ id: countId }] } });

    expect(await as('clerk', forecastRoute.GET, 'GET', 'erp/books/x/cash-forecast?asOf=2026-02-05&days=3', book())).toMatchObject({
        status: 200, json: { days: 3, throughDay: '2026-02-07', currencies: [{ currency: 'EUR', actual: '1040.00' }, { currency: 'USD', actual: '0.00' }] },
    });
    expect(await as('clerk', custodianRoute.POST, 'POST', 'erp/cash-boxes/x/custodian', { cashBoxId }, { expectedVersion: 1, custodianUserId: w.user.owner })).toMatchObject({ status: 200, json: { cashBox: { version: 2 } } });
    expect((await as('clerk', closeRoute.POST, 'POST', 'erp/cash-boxes/x/close', { cashBoxId }, { expectedVersion: 2 })).status).toBe(409);
    expect(await as('clerk', boxRoute.GET, 'GET', 'erp/cash-boxes/x', { cashBoxId })).toMatchObject({ status: 200, json: { id: cashBoxId, balance: '40.00', status: 'ACTIVE' } });
    expect(await as('clerk', boxesRoute.GET, 'GET', 'erp/books/x/cash-boxes?includeClosed=true', book())).toMatchObject({ json: { items: [{ id: cashBoxId }] } });
});

test('anything unnamed in a body or a query is refused, and so is a value outside its list', async () => {
    const voucher = { cashBoxId: 'x', kind: 'RECEIPT', amount: '1.00', day: '2026-02-05', counterAccountId: 'x', memo: 'm', commandId: cmd() };
    const bad: [unknown, string, string, Params, unknown?][] = [
        [boxesRoute.POST, 'POST', 'erp/books/x/cash-boxes', book(), { boxLabel: 'A', currency: 'EUR', ledgerAccountId: 'x', custodianUserId: 'y', boxStatus: 'CLOSED' }],
        [vouchersRoute.POST, 'POST', 'erp/books/x/cash-vouchers', book(), { ...voucher, voucherStatus: 'APPROVED' }],
        [vouchersRoute.POST, 'POST', 'erp/books/x/cash-vouchers', book(), { ...voucher, tenantId: w.T2 }],
        [vouchersRoute.POST, 'POST', 'erp/books/x/cash-vouchers', book(), { ...voucher, amount: 1 }],
        [decideRoute.POST, 'POST', 'erp/cash-vouchers/x/decide', { voucherId: 'x' }, { decision: 'APPROVE', expectedVersion: 1, rejectCode: 'OTHER' }],
        [decideRoute.POST, 'POST', 'erp/cash-vouchers/x/decide', { voucherId: 'x' }, { decision: 'REJECT', expectedVersion: 1 }],
        [countsRoute.POST, 'POST', 'erp/books/x/cash-counts', book(), { commandId: cmd(), cashBoxId: 'x', countDay: '2026-02-05', denominations: [{ value: '5', pieces: 1 }], expected: '5.00' }],
        [reviewRoute.POST, 'POST', 'erp/cash-counts/x/review', { countId: 'x' }, { expectedVersion: 1, decision: 'IGNORE' }],
        [custodianRoute.POST, 'POST', 'erp/cash-boxes/x/custodian', { cashBoxId: 'x' }, { custodianUserId: 'y' }],
        [closeRoute.POST, 'POST', 'erp/cash-boxes/x/close', { cashBoxId: 'x' }, { expectedVersion: 1, force: true }],
        [vouchersRoute.GET, 'GET', 'erp/books/x/cash-vouchers?tenantId=x', book()],
        [boxesRoute.GET, 'GET', 'erp/books/x/cash-boxes?includeClosed=yes', book()],
        [forecastRoute.GET, 'GET', 'erp/books/x/cash-forecast?days=121', book()],
        [forecastRoute.GET, 'GET', 'erp/books/x/cash-forecast?asOf=today', book()],
    ];
    for (const [handler, method, url, params, body] of bad) expect([url, (await as('clerk', handler, method, url, params, body)).status]).toEqual([url, 400]);
});

test('a member without the treasury key, and an API key with every scope, are refused at every route', async () => {
    const x = { cashBoxId: 'x', voucherId: 'x', countId: 'x', bookId: b.bookId };
    const reads = [boxesRoute.GET, vouchersRoute.GET, countsRoute.GET, forecastRoute.GET, boxRoute.GET, voucherRoute.GET, countRoute.GET];
    const writes = [boxesRoute.POST, vouchersRoute.POST, countsRoute.POST, custodianRoute.POST, closeRoute.POST, decideRoute.POST, reviewRoute.POST];
    for (const [method, handlers] of [['GET', reads], ['POST', writes]] as const) {
        const body = method === 'POST' ? {} : undefined;
        for (const handler of handlers) {
            expect((await as('reader', handler, method, 'erp/cash', x, body)).status).toBe(403);
            expect((await callRoute(handler, method, w.T1, 'erp/cash', x, { key, body })).status).toBe(403);
        }
    }
});
