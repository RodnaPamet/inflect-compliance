/**
 * A second reading of the fixed-asset register (Inflect Business P18.H),
 * against the real database: postings that stopped half way or were undone in
 * the ledger, closed months, an account restricted after the fact, the end of
 * a year, and a month with real assets closed by the period close itself.
 */
import { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld, reasonOf } from '../helpers/erp-ledger-fixture';
import { assetWorld, type AssetBook } from '../helpers/erp-assets-fixture';
import { closeCommand, closeWorld } from '../helpers/erp-close';
import { runInTenantContext } from '@/lib/db-context';
import { approveErpAsset } from '@/app-layer/usecases/erp/assets/capitalize';
import { rejectErpAsset, withdrawErpAsset } from '@/app-layer/usecases/erp/assets/assets';
import { approveErpDepreciation, discardErpDepreciation, prepareErpDepreciation } from '@/app-layer/usecases/erp/assets/depreciation';
import { approveErpAssetEvent, closeErpAssetEvent, type AssetChangeInput } from '@/app-layer/usecases/erp/assets/events';
import { getErpAsset, getErpAssetRollForward } from '@/app-layer/usecases/erp/assets/reads';
import { readFixedAssetsCloseSourceInTx } from '@/app-layer/usecases/erp/assets/close-source';
import { discardErpJournal, postErpJournal, postErpSourceEvent, reverseErpJournal } from '@/app-layer/usecases/erp/journals';
import { updateErpAccount } from '@/app-layer/usecases/erp/ledger-accounts';
import { freezeErpCloseRun, lockErpCloseRun } from '@/app-layer/usecases/erp/close/lock';
import { decideErpPeriodReopening, requestErpPeriodReopening } from '@/app-layer/usecases/erp/close/reopenings';
import { startErpCloseRun } from '@/app-layer/usecases/erp/close/runs';

jest.mock('@/lib/storage/av-scan', () => {
    const actual = jest.requireActual('@/lib/storage/av-scan');
    return { ...actual, scanBuffer: async () => ({ status: 'CLEAN', engine: 'test', durationMs: 1 }) };
});

let mockDieAfterPosting = false;
jest.mock('@/app-layer/usecases/erp/journals', () => {
    const actual = jest.requireActual('@/app-layer/usecases/erp/journals');
    return {
        ...actual,
        postErpSourceEvent: async (...args: unknown[]) => {
            const done = await actual.postErpSourceEvent(...args);
            if (mockDieAfterPosting) throw new Error('the process stopped here');
            return done;
        },
    };
});

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);
const w = ledgerWorld(prisma, 'erpasr', { explicitT1: true });
const a = assetWorld(prisma, w);
const c = closeWorld(prisma, w);
const MONTHS = Array.from({ length: 12 }, (_, i) => `2026-${String(i + 1).padStart(2, '0')}`);
let seq = 0;

beforeAll(() => w.setUp());
afterEach(() => { mockDieAfterPosting = false; });
afterAll(async () => {
    await c.tearDown(a.tables());
    await prisma.$disconnect();
});

/** Each case has a book of its own, so no case waits for another's months. */
const freshBook = (months = 4) => a.openAssetBook(`R${++seq}`, String(201_000_000 + seq), MONTHS.slice(0, months));
const prepare = async (b: AssetBook, periodCode: string) => prepareErpDepreciation(await a.as('clerk'), b.bookId, { commandId: a.cmd(), periodCode });
const approveRun = async (b: AssetBook, run: { id: string; version: number }) => approveErpDepreciation(await a.as('controller'), b.bookId, run.id, { expectedVersion: run.version });
const discardRun = async (b: AssetBook, run: { id: string; version: number }) => discardErpDepreciation(await a.as('clerk'), b.bookId, run.id, { expectedVersion: run.version, closedCode: 'ENTERED_IN_ERROR' });
const source = async (b: AssetBook, periodCode: string) => runInTenantContext(await a.as('reader'), (db) => readFixedAssetsCloseSourceInTx(db, w.T1, b.bookId, periodCode));

/** An asset bought straight onto its cost account: no journal of its own, and no VAT. */
async function bought(b: AssetBook, day: string, costMinor: number, over: Parameters<typeof a.draftOf>[4] = {}) {
    const j = await a.journal(b, day, '204', '499', costMinor);
    return a.approved(b, a.draftOf(b, '', day, costMinor, { source: { kind: 'JOURNAL', journalId: j.id, accountCode: '204' }, ...over }));
}

/** Run something whose journal is posted and whose record is never stamped. */
async function interrupted(act: () => Promise<unknown>) {
    mockDieAfterPosting = true;
    await expect(act()).rejects.toThrow('the process stopped here');
    mockDieAfterPosting = false;
}

const journalOf = async (sourceId: string) => (await prisma.erpSourceEvent.findFirstOrThrow({ where: { sourceId, sourceSystem: 'ERP_ASSETS' }, select: { journalId: true } })).journalId;
const reversal = async (journalId: string, entryDate: string) => reverseErpJournal(await a.as('clerk'), journalId, { commandId: a.cmd(), entryDate });
const post = async (j: { id: string; version: number }) => postErpJournal(await a.as('controller'), j.id, { expectedVersion: j.version });

async function restrict(b: AssetBook, code: string, restricted: boolean) {
    const row = await prisma.erpAccount.findFirstOrThrow({ where: { bookId: b.bookId, code }, select: { id: true, version: true } });
    await updateErpAccount(await a.as('controller'), row.id, { expectedVersion: row.version, restricted });
}

describe('a posting that stopped half way', () => {
    it('a capitalisation is finished by approving it again, once', async () => {
        const b = await freshBook(2);
        const bill = await a.bill(b, '2026-01-10', 120_000);
        const waiting = await a.submitted(b, a.draftOf(b, bill.id, '2026-01-10', 120_000));
        const approve = async (as: 'controller' | 'owner') => approveErpAsset(await a.as(as), b.bookId, waiting.id, { expectedVersion: waiting.version });
        await interrupted(() => approve('controller'));
        expect(await reasonOf(withdrawErpAsset(await a.as('clerk'), b.bookId, waiting.id, { expectedVersion: waiting.version, closedCode: 'DUPLICATE' }))).toBe('ERP_ASSET_ALREADY_POSTED');
        expect(await approve('owner')).toMatchObject({ assetStatus: 'ACTIVE', capitalizationJournalId: await journalOf(waiting.id) });
        expect(await a.balance(b, '204')).toBe(120_000);
    });

    it('an impairment and a disposal are finished by approving them again, once', async () => {
        const b = await freshBook(2);
        const asset = await bought(b, '2026-01-10', 120_000);
        await a.charge(b, '2026-01');
        await a.charge(b, '2026-02');
        const loss = await a.propose(b, asset.id, '2026-02-10', { kind: 'IMPAIRMENT', components: [{ componentNo: 1, amountMinor: 11_000 }] });
        const approve = async (e: { id: string; version: number }) => approveErpAssetEvent(await a.as('controller'), b.bookId, asset.id, e.id, { expectedVersion: e.version });
        await interrupted(() => approve(loss));
        expect((await approve(loss)).eventStatus).toBe('APPROVED');
        expect(await a.balance(b, '2414')).toBe(-21_000);
        const out = await a.propose(b, asset.id, '2026-02-28', { kind: 'DISPOSAL', proceedsMinor: 0 });
        await interrupted(() => approve(out));
        expect((await getErpAsset(await a.as('reader'), b.bookId, asset.id)).assetStatus).toBe('ACTIVE');
        await approve(out);
        expect((await getErpAsset(await a.as('reader'), b.bookId, asset.id)).assetStatus).toBe('DISPOSED');
        expect([await a.balance(b, '204'), await a.balance(b, '2414'), await a.balance(b, '609')]).toEqual([0, 0, 99_000]);
    });

    it('a batch whose journal was reversed meanwhile is set aside, never finished', async () => {
        const b = await freshBook(2);
        await bought(b, '2026-01-10', 120_000);
        await a.charge(b, '2026-01');
        const run = await prepare(b, '2026-02');
        await interrupted(() => approveRun(b, run));
        const undo = await reversal(await journalOf(run.id), '2026-02-28');
        // While the reversal waits, nobody knows yet whether the charge stands.
        expect(await reasonOf(approveRun(b, run))).toBe('ERP_ASSET_JOURNAL_WAITING');
        expect(await reasonOf(discardRun(b, run))).toBe('ERP_ASSET_JOURNAL_WAITING');
        await post(undo);
        expect(await reasonOf(approveRun(b, run))).toBe('ERP_ASSET_JOURNAL_UNDONE');
        expect((await discardRun(b, run)).runStatus).toBe('DISCARDED');
        await a.charge(b, '2026-02');
        expect(await a.balance(b, '2414')).toBe(-10_000);
        expect(await source(b, '2026-02')).toMatchObject({ agrees: true });
    });

    it('a capitalisation and an impairment whose journals were reversed are refused, not finished', async () => {
        const b = await freshBook(2);
        const bill = await a.bill(b, '2026-01-10', 120_000);
        const waiting = await a.submitted(b, a.draftOf(b, bill.id, '2026-01-10', 120_000));
        const approve = async () => approveErpAsset(await a.as('controller'), b.bookId, waiting.id, { expectedVersion: waiting.version });
        await interrupted(approve);
        await post(await reversal(await journalOf(waiting.id), '2026-01-31'));
        expect(await reasonOf(approve())).toBe('ERP_ASSET_JOURNAL_UNDONE');
        await rejectErpAsset(await a.as('controller'), b.bookId, waiting.id, { expectedVersion: waiting.version, closedCode: 'WRONG_SOURCE' });
        // The purchase is free again, and capitalised once.
        const again = await a.approved(b, a.draftOf(b, bill.id, '2026-01-10', 120_000));
        expect(await a.balance(b, '204')).toBe(120_000);
        await a.charge(b, '2026-01');
        await a.charge(b, '2026-02');
        const loss = await a.propose(b, again.id, '2026-02-10', { kind: 'IMPAIRMENT', components: [{ componentNo: 1, amountMinor: 11_000 }] });
        const approveLoss = async () => approveErpAssetEvent(await a.as('controller'), b.bookId, again.id, loss.id, { expectedVersion: loss.version });
        await interrupted(approveLoss);
        await post(await reversal(await journalOf(loss.id), '2026-02-28'));
        expect(await reasonOf(approveLoss())).toBe('ERP_ASSET_JOURNAL_UNDONE');
        await closeErpAssetEvent(await a.as('clerk'), b.bookId, again.id, loss.id, { expectedVersion: loss.version, closedCode: 'WRONG_AMOUNT', as: 'WITHDRAWN' });
        expect(await source(b, '2026-02')).toMatchObject({ agrees: true });
    });
});

describe('an account restricted after the asset was approved', () => {
    it('stops the batch before the ledger, with nothing left behind to post later', async () => {
        const b = await freshBook(2);
        await bought(b, '2026-01-10', 120_000);
        await a.charge(b, '2026-01');
        const run = await prepare(b, '2026-02');
        await restrict(b, '603', true);
        expect(await reasonOf(approveRun(b, run))).toBe('ERP_ASSET_ACCOUNT_REFUSED');
        expect(await prisma.erpSourceEvent.count({ where: { sourceId: run.id } })).toBe(0);
        await restrict(b, '603', false);
        expect((await approveRun(b, run)).runStatus).toBe('POSTED');
        expect(await a.balance(b, '603')).toBe(10_000);
    });

    it('a draft journal left by a restriction holds everything until it is posted or discarded', async () => {
        const b = await freshBook(2);
        const asset = await bought(b, '2026-01-10', 120_000);
        await a.charge(b, '2026-01');
        const run = await prepare(b, '2026-02');
        await restrict(b, '603', true);
        const line = { amount: '100.00', currency: 'EUR' };
        const draft = await postErpSourceEvent(await a.as('controller'), b.bookId, {
            eventId: `asset-dep:${run.id}`, sourceSystem: 'ERP_ASSETS', documentType: 'DEPRECIATION', sourceId: run.id, revision: 1, effectType: 'DEPRECIATE', entryDate: '2026-02-28', memo: 'Depreciation',
            lines: [{ ...line, accountCode: '603', side: 'DEBIT' }, { ...line, accountCode: '2414', side: 'CREDIT' }],
        });
        expect(draft.status).toBe('DRAFT');
        expect(await reasonOf(approveRun(b, run))).toBe('ERP_ASSET_JOURNAL_WAITING');
        expect(await reasonOf(discardRun(b, run))).toBe('ERP_ASSET_JOURNAL_WAITING');
        expect(await reasonOf(a.propose(b, asset.id, '2026-02-10', { kind: 'DISPOSAL', proceedsMinor: 0 }))).toBe('ERP_DEPRECIATION_UNFINISHED');
        await discardErpJournal(await a.as('clerk'), draft.id, { expectedVersion: draft.version });
        expect(await reasonOf(approveRun(b, run))).toBe('ERP_ASSET_JOURNAL_UNDONE');
        expect((await discardRun(b, run)).runStatus).toBe('DISCARDED');
        await restrict(b, '603', false);
        await a.charge(b, '2026-02');
        expect(await a.balance(b, '603')).toBe(10_000);
    });
});

describe('a change that changes nothing', () => {
    it('a transfer to the shares the asset already has is refused when it is proposed', async () => {
        const b = await freshBook(1);
        const shares = [{ costCenter: 'CC-A', shareBp: 7_500 }, { costCenter: 'CC-B', shareBp: 2_500 }];
        const asset = await bought(b, '2026-01-10', 120_000, { shares });
        expect(await reasonOf(a.propose(b, asset.id, '2026-01-20', { kind: 'TRANSFER', shares }))).toBe('ERP_ASSET_NOTHING_CHANGES');
    });
});

describe('an impairment account that asks for a cost centre', () => {
    it('is refused to the person who proposes, not to the one who approves', async () => {
        const b = await freshBook(2);
        const asset = await bought(b, '2026-01-10', 120_000);
        await a.charge(b, '2026-01');
        await a.charge(b, '2026-02');
        const row = await prisma.erpAccount.findFirstOrThrow({ where: { bookId: b.bookId, code: '608' }, select: { id: true, version: true } });
        await updateErpAccount(await a.as('clerk'), row.id, { expectedVersion: row.version, requiredDimensions: ['COST_CENTER'] });
        expect(await reasonOf(a.propose(b, asset.id, '2026-02-10', { kind: 'IMPAIRMENT', components: [{ componentNo: 1, amountMinor: 11_000 }] }))).toBe('ERP_ASSET_DIMENSION_REQUIRED');
    });
});

describe('a closed month keeps its figures', () => {
    it('takes no backdated change', async () => {
        const b = await freshBook(4);
        const asset = await bought(b, '2026-01-10', 120_000);
        for (const m of ['2026-01', '2026-02']) await a.charge(b, m);
        for (const m of ['2026-01', '2026-02']) await a.closeMonth(b, m);
        const before = await source(b, '2026-02');
        const backdated: AssetChangeInput[] = [{ kind: 'IMPAIRMENT', components: [{ componentNo: 1, amountMinor: 100 }] }, { kind: 'DISPOSAL', proceedsMinor: 0 }];
        for (const change of backdated) expect(await reasonOf(a.propose(b, asset.id, '2026-02-20', change))).toBe('ERP_PERIOD_CLOSED');
        expect(await reasonOf(a.propose(b, asset.id, '2026-02-20', { kind: 'TRANSFER', shares: [{ costCenter: 'CC-A', shareBp: 10_000 }] }))).toBe('ERP_ASSET_PERIOD_ALREADY_CHARGED');
        expect(await reasonOf(prepare(b, '2026-02'))).toBe('ERP_PERIOD_CLOSED');
        // An estimate dated in the closed month begins in the open one after it.
        await a.changed(b, asset.id, '2026-02-20', { kind: 'ESTIMATE', components: [{ componentNo: 1, remainingLifeMonths: 22, residualMinor: 0 }] });
        await a.charge(b, '2026-03');
        expect(await a.balance(b, '603')).toBe(15_000);
        expect(await source(b, '2026-02')).toEqual(before);
    });

    it('takes no estimate that would begin in it', async () => {
        const b = await freshBook(4);
        // Down to its residual value in January, and to nothing for tax: February charges nothing.
        const asset = await a.approved(b, a.draftOf(b, '', '2025-06-10', 120_000, {
            source: { kind: 'OPENING', openingPeriod: '2026-01' }, components: [{ label: 'Laptop', costMinor: 120_000, lifeMonths: 1, residualMinor: 60_000, priorTaxMinor: 120_000 }],
        }));
        await a.charge(b, '2026-01');
        for (const m of ['2026-01', '2026-02', '2026-03']) await a.closeMonth(b, m);
        const before = await source(b, '2026-03');
        expect(before.blockers).toEqual([]);
        expect(await reasonOf(a.propose(b, asset.id, '2026-01-20', { kind: 'ESTIMATE', components: [{ componentNo: 1, remainingLifeMonths: 10, residualMinor: 0 }] }))).toBe('ERP_PERIOD_CLOSED');
        await a.changed(b, asset.id, '2026-03-31', { kind: 'ESTIMATE', components: [{ componentNo: 1, remainingLifeMonths: 10, residualMinor: 0 }] });
        expect(await source(b, '2026-03')).toEqual(before);
    });

    it('takes no old asset into the register', async () => {
        const b = await freshBook(3);
        await a.closeMonth(b, '2026-01');
        const opening = (openingPeriod: string) => a.draftOf(b, '', '2025-06-10', 500_000, {
            source: { kind: 'OPENING', openingPeriod }, components: [{ label: 'Machine', costMinor: 500_000, lifeMonths: 10, priorBookMinor: 100_000, priorTaxMinor: 100_000 }],
        });
        expect(await reasonOf(a.approved(b, opening('2026-01')))).toBe('ERP_PERIOD_CLOSED');
        expect((await a.approved(b, opening('2026-02'))).assetStatus).toBe('ACTIVE');
        expect(await source(b, '2026-01')).toMatchObject({ figures: [] });
    });
});

describe('an asset bought in the month and put in service later', () => {
    it('holds the month of the purchase until somebody decides it', async () => {
        const b = await freshBook(3);
        const bill = await a.bill(b, '2026-01-10', 120_000);
        const waiting = await a.submitted(b, a.draftOf(b, bill.id, '2026-01-10', 120_000, { inServiceOn: '2026-03-02' }));
        expect((await source(b, '2026-01')).blockers).toEqual([{ code: 'ASSETS_AWAITING_APPROVAL', ref: `A-${waiting.assetNumber}`, count: 1 }]);
        await approveErpAsset(await a.as('controller'), b.bookId, waiting.id, { expectedVersion: waiting.version });
        expect(await source(b, '2026-01')).toMatchObject({ agrees: true, blockers: [] });
        // Nothing is charged before the month of service, and accounting only after it.
        expect(await reasonOf(prepare(b, '2026-02'))).toBe('ERP_DEPRECIATION_NOTHING_DUE');
        expect((await prepare(b, '2026-03')).bookTotalMinor).toBe('0');
    });
});

describe('the end of the year', () => {
    it('€1,200 is €100 and €12,000 is €200 a month, tax runs on its own schedule, and a sale on 31 December leaves nothing', async () => {
        const b = await freshBook(12);
        const small = await bought(b, '2026-01-31', 120_000);
        const large = await bought(b, '2026-01-31', 1_200_000, { components: [{ label: 'Server', costMinor: 1_200_000, lifeMonths: 60, taxRateBp: 4_000 }] });
        for (const m of MONTHS) {
            const run = await a.charge(b, m);
            expect(run.bookTotalMinor).toBe(m === '2026-01' ? '0' : '30000');
            expect(await reasonOf(prepare(b, m))).toBe('ERP_DEPRECIATION_NOTHING_DUE');
        }
        const read = await getErpAsset(await a.as('reader'), b.bookId, large.id);
        expect(JSON.stringify(read)).toContain('220000');
        expect(JSON.stringify(read)).toContain('480000');
        await a.journal(b, '2026-12-31', '499', '709', 1_000);
        const sold = await a.changed(b, large.id, '2026-12-31', { kind: 'DISPOSAL', proceedsMinor: 990_000, proceedsAccount: '499' });
        expect(sold.content.disposal).toMatchObject({ writtenOffMinor: 220_000, carryingMinor: 980_000, gainMinor: 10_000, lossMinor: 0, taxCarryingMinor: 720_000 });
        await a.changed(b, small.id, '2026-12-31', { kind: 'DISPOSAL', proceedsMinor: 0 });
        expect([await a.balance(b, '204'), await a.balance(b, '2414')]).toEqual([0, 0]);
        expect(await source(b, '2026-12')).toMatchObject({ agrees: true, blockers: [] });
        const year = await getErpAssetRollForward(await a.as('reader'), b.bookId, { fromPeriod: '2026-01', toPeriod: '2026-12' });
        expect(year.agrees).toBe(true);
        expect(year.rows).toEqual([expect.objectContaining({ additionsMinor: '1320000', disposalsMinor: '1320000', chargedMinor: '330000', releasedMinor: '330000', closingCostMinor: '0', closingAccumulatedMinor: '0' })]);
    });
});

describe('the period close over a register with real assets', () => {
    it('is held by a batch nobody approved, and locks once it is posted', async () => {
        const b = await freshBook(2);
        await bought(b, '2026-01-10', 120_000);
        // Without VAT, so the month is about its assets alone.
        await prisma.$transaction(async (tx) => {
            await tx.$executeRawUnsafe('SET LOCAL session_replication_role = replica');
            await tx.erpAccountingPolicy.updateMany({ where: { bookId: b.bookId }, data: { vatStatus: 'NOT_REGISTERED' } });
        });
        const company = await c.companyOf(b.bookId);
        const run = await prepare(b, '2026-01');
        const close = await startErpCloseRun(company.owner, { bookId: b.bookId, periodCode: '2026-01', commandId: closeCommand() });
        await company.signAll(close.id);
        const frozen = await freezeErpCloseRun(company.owner, b.bookId, close.id, { expectedVersion: 1 });
        const refused = await lockErpCloseRun(company.controller, b.bookId, close.id, { expectedVersion: frozen.version }).then(() => null, (e: { details?: unknown }) => e.details);
        expect(JSON.stringify(refused)).toContain('DEPRECIATION_AWAITING_APPROVAL');
        await approveRun(b, run);
        await company.signAll(close.id);
        const again = await freezeErpCloseRun(company.owner, b.bookId, close.id, { expectedVersion: frozen.version });
        await lockErpCloseRun(company.controller, b.bookId, close.id, { expectedVersion: again.version });
        expect((await company.period('2026-01')).status).toBe('CLOSED');
        expect(await reasonOf(prepare(b, '2026-01'))).toBe('ERP_PERIOD_CLOSED');

        // An invoice found later: the month is reopened by two people, takes the asset, and closes again.
        const period = await company.period('2026-01');
        const asked = await requestErpPeriodReopening(company.controller, { bookId: b.bookId, periodCode: '2026-01', periodVersion: period.version, requestCode: 'LATE_DOCUMENT', evidenceReference: 'MEMO-1', commandId: closeCommand() });
        await decideErpPeriodReopening(company.owner, b.bookId, asked.id, { decision: 'APPROVE', expectedVersion: 1 });
        await bought(b, '2026-01-20', 240_000);
        const late = await a.charge(b, '2026-01');
        expect(late).toMatchObject({ runNo: 2, taxTotalMinor: '10000' });
        await company.closeMonth('2026-01');
        expect((await company.period('2026-01')).status).toBe('CLOSED');
        expect(await source(b, '2026-01')).toMatchObject({ agrees: true, blockers: [] });
    });
});
