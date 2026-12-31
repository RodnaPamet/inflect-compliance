/**
 * P20.H — HARDENING REVIEW OF BANK STATEMENTS, FEEDS, MATCHES AND
 * RECONCILIATION (Inflect Business), against the real database with
 * row-level security live, real route handlers and an API key holding every
 * scope (`*`).
 *
 * The workspace holds ERP alone, in an EXPLICIT organization: no CRM, GRC
 * or Audit. The review re-checks the release gate end to end and then tries
 * to disprove it with the challenge "two bank feeds double cash":
 * - one date range told by a file and by a feed, and by the feed twice;
 * - a second genuine receipt of the same day and amount;
 * - transactions with no bank id, a split settlement and a returned payment;
 * - the cursor's write interrupted, and the connection revoked mid-read;
 * - a suggestion that is never approved.
 *
 * It also covers the module and permission boundaries, the recovery brakes,
 * and the НАП rule that a bank match proves no filing status.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { NextRequest } from 'next/server';
import { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { repoRelativeFiles } from '../helpers/repo-files';
import { ledgerWorld, reasonOf } from '../helpers/erp-ledger-fixture';
import { bankBook, bankTables, cmd, CODES, IBAN_BUYER, IBAN_MAIN, importLines, postedInvoice, type BankBook, type FileLine } from '../helpers/erp-bank-fixture';
import { generateApiKey } from '@/lib/auth/api-key-auth';
import { connectErpBankFeed, getErpBankFeed, readErpBankFeed, revokeErpBankFeed, settleErpBankFeed } from '@/app-layer/usecases/erp/bank-feeds';
import { getErpBankMatch, listErpBankMovements, proposeErpBankMatch, suggestErpBankMatches, type ErpBankMatchInput } from '@/app-layer/usecases/erp/bank-matches';
import { approveErpBankMatch, decideErpBankUnmatch, requestErpBankUnmatch } from '@/app-layer/usecases/erp/bank-match-posting';
import { decideErpBankLine, listErpBankReviewLines } from '@/app-layer/usecases/erp/bank-statements';
import { getErpBankReconciliation } from '@/app-layer/usecases/erp/bank-reconciliation';
import { listErpOpenItems } from '@/app-layer/usecases/erp/open-items';
import { getErpSubledgerReconciliation, getErpTrialBalance } from '@/app-layer/usecases/erp/ledger-reports';
import { clearSyntheticBank, scriptSyntheticBank } from '@/lib/erp/bank-feed/synthetic';
import { addDays } from '@/lib/erp/sales';
import { ERP_MANIFEST } from '@/lib/modules/erp/manifest';
import * as overviewRoute from '@/app/api/t/[tenantSlug]/erp/books/[bookId]/bank-overview/route';
import * as movementsRoute from '@/app/api/t/[tenantSlug]/erp/books/[bookId]/bank-movements/route';
import * as accountRoute from '@/app/api/t/[tenantSlug]/erp/bank-accounts/[bankAccountId]/route';
import * as reviewLinesRoute from '@/app/api/t/[tenantSlug]/erp/bank-accounts/[bankAccountId]/review-lines/route';
import * as reconciliationRoute from '@/app/api/t/[tenantSlug]/erp/bank-accounts/[bankAccountId]/reconciliation/route';
import * as feedReadRoute from '@/app/api/t/[tenantSlug]/erp/bank-feeds/[feedId]/read/route';
import * as approveRoute from '@/app/api/t/[tenantSlug]/erp/bank-matches/[matchId]/approve/route';
import * as booksRoute from '@/app/api/t/[tenantSlug]/erp/books/route';
import * as crmAccountsRoute from '@/app/api/t/[tenantSlug]/crm/accounts/route';
import * as controlsRoute from '@/app/api/t/[tenantSlug]/controls/route';
import * as searchRoute from '@/app/api/t/[tenantSlug]/search/route';

// The brakes are leaf modules, so recovery is rehearsed without editing them.
const mockBrakes = { feeds: true, matching: true };
jest.mock('@/lib/erp/bank-brake', () => Object.defineProperties({ ...jest.requireActual('@/lib/erp/bank-brake') }, {
    ERP_BANK_FEEDS_ACTIVE: { enumerable: true, get: () => mockBrakes.feeds },
    ERP_BANK_MATCHING_ACTIVE: { enumerable: true, get: () => mockBrakes.matching },
}));

// A worker that dies before its commit: the audit write of one action throws
// once, inside the transaction, so everything it wrote rolls back.
const mockCrash = { onAction: null as string | null };
jest.mock('@/app-layer/events/audit', () => {
    const actual = jest.requireActual('@/app-layer/events/audit');
    return {
        ...actual,
        logEvent: (...args: unknown[]) => {
            const entry = args[2] as { action?: string } | undefined;
            if (mockCrash.onAction !== null && entry?.action === mockCrash.onAction) {
                mockCrash.onAction = null;
                throw new Error('simulated worker crash');
            }
            return (actual.logEvent as (...a: unknown[]) => unknown)(...args);
        },
    };
});

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);
let n = 0;
let w: ReturnType<typeof ledgerWorld>;
let b: BankBook;
const keys: Record<string, string> = {};
const today = new Date().toISOString().slice(0, 10);

beforeEach(async () => {
    w = ledgerWorld(prisma, `erpbh${++n}`, { explicitT1: true });
    await w.setUp();
    b = await bankBook(prisma, w, { opening: '1000.00' });
    for (const [t, createdById] of [[w.T1, w.user.owner], [w.T3, w.user.owner3]] as const) {
        const { plaintext, keyHash, keyPrefix } = generateApiKey();
        await prisma.tenantApiKey.create({ data: { tenantId: t, name: `erpbh-${t}`, keyPrefix, keyHash, scopes: ['*'], createdById } });
        keys[t] = plaintext;
    }
});
afterEach(async () => {
    Object.assign(mockBrakes, { feeds: true, matching: true });
    mockCrash.onAction = null;
    clearSyntheticBank();
    await w.tearDown([(q) => prisma.tenantApiKey.deleteMany(q), ...bankTables(prisma)]);
});
afterAll(async () => { await prisma.$disconnect(); });

const clerk = () => w.ctxOf(w.T1, 'clerk');
const owner = () => w.ctxOf(w.T1, 'owner');
const connect = async () =>
    connectErpBankFeed(await owner(), b.bankAccountId, { provider: 'SYNTHETIC', consentReference: 'CONSENT-1', consentExpiresOn: addDays(today, 90) });
type Tx = { id?: string; bookingDay: string; amount: string; reference?: string; payer?: string };
const page = (fromDay: string, toDay: string, opening: string, closing: string, transactions: Tx[]) =>
    ({ accountIdentifier: IBAN_MAIN, currency: 'EUR', fromDay, toDay, opening, closing, transactions });
const importOf = async (from: string, to: string, opening: string, closing: string, lines: FileLine[]) =>
    importLines(await clerk(), b, { from, to, opening, closing, lines });

/** Every transaction that counts, in cents. */
const counted = async () => (await prisma.erpBankMovement.findMany({
    where: { tenantId: w.T1, bankAccountId: b.bankAccountId, duplicateOfMovementId: null }, orderBy: [{ bookingDay: 'asc' }, { signedMinor: 'asc' }],
})).map((m) => m.signedMinor);
const movementOf = async (externalTransactionId: string) =>
    (await prisma.erpBankMovement.findFirstOrThrow({ where: { tenantId: w.T1, externalTransactionId } })).id;
const review = async () => (await listErpBankReviewLines(await clerk(), b.bankAccountId)).items;
const tie = async () => getErpBankReconciliation(await clerk(), b.bankAccountId);
const propose = async (input: Omit<ErpBankMatchInput, 'commandId'>) =>
    (await proposeErpBankMatch(await clerk(), b.bookId, { commandId: cmd(), ...input })).match;
const approve = async (id: string) => approveErpBankMatch(await owner(), id, { expectedVersion: 1 });
const pay = (movementId: string, openItemId: string, amount: string) =>
    ({ movements: [{ movementId }], targets: [{ kind: 'OPEN_ITEM' as const, openItemId, amount }] });
const owed = async (itemId: string) => (await listErpOpenItems(await clerk(), b.bookId, {
    counterparty: 'CUSTOMER', asOfDay: '2026-03-31', includeSettled: true,
})).items.find((i) => i.id === itemId)?.owed;
async function cash(): Promise<string> {
    const [eur] = (await getErpTrialBalance(await clerk(), b.bookId)).currencies;
    const row = eur.rows.find((r) => r.code === CODES.bank);
    return ((Math.round(Number(row?.closingDebit ?? 0) * 100) - Math.round(Number(row?.closingCredit ?? 0) * 100)) / 100).toFixed(2);
}
/** Everything a posting writes. */
const written = () => Promise.all([
    prisma.erpJournal.count({ where: { tenantId: w.T1 } }), prisma.erpAllocation.count({ where: { tenantId: w.T1 } }),
    prisma.erpSourceEvent.count({ where: { tenantId: w.T1 } }),
]);
async function assertBooksAgree() {
    expect((await getErpTrialBalance(await clerk(), b.bookId)).currencies.every((c) => c.balanced)).toBe(true);
    expect((await getErpSubledgerReconciliation(await clerk(), b.bookId)).agrees).toBe(true);
}

type Handler = (req: NextRequest, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;
/** One request to a real route handler, as an API client holding a `*` key. */
async function call(handler: unknown, method: string, url: string, tenant: string, params: Record<string, string> = {}, body?: unknown) {
    const headers = new Headers({ authorization: `Bearer ${keys[tenant]}` });
    if (body !== undefined) headers.set('content-type', 'application/json');
    const req = new NextRequest(`http://localhost/api/t/${tenant}${url}`, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const res = await (handler as Handler)(req, { params: Promise.resolve({ tenantSlug: tenant, ...params }) });
    return { status: res.status, json: (await res.json().catch(() => null)) as Record<string, unknown> | null };
}

describe('release gate', () => {
    test('€300 confirmed against €480 leaves €180; a replay changes nothing; cash €1,000 to €1,300; a reversal restores both', async () => {
        const { item, doc } = await postedInvoice(prisma, await clerk(), b);
        await importOf('2026-02-10', '2026-02-10', '1000.00', '1300.00', [{ day: '2026-02-10', amount: '300,00', id: 'R-1', reference: doc.documentNumber as string, payer: 'Buyer', account: IBAN_BUYER }]);
        const match = await propose(pay(await movementOf('R-1'), item.id, '300.00'));
        // Shown before approval, and nothing moved yet.
        expect(match.targets).toMatchObject([{ openNow: '480.00', openAfter: '180.00' }]);
        expect([await owed(item.id), await cash()]).toEqual(['480.00', '1000.00']);

        await approve(match.id);
        expect([await owed(item.id), await cash()]).toEqual(['180.00', '1300.00']);
        const once = await written();
        expect(await approve(match.id)).toMatchObject({ replayed: true });
        expect(await written()).toEqual(once);
        expect([await owed(item.id), await cash()]).toEqual(['180.00', '1300.00']);
        expect(await tie()).toMatchObject({ state: 'RECONCILED', statement: { closing: '1300.00' }, ledgerBalance: '1300.00', difference: '0.00' });

        await requestErpBankUnmatch(await clerk(), match.id, { expectedVersion: 2, unmatchCode: 'WRONG_ITEM', unmatchDay: '2026-02-10' });
        await decideErpBankUnmatch(await owner(), match.id, { expectedVersion: 3, decision: 'APPROVE' });
        expect([await owed(item.id), await cash()]).toEqual(['480.00', '1000.00']);
        // By a linked entry: both journals stay, and the allocation is stamped, not removed.
        expect(await prisma.erpJournal.findMany({ where: { tenantId: w.T1, reversesJournalId: { not: null } }, select: { reverses: { select: { status: true } } } })).toEqual([{ reverses: { status: 'POSTED' } }]);
        const [allocation] = await prisma.erpAllocation.findMany({ where: { tenantId: w.T1, debitItemId: item.id } });
        expect(allocation.reversedAt).not.toBeNull();
        expect(await tie()).toMatchObject({ state: 'RECONCILED_WITH_ITEMS', outstanding: [{ externalId: 'R-1', outstanding: '300.00' }] });
        await assertBooksAgree();
    });
});

describe('the challenge: two bank feeds double cash', () => {
    test('one range through a file and a feed, then the feed again: two real receipts of one day and amount survive once each', async () => {
        const [first, second] = [await postedInvoice(prisma, await clerk(), b, 25000), await postedInvoice(prisma, await clerk(), b, 25000)];
        const lines: FileLine[] = [
            { day: '2026-02-10', amount: '300,00', id: 'A-1', reference: first.doc.documentNumber as string },
            { day: '2026-02-10', amount: '300,00', id: 'A-2', reference: second.doc.documentNumber as string },
        ];
        expect((await importOf('2026-02-10', '2026-02-11', '1000.00', '1600.00', lines)).counts).toMatchObject({ new: 2 });
        const feed = await connect();
        const pages = [page('2026-02-10', '2026-02-11', '1000.00', '1600.00', lines.map((l) => ({ id: l.id, bookingDay: l.day, amount: '300.00', reference: l.reference })))];
        scriptSyntheticBank(IBAN_MAIN, { pages });
        expect(await readErpBankFeed(await clerk(), feed.id)).toMatchObject({ outcome: 'CAUGHT_UP', counts: { new: 0, same: 2, review: 0 } });
        await settleErpBankFeed(await clerk(), feed.id, { expectedVersion: (await getErpBankFeed(await clerk(), feed.id)).version, action: 'ROLL_BACK' });
        expect(await readErpBankFeed(await clerk(), feed.id)).toMatchObject({ outcome: 'CAUGHT_UP', replayed: 1, counts: { new: 0 } });
        expect(await counted()).toEqual([30000, 30000]);

        // Each settles its own invoice, once; the closing balance ties to the ledger.
        await approve((await propose(pay(await movementOf('A-1'), first.item.id, '300.00'))).id);
        await approve((await propose(pay(await movementOf('A-2'), second.item.id, '300.00'))).id);
        expect([await cash(), await owed(first.item.id), await owed(second.item.id)]).toEqual(['1600.00', '0.00', '0.00']);
        expect(await tie()).toMatchObject({ state: 'RECONCILED', statement: { closing: '1600.00' }, ledgerBalance: '1600.00', outstanding: [], linesInReview: 0 });
        await assertBooksAgree();
    });

    test('a feed that gives no bank ids: the told-apart lines are recognised or wait, and none is counted twice before a person says so', async () => {
        await importOf('2026-02-10', '2026-02-10', '1000.00', '1600.00', [
            { day: '2026-02-10', amount: '300,00', reference: 'INV A' }, { day: '2026-02-10', amount: '300,00', reference: 'INV B' },
        ]);
        const feed = await connect();
        scriptSyntheticBank(IBAN_MAIN, { pages: [page('2026-02-10', '2026-02-10', '1000.00', '1600.00', [
            { bookingDay: '2026-02-10', amount: '300.00', reference: 'INV B' }, { bookingDay: '2026-02-10', amount: '300.00' },
        ])] });
        expect((await readErpBankFeed(await clerk(), feed.id)).counts).toMatchObject({ new: 0 });
        expect(await counted()).toEqual([30000, 30000]);
        // While a pair waits, the account is not called reconciled.
        const waiting = await review();
        expect(waiting.length).toBeGreaterThan(0);
        expect(await tie()).toMatchObject({ state: 'NOT_RECONCILED', linesInReview: waiting.length });
        const taken = new Set<string>();
        for (const line of waiting) {
            const c = line.candidates.find((x) => !taken.has(x.id));
            taken.add(c?.id as string);
            await decideErpBankLine(await clerk(), line.id, { decision: 'SAME', movementId: c?.id });
        }
        expect(await counted()).toEqual([30000, 30000]);
        expect(await tie()).toMatchObject({ state: 'RECONCILED_WITH_ITEMS', linesInReview: 0, unexplained: '0.00', difference: '600.00' });
    });

    test('a split settlement and a returned payment leave cash and the invoice as the bank says', async () => {
        const { item, doc } = await postedInvoice(prisma, await clerk(), b);
        const reference = doc.documentNumber as string;
        const lines: FileLine[] = [
            { day: '2026-02-10', amount: '240,00', id: 'S-1', reference }, { day: '2026-02-10', amount: '240,00', id: 'S-2', reference },
            { day: '2026-02-12', amount: '-240,00', id: 'S-3', reference },
        ];
        await importOf('2026-02-10', '2026-02-12', '1000.00', '1240.00', lines);
        const feed = await connect();
        scriptSyntheticBank(IBAN_MAIN, { pages: [page('2026-02-10', '2026-02-12', '1000.00', '1240.00', lines.map((l) => ({ id: l.id, bookingDay: l.day, amount: l.amount.replace(',', '.'), reference })))] });
        expect((await readErpBankFeed(await clerk(), feed.id)).counts).toMatchObject({ new: 0, same: 3 });
        const halves = [];
        for (const id of ['S-1', 'S-2']) {
            const m = await propose(pay(await movementOf(id), item.id, '240.00'));
            await approve(m.id);
            halves.push(m.id);
        }
        expect([await owed(item.id), await cash()]).toEqual(['0.00', '1480.00']);
        const back = await propose({ movements: [{ movementId: await movementOf('S-3') }], targets: [{ kind: 'RETURN', returnsMatchId: halves[1] }] });
        await approve(back.id);
        expect([await owed(item.id), await cash()]).toEqual(['240.00', '1240.00']);
        expect(await getErpBankMatch(await owner(), halves[1])).toMatchObject({ status: 'RETURNED', returnedByMatchId: back.id });
        expect(await tie()).toMatchObject({ state: 'RECONCILED', ledgerBalance: '1240.00' });
        await assertBooksAgree();
    });

    test('a page whose commit is lost keeps nothing and leaves the cursor; reading again writes it once', async () => {
        const feed = await connect();
        scriptSyntheticBank(IBAN_MAIN, { pages: [
            page('2026-02-10', '2026-02-10', '1000.00', '1300.00', [{ id: 'C-1', bookingDay: '2026-02-10', amount: '300.00' }]),
            page('2026-02-11', '2026-02-11', '1300.00', '1600.00', [{ id: 'C-2', bookingDay: '2026-02-11', amount: '300.00' }]),
        ] });
        mockCrash.onAction = 'ERP_BANK_STATEMENT_IMPORTED';
        await expect(readErpBankFeed(await clerk(), feed.id)).rejects.toThrow('simulated worker crash');
        expect(await prisma.erpBankFeedConnection.findUniqueOrThrow({ where: { id: feed.id } })).toMatchObject({ syncCursor: null, lastSuccessAt: null });
        expect([await counted(), await prisma.erpBankStatement.count({ where: { tenantId: w.T1 } })]).toEqual([[], 0]);
        expect(await readErpBankFeed(await clerk(), feed.id)).toMatchObject({ outcome: 'CAUGHT_UP', statements: 2, counts: { new: 2 } });
        expect(await counted()).toEqual([30000, 30000]);
    });

    test('a connection revoked during the read keeps the page before it and nothing after; a new consent goes on without repeating', async () => {
        const feed = await connect();
        const pages = [
            page('2026-02-10', '2026-02-10', '1000.00', '1300.00', [{ id: 'V-1', bookingDay: '2026-02-10', amount: '300.00' }]),
            page('2026-02-11', '2026-02-11', '1300.00', '1600.00', [{ id: 'V-2', bookingDay: '2026-02-11', amount: '300.00' }]),
        ];
        const by = await clerk();
        scriptSyntheticBank(IBAN_MAIN, { pages, beforePage: async (i) => {
            if (i === 1) await revokeErpBankFeed(by, feed.id, { expectedVersion: (await prisma.erpBankFeedConnection.findUniqueOrThrow({ where: { id: feed.id } })).version });
        } });
        expect(await readErpBankFeed(by, feed.id)).toMatchObject({ outcome: 'INTERRUPTED', statements: 1 });
        expect(await counted()).toEqual([30000]);
        expect(await prisma.erpBankFeedConnection.findUniqueOrThrow({ where: { id: feed.id } })).toMatchObject({ feedGrantToken: null });
        const again = await connect();
        scriptSyntheticBank(IBAN_MAIN, { pages });
        // The new consent is a new origin: its id cannot tell the 11th's receipt from the 10th's, so a person does.
        expect(await readErpBankFeed(by, again.id)).toMatchObject({ outcome: 'CAUGHT_UP', replayed: 1, counts: { new: 0, same: 0, review: 1 } });
        expect(await counted()).toEqual([30000]);
        const [line] = await review();
        await decideErpBankLine(by, line.id, { decision: 'DISTINCT', seenMovementIds: line.candidates.map((c) => c.id) });
        expect(await counted()).toEqual([30000, 30000]);
    });

    test('a suggestion, however strong, and a proposal nobody approved post nothing', async () => {
        const { item, doc } = await postedInvoice(prisma, await clerk(), b);
        await importOf('2026-02-10', '2026-02-10', '1000.00', '1480.00', [{ day: '2026-02-10', amount: '480,00', id: 'G-1', reference: doc.documentNumber as string, payer: 'Buyer OOD' }]);
        const before = await written();
        const id = await movementOf('G-1');
        expect((await suggestErpBankMatches(await clerk(), id)).suggestions[0]).toMatchObject({ certainty: 'STRONG' });
        await listErpBankMovements(await clerk(), b.bookId);
        await tie();
        const m = await propose(pay(id, item.id, '480.00'));
        expect(await reasonOf(approveErpBankMatch(await clerk(), m.id, { expectedVersion: 1 }))).toBe('ERP_ACCOUNTING_APPROVE_REQUIRED');
        expect(await written()).toEqual(before);
        expect([await owed(item.id), await cash()]).toEqual(['480.00', '1000.00']);
    });
});

describe('boundaries', () => {
    test('with ERP alone CRM, GRC and search do not answer; no key reaches the bank; a workspace without ERP reaches nothing', async () => {
        const feed = await connect();
        await importOf('2026-02-10', '2026-02-10', '1000.00', '1300.00', [{ day: '2026-02-10', amount: '300,00', id: 'B-1', payer: 'Findable Payer' }]);
        const m = await propose({ movements: [{ movementId: await movementOf('B-1') }], targets: [{ kind: 'ON_ACCOUNT', customerId: b.customerId, accountCode: CODES.receivable, amount: '300.00' }] });
        const book = { bookId: b.bookId };
        const account = { bankAccountId: b.bankAccountId };
        const bank: Array<[unknown, string, string, Record<string, string>, unknown?]> = [
            [overviewRoute.GET, 'GET', `/erp/books/${b.bookId}/bank-overview`, book],
            [movementsRoute.GET, 'GET', `/erp/books/${b.bookId}/bank-movements`, book],
            [accountRoute.PATCH, 'PATCH', `/erp/bank-accounts/${b.bankAccountId}`, account, { expectedVersion: 1, label: 'Taken' }],
            [reviewLinesRoute.GET, 'GET', `/erp/bank-accounts/${b.bankAccountId}/review-lines`, account],
            [reconciliationRoute.GET, 'GET', `/erp/bank-accounts/${b.bankAccountId}/reconciliation`, account],
            [feedReadRoute.POST, 'POST', `/erp/bank-feeds/${feed.id}/read`, { feedId: feed.id }, {}],
            [approveRoute.POST, 'POST', `/erp/bank-matches/${m.id}/approve`, { matchId: m.id }, { expectedVersion: 1 }],
        ];
        const before = await written();
        // A key with every scope reads the books, and nothing of the bank: that key is given to a person.
        expect((await call(booksRoute.GET, 'GET', '/erp/books', w.T1)).status).toBe(200);
        for (const [handler, method, url, params, body] of bank) {
            expect([url, (await call(handler, method, url, w.T1, params, body)).status]).toEqual([url, 403]);
            // ERP off: the same address is not there.
            expect([url, (await call(handler, method, url, w.T3, params, body)).status]).toEqual([url, 404]);
        }
        expect(await written()).toEqual(before);
        expect((await call(crmAccountsRoute.GET, 'GET', '/crm/accounts', w.T1)).status).toBe(404);
        expect([403, 404]).toContain((await call(controlsRoute.GET, 'GET', '/controls', w.T1)).status);
        const search = await call(searchRoute.GET, 'GET', '/search?q=Findable', w.T1);
        expect([search.status, (search.json as { hits: unknown[] }).hits]).toEqual([200, []]);
        const off = await w.ctxOf(w.T3, 'owner3');
        for (const refused of [() => getErpBankReconciliation(off, b.bankAccountId), () => listErpBankMovements(off, b.bookId), () => readErpBankFeed(off, feed.id)]) {
            expect(await reasonOf(refused())).toMatch(/MODULE_NOT_GRANTED|MODULE_NOT_HELD/);
        }
        // The bank adds no background job, no search and no export route of its own.
        const bankApis = ERP_MANIFEST.apis.filter((a) => /bank/i.test(a));
        expect(bankApis.length).toBeGreaterThan(0);
        // The palette's search reads items, orders, accounts and assets alone (tests/unit/erp/search-reads.test.ts).
        expect([ERP_MANIFEST.jobs.filter((j) => /bank/i.test(j)), ERP_MANIFEST.search, bankApis.filter((a) => /export|download|csv/i.test(a))]).toEqual([[], ['erp.search.quick'], []]);
        // Another workspace that holds ERP and the bank key sees nothing of this one.
        const other = await w.ctxOf(w.T2, 'owner2');
        for (const refused of [() => getErpBankReconciliation(other, b.bankAccountId), () => getErpBankMatch(other, m.id), () => readErpBankFeed(other, feed.id)]) {
            expect(await reasonOf(refused())).toBe('status-404');
        }
    });

    test('a person whose bank access is taken away, or who is demoted, is refused at the next call', async () => {
        await importOf('2026-02-10', '2026-02-10', '1000.00', '1300.00', [{ day: '2026-02-10', amount: '300,00', id: 'P-1' }]);
        const set = (data: { restrictedAccess?: string[]; role?: 'READER' }) => prisma.tenantMembership.updateMany({ where: { tenantId: w.T1, userId: w.user.clerk }, data });
        await set({ role: 'READER' });
        expect((await listErpBankMovements(await clerk(), b.bookId)).items).toHaveLength(1);
        expect(await reasonOf(importOf('2026-02-11', '2026-02-11', '1300.00', '1300.00', []))).toBe('ERP_ACCOUNTING_MANAGE_REQUIRED');
        await set({ restrictedAccess: [] });
        expect(await reasonOf(listErpBankMovements(await clerk(), b.bookId))).toBe('ERP_BANK_VIEW_REQUIRED');
        expect(await reasonOf(tie())).toBe('ERP_BANK_VIEW_REQUIRED');
    });
});

describe('recovery', () => {
    test('feeds and matching stopped: lines kept, the cursor back at a verified checkpoint, and a posted error undone by a reviewed unmatch', async () => {
        const { item } = await postedInvoice(prisma, await clerk(), b);
        const feed = await connect();
        scriptSyntheticBank(IBAN_MAIN, { pages: [
            page('2026-02-10', '2026-02-10', '1000.00', '1300.00', [{ id: 'K-1', bookingDay: '2026-02-10', amount: '300.00' }]),
            page('2026-02-11', '2026-02-11', '1300.00', '1310.00', [{ id: 'K-2', bookingDay: '2026-02-11', amount: '10.00' }]),
        ] });
        await readErpBankFeed(await clerk(), feed.id);
        const wrong = await propose(pay(await movementOf('K-1'), item.id, '300.00'));
        await approve(wrong.id);
        const lines = await prisma.erpBankStatementLine.findMany({ where: { tenantId: w.T1 }, orderBy: { id: 'asc' } });

        Object.assign(mockBrakes, { feeds: false, matching: false });
        expect(await reasonOf(readErpBankFeed(await clerk(), feed.id))).toBe('ERP_BANK_FEEDS_PAUSED');
        expect(await reasonOf(suggestErpBankMatches(await clerk(), await movementOf('K-2')))).toBe('ERP_BANK_MATCHING_PAUSED');
        const held = await getErpBankFeed(await clerk(), feed.id);
        const good = held.checkpoints.find((c) => c.sequence === 1);
        await settleErpBankFeed(await clerk(), feed.id, { expectedVersion: held.version, action: 'ROLL_BACK', checkpointId: good?.id });
        expect((await prisma.erpBankFeedConnection.findUniqueOrThrow({ where: { id: feed.id } })).syncCursor).toBe('syn.1');
        // The posted error goes only through a second person, and by a linked entry.
        const asked = await requestErpBankUnmatch(await owner(), wrong.id, { expectedVersion: 2, unmatchCode: 'WRONG_ITEM', unmatchDay: '2026-02-12' });
        expect(await reasonOf(decideErpBankUnmatch(await owner(), wrong.id, { expectedVersion: 3, decision: 'APPROVE' }))).toBe('ERP_BANK_SELF_APPROVAL');
        expect([asked.match.status, await cash()]).toEqual(['UNMATCH_REQUESTED', '1300.00']);
        await decideErpBankUnmatch(await w.ctxOf(w.T1, 'controller'), wrong.id, { expectedVersion: 3, decision: 'APPROVE' });
        expect([await owed(item.id), await cash()]).toEqual(['480.00', '1000.00']);
        expect(await prisma.erpBankStatementLine.findMany({ where: { tenantId: w.T1 }, orderBy: { id: 'asc' } })).toEqual(lines);

        Object.assign(mockBrakes, { feeds: true, matching: true });
        expect(await readErpBankFeed(await clerk(), feed.id)).toMatchObject({ outcome: 'CAUGHT_UP', statements: 0, replayed: 1 });
        expect(await counted()).toEqual([30000, 1000]);
        await assertBooksAgree();
    });
});

describe('НАП: a receipt, a payment and an invoice are three references', () => {
    test('approving a match changes no document, claims no filing and reaches no service', async () => {
        const fetchSpy = jest.spyOn(globalThis, 'fetch');
        try {
            const { item, doc } = await postedInvoice(prisma, await clerk(), b);
            await importOf('2026-02-10', '2026-02-10', '1000.00', '1480.00', [{ day: '2026-02-10', amount: '480,00', id: 'N-1', reference: doc.documentNumber as string }]);
            const document = () => prisma.erpSalesDocument.findUniqueOrThrow({ where: { id: doc.id } });
            const filings = () => Promise.all([prisma.erpFilingObligation.count({ where: { tenantId: w.T1 } }), prisma.erpNapAuthority.count({ where: { tenantId: w.T1 } })]);
            const [before, filed] = [await document(), await filings()];
            const { match } = await approve((await propose(pay(await movementOf('N-1'), item.id, '480.00'))).id);
            // The invoice is settled, and says no more about a receipt or a filing than it did.
            expect(await owed(item.id)).toBe('0.00');
            expect(await document()).toEqual(before);
            expect(await filings()).toEqual(filed);
            expect(new Set([match.id, doc.id, await movementOf('N-1')]).size).toBe(3);
            expect(Object.keys(match).filter((k) => /fiscal|fil(e|ing)|nap/i.test(k))).toEqual([]);
            expect(fetchSpy).not.toHaveBeenCalled();
        } finally {
            fetchSpy.mockRestore();
        }
        // No bank code on the server calls the network or asks for a signing credential.
        const files = repoRelativeFiles().filter((f) => /^src\/(app-layer\/usecases\/erp|lib\/erp)\/.*bank/.test(f) && /\.tsx?$/.test(f));
        expect(files.length).toBeGreaterThan(10);
        const reaching = files.filter((f) => {
            const text = fs.readFileSync(path.join(process.cwd(), f), 'utf8');
            return !/-(ui|screens)\.ts$/.test(f) && /\bfetch\(|https?:\/\/(?!localhost)|privateKey|signingKey|\bPIN\b/.test(text);
        });
        expect(reaching).toEqual([]);
    });
});
