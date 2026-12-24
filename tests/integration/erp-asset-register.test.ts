/**
 * The fixed-asset register (Inflect Business P18.1) against the real database
 * with row-level security live: from a posted purchase to an asset, two
 * people, one purchase capitalised once, and nothing rewritten.
 */
import { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld, reasonOf } from '../helpers/erp-ledger-fixture';
import { assetWorld, COMPUTERS, type AssetBook } from '../helpers/erp-assets-fixture';
import { runInTenantContext } from '@/lib/db-context';
import { approveErpAsset } from '@/app-layer/usecases/erp/assets/capitalize';
import { draftErpAsset, rejectErpAsset, submitErpAsset, withdrawErpAsset } from '@/app-layer/usecases/erp/assets/assets';
import { createErpAssetClass, listErpAssetClasses, updateErpAssetClass } from '@/app-layer/usecases/erp/assets/classes';
import { getErpAsset, listErpAssets } from '@/app-layer/usecases/erp/assets/reads';
import { reverseErpJournal } from '@/app-layer/usecases/erp/journals';

jest.mock('@/lib/storage/av-scan', () => {
    const actual = jest.requireActual('@/lib/storage/av-scan');
    return { ...actual, scanBuffer: async () => ({ status: 'CLEAN', engine: 'test', durationMs: 1 }) };
});

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);
const w = ledgerWorld(prisma, 'erpasset', { explicitT1: true });
const a = assetWorld(prisma, w);
let book: AssetBook;
let other: AssetBook;

beforeAll(async () => {
    await w.setUp();
    book = await a.openAssetBook('AST', '200000601', ['2026-01', '2026-02', '2026-03', '2026-04']);
    other = await a.openAssetBook('AST2', '200000602', ['2026-01', '2026-02']);
});

afterAll(async () => {
    await w.tearDown(a.tables());
    await prisma.$disconnect();
});

const actions = async (entityId: string) =>
    (await prisma.auditLog.findMany({ where: { tenantId: w.T1, entityId }, select: { action: true, detailsJson: true }, orderBy: { createdAt: 'asc' } }));

describe('from a purchase to the register', () => {
    it('capitalises a posted bill by the approver\'s hand, in one journal', async () => {
        const bill = await a.bill(book, '2026-01-10', 120_000);
        const waiting = await a.submitted(book, a.draftOf(book, bill.id, '2026-01-10', 120_000));
        expect(waiting.assetStatus).toBe('PENDING_APPROVAL');
        const done = await approveErpAsset(await a.as('controller'), book.bookId, waiting.id, { expectedVersion: waiting.version });
        expect(done).toMatchObject({ assetStatus: 'ACTIVE', costMinor: '120000' });
        const journal = await prisma.erpJournal.findUniqueOrThrow({ where: { id: done.capitalizationJournalId as string }, include: { lines: { include: { account: true }, orderBy: { lineNo: 'asc' } } } });
        expect(journal.status).toBe('POSTED');
        expect(journal.lines.map((l) => [l.account.code, l.debitMinor, l.creditMinor]).sort()).toEqual([['204', 120_000, expect.anything()], ['602', expect.anything(), 120_000]].sort());
        const detail = await getErpAsset(await a.as('reader'), book.bookId, done.id);
        const accounting = detail.components[0].schedules.find((s) => s.purpose === 'BOOK');
        expect(accounting?.forecast[0]).toMatchObject({ periodCode: '2026-02', amountMinor: '10000' });
        expect(accounting?.forecast).toHaveLength(12);
        // Asking again answers the same and posts nothing.
        const before = await prisma.erpJournal.count({ where: { bookId: book.bookId } });
        const again = await approveErpAsset(await a.as('controller'), book.bookId, done.id, { expectedVersion: waiting.version });
        expect(again.id).toBe(done.id);
        expect(await prisma.erpJournal.count({ where: { bookId: book.bookId } })).toBe(before);
        const rows = await actions(done.id);
        expect(rows.map((r) => r.action)).toEqual(expect.arrayContaining(['ERP_ASSET_DRAFTED', 'ERP_ASSET_SUBMITTED', 'ERP_ASSET_APPROVED']));
        expect(JSON.stringify(rows.map((r) => r.detailsJson))).not.toContain('Laptop');
    });

    it('posts nothing when the purchase already stands on the cost account, and takes an old asset as it stands', async () => {
        const j = await a.journal(book, '2026-01-12', '204', '499', 90_000);
        const journals = await prisma.erpJournal.count({ where: { bookId: book.bookId } });
        const direct = await a.approved(book, a.draftOf(book, '', '2026-01-12', 90_000, { source: { kind: 'JOURNAL', journalId: j.id, accountCode: '204' } }));
        expect(direct).toMatchObject({ assetStatus: 'ACTIVE', capitalizationJournalId: null });
        const old = await a.approved(book, a.draftOf(book, '', '2024-06-01', 60_000, {
            source: { kind: 'OPENING', openingPeriod: '2026-01' }, components: [{ label: 'Server', costMinor: 60_000, lifeMonths: 6, priorBookMinor: 45_000, priorTaxMinor: 40_000 }],
        }));
        expect(old).toMatchObject({ assetStatus: 'ACTIVE', capitalizationJournalId: null });
        const detail = await getErpAsset(await a.as('reader'), book.bookId, old.id);
        expect(detail.components[0].schedules.find((s) => s.purpose === 'BOOK')?.forecast[0]).toMatchObject({ amountMinor: '2500' });
        expect(await prisma.erpJournal.count({ where: { bookId: book.bookId } })).toBe(journals);
    });

    it('refuses a purchase that is not posted, reversed, of another book, or too small', async () => {
        const clerk = await a.as('clerk');
        const unposted = await a.bill(book, '2026-01-11', 5_000, { post: false });
        expect(await reasonOf(draftErpAsset(clerk, book.bookId, a.draftOf(book, unposted.id, '2026-01-11', 5_000)))).toBe('ERP_ASSET_SOURCE_NOT_POSTED');
        const foreign = await a.bill(other, '2026-01-11', 5_000);
        expect(await reasonOf(draftErpAsset(clerk, book.bookId, a.draftOf(book, foreign.id, '2026-01-11', 5_000)))).toBe('status-404');
        const j = await a.journal(book, '2026-01-13', '602', '499', 7_000);
        await reverseErpJournal(await a.as('controller'), j.id, { commandId: a.cmd(), entryDate: '2026-01-14' });
        expect(await reasonOf(draftErpAsset(clerk, book.bookId, a.draftOf(book, '', '2026-01-13', 7_000, { source: { kind: 'JOURNAL', journalId: j.id, accountCode: '602' } })))).toBe('ERP_ASSET_SOURCE_NOT_POSTED');
        const small = await a.bill(book, '2026-01-15', 10_000);
        const above = await draftErpAsset(clerk, book.bookId, a.draftOf(book, small.id, '2026-01-15', 10_001)).then(
            (d) => submitErpAsset(clerk, book.bookId, d.id, { expectedVersion: d.version }), (e: unknown) => Promise.reject(e),
        ).then(() => 'resolved', (e: { details?: { reason?: string } }) => e.details?.reason);
        expect(above).toBe('ERP_ASSET_ABOVE_SOURCE');
    });

    it('two assets racing for one purchase leave one of them out', async () => {
        const bill = await a.bill(book, '2026-01-16', 100_000);
        const clerk = await a.as('clerk');
        const made = [];
        for (const _ of [1, 2]) made.push(await draftErpAsset(clerk, book.bookId, a.draftOf(book, bill.id, '2026-01-16', 60_000)));
        const outcomes = await Promise.all(made.map((d) => reasonOf(submitErpAsset(clerk, book.bookId, d.id, { expectedVersion: d.version }))));
        expect(outcomes.sort()).toEqual(['ERP_ASSET_ABOVE_SOURCE', 'resolved']);
    });

    it('two approvals of one asset at once post one journal', async () => {
        const bill = await a.bill(book, '2026-01-17', 50_000);
        const waiting = await a.submitted(book, a.draftOf(book, bill.id, '2026-01-17', 50_000));
        const outcomes = await Promise.all((['owner', 'controller'] as const).map(async (p) => reasonOf(approveErpAsset(await a.as(p), book.bookId, waiting.id, { expectedVersion: waiting.version }))));
        expect(outcomes).toContain('resolved');
        expect(await prisma.erpSourceEvent.count({ where: { bookId: book.bookId, sourceSystem: 'ERP_ASSETS', sourceId: waiting.id } })).toBe(1);
        expect((await prisma.fixedAsset.findUniqueOrThrow({ where: { id: waiting.id } })).assetStatus).toBe('ACTIVE');
    });
});

describe('who may, and on which version', () => {
    it('refuses the preparer, a person without the key, a reader and a key', async () => {
        const bill = await a.bill(book, '2026-01-18', 40_000);
        const controller = await a.as('controller');
        const mine = await draftErpAsset(controller, book.bookId, a.draftOf(book, bill.id, '2026-01-18', 40_000));
        const waiting = await submitErpAsset(await a.as('clerk'), book.bookId, mine.id, { expectedVersion: mine.version });
        const at = { expectedVersion: waiting.version };
        expect(await reasonOf(approveErpAsset(controller, book.bookId, waiting.id, at))).toBe('ERP_ASSET_SELF_APPROVAL');
        const denied = await prisma.auditLog.count({ where: { tenantId: w.T1, action: 'AUTHZ_DENIED', entityId: waiting.id } });
        expect(denied).toBe(1);
        expect(await reasonOf(approveErpAsset(await a.as('clerk'), book.bookId, waiting.id, at))).toBe('ERP_ACCOUNTING_APPROVE_REQUIRED');
        expect(await reasonOf(draftErpAsset(await a.as('reader'), book.bookId, a.draftOf(book, bill.id, '2026-01-18', 1)))).toBe('ERP_ACCOUNTING_MANAGE_REQUIRED');
        const key = { ...(await a.as('owner')), apiKeyId: 'key_1' };
        expect(await reasonOf(approveErpAsset(key, book.bookId, waiting.id, at))).toBe('ERP_PERSON_REQUIRED');
        expect((await prisma.fixedAsset.findUniqueOrThrow({ where: { id: waiting.id } })).assetStatus).toBe('PENDING_APPROVAL');
        expect(await reasonOf(approveErpAsset(await a.as('owner'), book.bookId, waiting.id, { expectedVersion: 1 }))).toBe('ERP_STALE_VERSION');
        const back = await rejectErpAsset(await a.as('owner'), book.bookId, waiting.id, { ...at, closedCode: 'WRONG_AMOUNT' });
        expect(back).toMatchObject({ assetStatus: 'REJECTED', closedCode: 'WRONG_AMOUNT' });
    });

    it('answers another workspace and another book with a 404', async () => {
        const mine = await a.owned(book, '2026-01-19', 10_000);
        expect(await reasonOf(getErpAsset(await a.as('owner2'), book.bookId, mine.id))).toBe('status-404');
        expect(await reasonOf(getErpAsset(await a.as('owner'), other.bookId, mine.id))).toBe('status-404');
        expect(await reasonOf(listErpAssets(await a.as('owner2'), book.bookId))).toBe('status-404');
        expect(await reasonOf(listErpAssets(await w.ctxOf(w.T3, 'owner3'), book.bookId))).toBe('MODULE_NOT_GRANTED');
    });

    it('replays a command, and refuses its id for something else', async () => {
        const bill = await a.bill(book, '2026-01-20', 30_000);
        const clerk = await a.as('clerk');
        const input = a.draftOf(book, bill.id, '2026-01-20', 30_000);
        const [one, two] = await Promise.all([draftErpAsset(clerk, book.bookId, input), draftErpAsset(clerk, book.bookId, input)]);
        expect(one.id).toBe(two.id);
        expect(await reasonOf(draftErpAsset(clerk, book.bookId, { ...input, label: 'Printer' }))).toBe('ERP_COMMAND_REUSED');
        const gone = await withdrawErpAsset(clerk, book.bookId, one.id, { expectedVersion: one.version, closedCode: 'DUPLICATE' });
        expect(gone.assetStatus).toBe('WITHDRAWN');
    });
});

describe('classes', () => {
    it('a changed class sends a waiting asset back, and a retired one takes no more', async () => {
        const clerk = await a.as('clerk');
        const made = await createErpAssetClass(clerk, book.bookId, { code: 'TOOLS', label: 'Tools', usefulLifeMonths: 24, taxCategory: 'VII', ...COMPUTERS });
        const bill = await a.bill(book, '2026-01-21', 20_000);
        const waiting = await a.submitted(book, a.draftOf(book, bill.id, '2026-01-21', 20_000, { classId: made.id }));
        expect(await reasonOf(updateErpAssetClass(clerk, book.bookId, made.id, { expectedVersion: 7, label: 'Hand tools' }))).toBe('ERP_STALE_VERSION');
        const next = await updateErpAssetClass(clerk, book.bookId, made.id, { expectedVersion: made.version, lossAccount: '608' });
        expect(await reasonOf(approveErpAsset(await a.as('controller'), book.bookId, waiting.id, { expectedVersion: waiting.version }))).toBe('ERP_ASSET_CLASS_CHANGED');
        await updateErpAssetClass(clerk, book.bookId, made.id, { expectedVersion: next.version, retire: true });
        expect(await reasonOf(draftErpAsset(clerk, book.bookId, a.draftOf(book, bill.id, '2026-01-21', 1_000, { classId: made.id })))).toBe('ERP_ASSET_CLASS_RETIRED');
        expect((await listErpAssetClasses(await a.as('reader'), book.bookId)).classes.map((c) => c.code)).toEqual(['COMP', 'TOOLS']);
        // A subledger's account is never an asset's.
        expect(await reasonOf(createErpAssetClass(clerk, book.bookId, { code: 'BAD', label: 'Bad', usefulLifeMonths: 24, taxCategory: 'VII', ...COMPUTERS, gainAccount: '411' }))).toBe('ERP_ASSET_ACCOUNT_REFUSED');
    });
});

describe('a closed month', () => {
    it('refuses the journal in it, and takes another day the approver names', async () => {
        const bill = await a.bill(other, '2026-01-10', 24_000);
        const waiting = await a.submitted(other, a.draftOf(other, bill.id, '2026-01-10', 24_000));
        await a.closeMonth(other, '2026-01');
        const at = { expectedVersion: waiting.version };
        expect(await reasonOf(approveErpAsset(await a.as('controller'), other.bookId, waiting.id, at))).toBe('ERP_PERIOD_CLOSED');
        const done = await approveErpAsset(await a.as('controller'), other.bookId, waiting.id, { ...at, entryDate: '2026-02-01' });
        expect(done.assetStatus).toBe('ACTIVE');
        expect(await a.balance(other, '204', '2026-01-31')).toBe(0);
        expect(await a.balance(other, '204', '2026-02-28')).toBe(24_000);
    });
});

describe('the database refuses what the product never writes', () => {
    it('an asset approved by hand, more than its purchase, a rewritten cost, a deleted row', async () => {
        const bill = await a.bill(book, '2026-01-22', 10_000);
        const waiting = await a.submitted(book, a.draftOf(book, bill.id, '2026-01-22', 10_000));
        const byHand = { assetStatus: 'ACTIVE', approvedByUserId: w.user.controller, approvedAt: new Date(), version: waiting.version + 1 } as const;
        await expect(prisma.fixedAsset.update({ where: { id: waiting.id }, data: byHand })).rejects.toThrow('ERP_ASSET_JOURNAL');
        await expect(prisma.fixedAsset.update({ where: { id: waiting.id }, data: { costMinor: 1, version: waiting.version + 1 } })).rejects.toThrow('ERP_ASSET_FIXED');
        await expect(prisma.fixedAsset.update({ where: { id: waiting.id }, data: { assetStatus: 'DRAFT', version: waiting.version + 1 } })).rejects.toThrow(/ERP_ASSET_FIXED|check constraint/);
        const second = await draftErpAsset(await a.as('clerk'), book.bookId, a.draftOf(book, bill.id, '2026-01-22', 10_000)).catch((e: { details?: { reason?: string } }) => e.details?.reason);
        if (typeof second !== 'string' && second) {
            await expect(prisma.fixedAsset.update({ where: { id: second.id }, data: { assetStatus: 'PENDING_APPROVAL', submittedAt: new Date(), version: 2 } })).rejects.toThrow('ERP_ASSET_ABOVE_SOURCE');
        }
        await expect(prisma.fixedAssetComponent.updateMany({ where: { assetId: waiting.id }, data: { costMinor: 5 } })).rejects.toThrow('ERP_ASSET_WRITTEN_ONCE');
        await expect(prisma.fixedAssetSchedule.updateMany({ where: { assetId: waiting.id }, data: { lifeMonths: 5 } })).rejects.toThrow('ERP_ASSET_WRITTEN_ONCE');
        await expect(prisma.fixedAssetAllocation.updateMany({ where: { assetId: waiting.id }, data: { fromPeriod: '2026-03' } })).rejects.toThrow('ERP_ASSET_WRITTEN_ONCE');
        const clerk = await a.as('clerk');
        await expect(runInTenantContext(clerk, (db) => db.fixedAsset.deleteMany({ where: { id: waiting.id } }))).rejects.toThrow();
        const owner2 = await a.as('owner2');
        expect(await runInTenantContext(owner2, (db) => db.fixedAsset.count({ where: { id: waiting.id } }))).toBe(0);
    });
});
