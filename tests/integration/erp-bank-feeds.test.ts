/**
 * P20.1b — READ-ONLY BANK FEEDS (Inflect Business), against the real database
 * with row-level security live and the synthetic bank.
 *
 * What the part carries: a feed is connected under a recorded consent by
 * somebody who may approve, and its token is stored encrypted; each page and
 * the cursor commit together, so a read cut short is continued and repeats
 * nothing; the same days through a file and a feed hold each transaction
 * once; a page that does not follow leaves a gap that stops the feed until a
 * person rolls back to a verified checkpoint or accepts it; a consent revoked
 * in the middle of a read stops everything after it; an ended consent is not
 * used; a page for another account, or one that does not add up, keeps
 * nothing; the brake asks nothing of the bank.
 */
import { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld, reasonOf } from '../helpers/erp-ledger-fixture';
import { bankBook, bankTables, IBAN_BUYER, IBAN_MAIN, IBAN_USD, importLines, type BankBook } from '../helpers/erp-bank-fixture';
import { connectErpBankFeed, getErpBankFeed, listErpBankFeeds, pauseErpBankFeed, readErpBankFeed, revokeErpBankFeed, settleErpBankFeed } from '@/app-layer/usecases/erp/bank-feeds';
import { listErpBankReviewLines } from '@/app-layer/usecases/erp/bank-statements';
import { clearSyntheticBank, scriptSyntheticBank } from '@/lib/erp/bank-feed/synthetic';
import { addDays } from '@/lib/erp/sales';

let mockFeedsActive = true;
jest.mock('@/lib/erp/bank-brake', () => Object.defineProperty({ ...jest.requireActual('@/lib/erp/bank-brake') }, 'ERP_BANK_FEEDS_ACTIVE', { enumerable: true, get: () => mockFeedsActive }));

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(180_000);
const w = ledgerWorld(prisma, 'erpbf');
let b: BankBook;
const today = new Date().toISOString().slice(0, 10);
const consent = { provider: 'SYNTHETIC', consentReference: 'CONSENT-1', consentExpiresOn: addDays(today, 90) };

beforeAll(async () => {
    await w.setUp();
    b = await bankBook(prisma, w);
});
afterAll(async () => {
    await w.tearDown(bankTables(prisma));
    await prisma.$disconnect();
});
afterEach(() => {
    mockFeedsActive = true;
    clearSyntheticBank();
});

type Tx = { id?: string; bookingDay: string; amount: string; reference?: string; payer?: string };
const page = (fromDay: string, toDay: string, opening: string, closing: string, transactions: Tx[], over: Record<string, unknown> = {}) =>
    ({ accountIdentifier: IBAN_MAIN, currency: 'EUR', fromDay, toDay, opening, closing, transactions, ...over });
const P1 = page('2026-01-01', '2026-01-31', '1000.00', '1300.00', [{ id: 'T-1', bookingDay: '2026-01-10', amount: '300.00', reference: 'INV-1' }]);
const P2 = page('2026-02-01', '2026-02-10', '1300.00', '1297.50', [{ id: 'T-2', bookingDay: '2026-02-03', amount: '-2.50' }]);
const P3 = page('2026-02-11', '2026-02-20', '1297.50', '1397.50', [{ id: 'T-3', bookingDay: '2026-02-12', amount: '100.00' }]);

const movements = (accountId = b.bankAccountId) => prisma.erpBankMovement.count({ where: { bankAccountId: accountId } });
const live = async () => prisma.erpBankFeedConnection.findFirstOrThrow({ where: { bankAccountId: b.bankAccountId, revokedAt: null } });

test('connecting takes an approver and records the consent; the token is ciphertext', async () => {
    const [clerk, owner] = [await w.ctxOf(w.T1, 'clerk'), await w.ctxOf(w.T1, 'owner')];
    expect(await reasonOf(connectErpBankFeed(clerk, b.bankAccountId, consent))).toBe('ERP_ACCOUNTING_APPROVE_REQUIRED');
    expect(await reasonOf(connectErpBankFeed({ ...owner, apiKeyId: 'k' }, b.bankAccountId, consent))).toBe('ERP_PERSON_REQUIRED');
    expect(await reasonOf(connectErpBankFeed(owner, b.bankAccountId, { ...consent, consentExpiresOn: addDays(today, 181) }))).toBe('ERP_BANK_CONSENT_DAYS');
    expect(await reasonOf(connectErpBankFeed(owner, b.bankAccountId, { ...consent, provider: 'OTHER' }))).toBe('ERP_BANK_FEED_PROVIDER');
    scriptSyntheticBank(IBAN_MAIN, { pages: [], failure: 'REFUSED' });
    expect(await reasonOf(connectErpBankFeed(owner, b.bankAccountId, consent))).toBe('ERP_BANK_FEED_REFUSED');
    clearSyntheticBank();
    const both = await Promise.allSettled([1, 2].map(() => connectErpBankFeed(owner, b.bankAccountId, consent)));
    expect(both.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const feed = await live();
    expect(await getErpBankFeed(owner, feed.id)).toMatchObject({ consent: { scope: 'TRANSACTIONS_READ', reference: 'CONSENT-1', consentedByUserId: w.user.owner, expired: false }, lastRead: null, can: { read: true } });
    const [raw] = await prisma.$queryRawUnsafe<Array<{ feedGrantToken: string }>>('SELECT "feedGrantToken" FROM "ErpBankFeedConnection" WHERE "id" = $1', feed.id);
    expect(raw.feedGrantToken).toMatch(/^v[12]:/);
});

test('pages follow each other; a read cut short continues and repeats nothing', async () => {
    const clerk = await w.ctxOf(w.T1, 'clerk');
    const { id } = await live();
    // The bank goes away after the first page.
    let answered = 0;
    scriptSyntheticBank(IBAN_MAIN, { pages: [P1, P2], beforePage: () => { if (++answered > 1) throw new Error('the line dropped'); } });
    const cut = await readErpBankFeed(clerk, id);
    expect(cut).toMatchObject({ outcome: 'FAILED', failure: 'UNAVAILABLE', statements: 1, counts: { new: 1 }, feed: { lastSuccessAt: null } });
    expect((await live()).syncCursor).toBe('syn.1');
    scriptSyntheticBank(IBAN_MAIN, { pages: [P1, P2] });
    const rest = await readErpBankFeed(clerk, id);
    expect(rest).toMatchObject({ outcome: 'CAUGHT_UP', statements: 1, counts: { new: 1 } });
    expect(rest.feed.lastSuccessAt).not.toBeNull();
    expect(rest.feed.checkpoints.map((c) => [c.sequence, c.verified])).toEqual([[2, true], [1, true]]);
    expect(await readErpBankFeed(clerk, id)).toMatchObject({ outcome: 'CAUGHT_UP', statements: 0, replayed: 0 });
    expect(await movements()).toBe(2);
});

test('two reads at once write each page once', async () => {
    const clerk = await w.ctxOf(w.T1, 'clerk');
    const { id } = await live();
    scriptSyntheticBank(IBAN_MAIN, { pages: [P1, P2, P3], beforePage: () => new Promise((r) => setTimeout(r, 20)) });
    const reads = await Promise.all([readErpBankFeed(clerk, id), readErpBankFeed(clerk, id), readErpBankFeed(clerk, id)]);
    expect(reads.reduce((n, r) => n + r.statements, 0)).toBe(1);
    expect(reads.map((r) => r.outcome).sort()).toEqual(['CAUGHT_UP', 'INTERRUPTED', 'INTERRUPTED']);
    expect(await movements()).toBe(3);
});

test('a rolled-back cursor reads the days again and holds each transaction once', async () => {
    const clerk = await w.ctxOf(w.T1, 'clerk');
    const { id } = await live();
    scriptSyntheticBank(IBAN_MAIN, { pages: [P1, P2, P3] });
    const before = await getErpBankFeed(clerk, id);
    const first = before.checkpoints.find((c) => c.sequence === 1);
    const back = await settleErpBankFeed(clerk, id, { expectedVersion: before.version, action: 'ROLL_BACK', checkpointId: first?.id });
    expect(back.checkpoints.filter((c) => c.rolledBackAt).map((c) => c.sequence)).toEqual([3, 2]);
    expect(await readErpBankFeed(clerk, id)).toMatchObject({ outcome: 'CAUGHT_UP', statements: 0, replayed: 2 });
    // To the very start, and with an expired cursor, the same.
    await settleErpBankFeed(clerk, id, { expectedVersion: (await live()).version, action: 'ROLL_BACK' });
    expect(await readErpBankFeed(clerk, id)).toMatchObject({ outcome: 'CAUGHT_UP', statements: 0, replayed: 3 });
    scriptSyntheticBank(IBAN_MAIN, { pages: [P1, P2, P3], expired: ['syn.3'] });
    expect(await readErpBankFeed(clerk, id)).toMatchObject({ outcome: 'CAUGHT_UP', restarted: true, statements: 0, replayed: 3 });
    expect(await movements()).toBe(3);
    // A checkpoint already rolled back is not one to stand on.
    expect(await reasonOf(settleErpBankFeed(clerk, id, { expectedVersion: (await live()).version, action: 'ROLL_BACK', checkpointId: first?.id }))).toBe('ERP_BANK_CHECKPOINT_UNVERIFIED');
});

test('the same days through a file: the bank\'s ids match, and a look-alike waits', async () => {
    const clerk = await w.ctxOf(w.T1, 'clerk');
    const file = await importLines(clerk, b, {
        from: '2026-01-01', to: '2026-02-10', opening: '1000.00', closing: '1597.50',
        lines: [
            { day: '2026-01-10', amount: '300,00', id: 'T-1', reference: 'INV-1' },
            // A second real receipt of the same day and amount, by its reference.
            { day: '2026-01-10', amount: '300,00', reference: 'INV-9' },
            { day: '2026-02-03', amount: '-2,50' },
        ],
    });
    expect(file.counts).toEqual({ new: 1, same: 1, review: 1 });
    expect(await movements()).toBe(4);
    expect((await listErpBankReviewLines(clerk, b.bankAccountId)).items).toMatchObject([{ amount: '-2.50', candidates: [{ externalId: 'T-2' }] }]);
});

test('a page that does not follow leaves a gap: the feed stops until a person settles it', async () => {
    const [clerk, owner] = [await w.ctxOf(w.T1, 'clerk'), await w.ctxOf(w.T1, 'owner')];
    const { id } = await live();
    await settleErpBankFeed(clerk, id, { expectedVersion: (await live()).version, action: 'ROLL_BACK' });
    const jumped = page('2026-03-01', '2026-03-10', '1400.00', '1410.00', [{ id: 'T-5', bookingDay: '2026-03-02', amount: '10.00' }]);
    const missing = page('2026-02-21', '2026-02-28', '1397.50', '1400.00', [{ id: 'T-4', bookingDay: '2026-02-22', amount: '2.50' }]);
    scriptSyntheticBank(IBAN_MAIN, { pages: [P1, P2, P3, jumped] });
    const gap = await readErpBankFeed(clerk, id);
    expect(gap).toMatchObject({ outcome: 'GAP', feed: { can: { read: false, settleGap: true } } });
    expect(gap.feed.checkpoints[0]).toMatchObject({ verified: false, gap: '2.50', canRollBackTo: false });
    expect(await reasonOf(readErpBankFeed(clerk, id))).toBe('ERP_BANK_FEED_GAP_OPEN');
    // What the page said is kept.
    expect(await movements()).toBe(5);
    const version = gap.feed.version;
    expect(await reasonOf(settleErpBankFeed(clerk, id, { expectedVersion: version, action: 'ROLL_BACK', checkpointId: gap.feed.checkpoints[0].id }))).toBe('ERP_BANK_CHECKPOINT_UNVERIFIED');
    expect(await reasonOf(settleErpBankFeed(clerk, id, { expectedVersion: version, action: 'ACCEPT_GAP' }))).toBe('ERP_ACCOUNTING_APPROVE_REQUIRED');
    // Rolled back to the verified page before it, the missing page heals the gap.
    await settleErpBankFeed(clerk, id, { expectedVersion: version, action: 'ROLL_BACK', checkpointId: gap.feed.checkpoints[1].id });
    scriptSyntheticBank(IBAN_MAIN, { pages: [P1, P2, P3, missing, jumped] });
    expect(await readErpBankFeed(clerk, id)).toMatchObject({ outcome: 'CAUGHT_UP', statements: 1, replayed: 1 });
    expect(await movements()).toBe(6);
    // Or an approver accepts it as it is, and the feed reads on.
    scriptSyntheticBank(IBAN_MAIN, { pages: [P1, P2, P3, missing, jumped, page('2026-03-11', '2026-03-12', '1500.00', '1500.00', []), page('2026-03-13', '2026-03-14', '1500.00', '1501.00', [{ id: 'T-6', bookingDay: '2026-03-13', amount: '1.00' }])] });
    const second = await readErpBankFeed(clerk, id);
    expect(second.outcome).toBe('GAP');
    await settleErpBankFeed(owner, id, { expectedVersion: second.feed.version, action: 'ACCEPT_GAP' });
    expect(await reasonOf(settleErpBankFeed(owner, id, { expectedVersion: second.feed.version + 1, action: 'ACCEPT_GAP' }))).toBe('ERP_BANK_FEED_NO_GAP');
    expect(await readErpBankFeed(clerk, id)).toMatchObject({ outcome: 'CAUGHT_UP', statements: 1 });
});

test('a page for another account, one that does not add up or cannot be read keeps nothing', async () => {
    const clerk = await w.ctxOf(w.T1, 'clerk');
    const { id, syncCursor } = await live();
    const base = Array.from({ length: Number(syncCursor?.slice(4)) }, () => null);
    const held = await movements();
    const bad = async (p: unknown) => { scriptSyntheticBank(IBAN_MAIN, { pages: [...base, p] }); return (await readErpBankFeed(clerk, id)).outcome; };
    const next = (over: Record<string, unknown>, tx: Tx[] = [{ id: 'T-7', bookingDay: '2026-03-16', amount: '1.00' }]) => page('2026-03-15', '2026-03-20', '1501.00', '1502.00', tx, over);
    expect(await bad(next({ accountIdentifier: IBAN_BUYER }))).toBe('ACCOUNT_MISMATCH');
    expect(await bad(next({ currency: 'USD' }))).toBe('ACCOUNT_MISMATCH');
    expect(await bad(next({ closing: '1503.00' }))).toBe('UNREADABLE');
    expect(await bad(next({ opening: 1501 }))).toBe('UNREADABLE');
    expect(await bad(next({}, [{ id: 'T-7', bookingDay: '2026-03-16', amount: '0.50' }, { id: 'T-7', bookingDay: '2026-03-16', amount: '0.50' }]))).toBe('UNREADABLE');
    expect(await bad(next({}, [{ id: 'T-7', bookingDay: '2026-04-16', amount: '1.00' }]))).toBe('UNREADABLE');
    expect(await movements()).toBe(held);
    expect((await live()).syncCursor).toBe(syncCursor);
});

test('a consent revoked during a read stops everything after it; the token goes at once', async () => {
    const [clerk, owner] = [await w.ctxOf(w.T1, 'clerk'), await w.ctxOf(w.T1, 'owner')];
    const feed = await live();
    const at = Number(feed.syncCursor?.slice(4));
    const held = await movements();
    const more = [
        page('2026-03-15', '2026-03-20', '1501.00', '1502.00', [{ id: 'T-8', bookingDay: '2026-03-16', amount: '1.00' }]),
        page('2026-03-21', '2026-03-25', '1502.00', '1503.00', [{ id: 'T-9', bookingDay: '2026-03-22', amount: '1.00' }]),
    ];
    scriptSyntheticBank(IBAN_MAIN, {
        pages: [...Array.from({ length: at }, () => null), ...more],
        beforePage: async (i) => { if (i === at + 1) expect(await revokeErpBankFeed(clerk, feed.id, { expectedVersion: feed.version })).toMatchObject({ providerReleased: true }); },
    });
    const read = await readErpBankFeed(clerk, feed.id);
    expect(read).toMatchObject({ outcome: 'INTERRUPTED', statements: 1, feed: { revoked: { code: 'BY_PERSON' }, can: { read: false, revoke: false } } });
    expect(await movements()).toBe(held + 1);
    expect(await prisma.erpBankFeedConnection.findUniqueOrThrow({ where: { id: feed.id } })).toMatchObject({ feedGrantToken: null });
    expect(await reasonOf(readErpBankFeed(clerk, feed.id))).toBe('ERP_BANK_FEED_REVOKED');
    expect(await reasonOf(revokeErpBankFeed(clerk, feed.id, { expectedVersion: feed.version + 1 }))).toBe('ERP_BANK_FEED_REVOKED');
    await expect(prisma.erpBankFeedConnection.update({ where: { id: feed.id }, data: { revokedAt: null } })).rejects.toThrow(/ERP_BANK_FEED_FIXED/);

    // Withdrawn at the bank instead: the feed ends the same way.
    clearSyntheticBank();
    const again = await connectErpBankFeed(owner, b.bankAccountId, { ...consent, consentReference: 'CONSENT-2' });
    scriptSyntheticBank(IBAN_MAIN, { pages: [], failure: 'GRANT_REVOKED' });
    expect(await readErpBankFeed(clerk, again.id)).toMatchObject({ outcome: 'REVOKED', feed: { revoked: { code: 'BY_PROVIDER', byUserId: null } } });
    expect((await listErpBankFeeds(clerk, b.bookId)).items).toHaveLength(2);
});

test('paused, braked or past its consent, a feed asks the bank nothing', async () => {
    const [clerk, owner] = [await w.ctxOf(w.T1, 'clerk'), await w.ctxOf(w.T1, 'owner')];
    const feed = await connectErpBankFeed(owner, b.usdAccountId, consent);
    let asked = 0;
    scriptSyntheticBank(IBAN_USD, { pages: [], beforePage: () => { asked++; } });
    const paused = await pauseErpBankFeed(clerk, feed.id, { expectedVersion: 1, paused: true });
    expect(await reasonOf(readErpBankFeed(clerk, feed.id))).toBe('ERP_BANK_FEED_PAUSED');
    expect(await reasonOf(pauseErpBankFeed(clerk, feed.id, { expectedVersion: 1, paused: false }))).toBe('ERP_STALE_VERSION');
    await pauseErpBankFeed(clerk, feed.id, { expectedVersion: paused.version, paused: false });
    mockFeedsActive = false;
    expect(await reasonOf(readErpBankFeed(clerk, feed.id))).toBe('ERP_BANK_FEEDS_PAUSED');
    expect(await reasonOf(connectErpBankFeed(owner, b.bankAccountId, consent))).toBe('ERP_BANK_FEEDS_PAUSED');
    // Recovery stays open while the brake is on.
    await settleErpBankFeed(clerk, feed.id, { expectedVersion: 3, action: 'ROLL_BACK' });
    mockFeedsActive = true;
    expect(asked).toBe(0);
    jest.useFakeTimers({ now: new Date(`${addDays(today, 91)}T08:00:00Z`), doNotFake: ['setTimeout', 'setInterval', 'setImmediate', 'nextTick', 'queueMicrotask', 'clearTimeout', 'clearInterval', 'clearImmediate', 'performance', 'hrtime'] });
    try {
        expect(await readErpBankFeed(clerk, feed.id)).toMatchObject({ outcome: 'CONSENT_EXPIRED', feed: { consent: { expired: true } } });
    } finally {
        jest.useRealTimers();
    }
    expect(asked).toBe(0);
    expect(await reasonOf(getErpBankFeed(await w.ctxOf(w.T1, 'reader'), feed.id))).toBe('ERP_BANK_VIEW_REQUIRED');
    expect(await reasonOf(getErpBankFeed(await w.ctxOf(w.T2, 'owner2'), feed.id))).toBe('status-404');
});
