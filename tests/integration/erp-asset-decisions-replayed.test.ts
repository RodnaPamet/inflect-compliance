/**
 * Decisions about fixed assets sent twice, by the wrong person or on what has
 * moved on (Inflect Business P18.1): the same decision answers again and
 * writes nothing new, another one is refused, and nobody turns down their own.
 */
import { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld, reasonOf } from '../helpers/erp-ledger-fixture';
import { assetWorld, type AssetBook } from '../helpers/erp-assets-fixture';
import { draftErpAsset, rejectErpAsset, submitErpAsset, withdrawErpAsset } from '@/app-layer/usecases/erp/assets/assets';
import { approveErpDepreciation, discardErpDepreciation, prepareErpDepreciation } from '@/app-layer/usecases/erp/assets/depreciation';
import { approveErpAssetEvent, closeErpAssetEvent, proposeErpAssetEvent, type AssetChangeInput } from '@/app-layer/usecases/erp/assets/events';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);
const w = ledgerWorld(prisma, 'erpadec', { explicitT1: true });
const a = assetWorld(prisma, w);
let book: AssetBook;
/** €1,200 over 12 months, in the register since January and charged through February. */
let laptop = '';

const NOT_AN_ID = 'x'.repeat(65);

const old = (label = 'Laptop') => a.draftOf(book, '', '2025-06-10', 120_000, {
    label, source: { kind: 'OPENING', openingPeriod: '2026-01' }, components: [{ label, costMinor: 120_000, lifeMonths: 12 }],
});

beforeAll(async () => {
    await w.setUp();
    book = await a.openAssetBook('DEC', '200000661', ['2026-01', '2026-02', '2026-03', '2026-04']);
    laptop = (await a.approved(book, old())).id;
    await a.charge(book, '2026-01');
    await a.charge(book, '2026-02');
});

afterAll(async () => {
    await w.tearDown(a.tables());
    await prisma.$disconnect();
});

/** What the register itself recorded; the row the database layer adds for every insert is not a decision. */
const audited = (entityId: string) => prisma.auditLog.findMany({ where: { tenantId: w.T1, entityId, action: { not: 'CREATE' } }, orderBy: { createdAt: 'asc' }, select: { action: true } }).then((rows) => rows.map((r) => r.action));
const journals = () => prisma.erpJournal.count({ where: { bookId: book.bookId } });
const standing = (id: string) => prisma.fixedAsset.findUniqueOrThrow({ where: { id }, select: { assetStatus: true, version: true, closedCode: true } });

describe('sending, taking back and refusing an asset', () => {
    it('sent twice it waits once; on an older version it is refused', async () => {
        const clerk = await a.as('clerk');
        const draft = await draftErpAsset(clerk, book.bookId, old());
        expect(await reasonOf(submitErpAsset(clerk, book.bookId, draft.id, { expectedVersion: 9 }))).toBe('ERP_STALE_VERSION');
        expect(await submitErpAsset(clerk, book.bookId, draft.id, { expectedVersion: 1 })).toMatchObject({ assetStatus: 'PENDING_APPROVAL', version: 2, replayed: false });
        expect(await submitErpAsset(clerk, book.bookId, draft.id, { expectedVersion: 1 })).toMatchObject({ version: 2, replayed: true });
        expect(await audited(draft.id)).toEqual(['ERP_ASSET_DRAFTED', 'ERP_ASSET_SUBMITTED']);

        expect(await reasonOf(withdrawErpAsset(clerk, book.bookId, draft.id, { expectedVersion: 1, closedCode: 'DUPLICATE' }))).toBe('ERP_STALE_VERSION');
        expect(await reasonOf(withdrawErpAsset(clerk, book.bookId, draft.id, { expectedVersion: 2, closedCode: 'BORED' }))).toBe('ERP_FIELD_INVALID');
        expect(await standing(draft.id)).toEqual({ assetStatus: 'PENDING_APPROVAL', version: 2, closedCode: null });
    });

    it('taken back it stays back: the same act answers again, another person, reason or step does not', async () => {
        const [clerk, controller] = [await a.as('clerk'), await a.as('controller')];
        const draft = await draftErpAsset(clerk, book.bookId, old());
        const act = { expectedVersion: 1, closedCode: 'DUPLICATE' };
        expect(await reasonOf(rejectErpAsset(controller, book.bookId, draft.id, act))).toBe('ERP_ASSET_STATE');
        expect(await withdrawErpAsset(clerk, book.bookId, draft.id, act)).toMatchObject({ assetStatus: 'WITHDRAWN', closedCode: 'DUPLICATE', replayed: false });
        expect(await withdrawErpAsset(clerk, book.bookId, draft.id, act)).toMatchObject({ version: 2, replayed: true });
        expect(await reasonOf(withdrawErpAsset(clerk, book.bookId, draft.id, { ...act, closedCode: 'WRONG_LIFE' }))).toBe('ERP_ASSET_STATE');
        expect(await reasonOf(withdrawErpAsset(controller, book.bookId, draft.id, act))).toBe('ERP_ASSET_STATE');
        expect(await reasonOf(submitErpAsset(clerk, book.bookId, draft.id, { expectedVersion: 2 }))).toBe('ERP_ASSET_STATE');
        expect(await standing(draft.id)).toEqual({ assetStatus: 'WITHDRAWN', version: 2, closedCode: 'DUPLICATE' });
        expect(await audited(draft.id)).toEqual(['ERP_ASSET_DRAFTED', 'ERP_ASSET_WITHDRAWN']);
    });

    it('nobody refuses the asset they prepared; another person does, once', async () => {
        const controller = await a.as('controller');
        const draft = await draftErpAsset(controller, book.bookId, old());
        await submitErpAsset(controller, book.bookId, draft.id, { expectedVersion: 1 });
        const act = { expectedVersion: 2, closedCode: 'WRONG_CLASS' };
        expect(await reasonOf(rejectErpAsset(controller, book.bookId, draft.id, act))).toBe('ERP_ASSET_SELF_APPROVAL');
        expect((await standing(draft.id)).assetStatus).toBe('PENDING_APPROVAL');
        const owner = await a.as('owner');
        expect(await rejectErpAsset(owner, book.bookId, draft.id, act)).toMatchObject({ assetStatus: 'REJECTED', closedByUserId: w.user.owner, replayed: false });
        expect(await rejectErpAsset(owner, book.bookId, draft.id, act)).toMatchObject({ version: 3, replayed: true });
        expect(await audited(draft.id)).toEqual(['ERP_ASSET_DRAFTED', 'ERP_ASSET_SUBMITTED', 'AUTHZ_DENIED', 'ERP_ASSET_REJECTED']);
    });
});

describe('a change that cannot be made', () => {
    it.each<[string, AssetChangeInput, string]>([
        ['a component named twice', { kind: 'IMPAIRMENT', components: [{ componentNo: 1, amountMinor: 1 }, { componentNo: 1, amountMinor: 2 }] }, 'ERP_FIELD_INVALID'],
        ['no component', { kind: 'ESTIMATE', components: [] }, 'ERP_FIELD_INVALID'],
        ['a residual value above what is left', { kind: 'ESTIMATE', components: [{ componentNo: 1, remainingLifeMonths: 5, residualMinor: 100_001 }] }, 'ERP_ASSET_RESIDUAL_ABOVE_CARRYING'],
        ['proceeds with no account', { kind: 'DISPOSAL', proceedsMinor: 100 }, 'ERP_ASSET_PROCEEDS'],
        ['proceeds on the asset\'s cost account', { kind: 'DISPOSAL', proceedsMinor: 100, proceedsAccount: '204' }, 'ERP_ASSET_PROCEEDS'],
        ['proceeds on its depreciation account', { kind: 'DISPOSAL', proceedsMinor: 100, proceedsAccount: '2414' }, 'ERP_ASSET_PROCEEDS'],
    ])('refuses %s and keeps nothing of it', async (_name, change, reason) => {
        expect(await reasonOf(a.propose(book, laptop, '2026-02-15', change))).toBe(reason);
        expect(await prisma.fixedAssetEvent.count({ where: { assetId: laptop } })).toBe(0);
    });
});

describe('deciding a change', () => {
    const reject = { expectedVersion: 1, closedCode: 'WRONG_AMOUNT', as: 'REJECTED' } as const;
    const impairment: AssetChangeInput = { kind: 'IMPAIRMENT', components: [{ componentNo: 1, amountMinor: 30_000 }] };

    it('nobody turns down their own; another person does, and that decision stands', async () => {
        const [controller, owner] = [await a.as('controller'), await a.as('owner')];
        const e = await proposeErpAssetEvent(controller, book.bookId, laptop, { commandId: a.cmd(), effectiveOn: '2026-02-15', reference: 'PROT-7', change: impairment });
        expect(await reasonOf(closeErpAssetEvent(controller, book.bookId, laptop, e.id, reject))).toBe('ERP_ASSET_SELF_APPROVAL');
        expect(await reasonOf(closeErpAssetEvent(owner, book.bookId, laptop, NOT_AN_ID, reject))).toBe('status-404');
        expect(await reasonOf(closeErpAssetEvent(owner, book.bookId, NOT_AN_ID, e.id, reject))).toBe('status-404');
        expect(await closeErpAssetEvent(owner, book.bookId, laptop, e.id, reject)).toMatchObject({ eventStatus: 'REJECTED', closedCode: 'WRONG_AMOUNT', journalId: null, replayed: false });
        expect(await closeErpAssetEvent(owner, book.bookId, laptop, e.id, reject)).toMatchObject({ version: 2, replayed: true });
        expect(await reasonOf(closeErpAssetEvent(owner, book.bookId, laptop, e.id, { ...reject, closedCode: 'DUPLICATE' }))).toBe('ERP_ASSET_CHANGE_STATE');
        expect(await reasonOf(closeErpAssetEvent(controller, book.bookId, laptop, e.id, { ...reject, as: 'WITHDRAWN' }))).toBe('ERP_ASSET_CHANGE_STATE');
        expect(await reasonOf(approveErpAssetEvent(owner, book.bookId, laptop, e.id, { expectedVersion: 2 }))).toBe('ERP_ASSET_CHANGE_STATE');
        expect(await audited(e.id)).toEqual(['ERP_ASSET_CHANGE_PROPOSED', 'AUTHZ_DENIED', 'ERP_ASSET_CHANGE_REJECTED']);
    });

    it('approved twice by one person it is posted once, and to a second approver it is decided already', async () => {
        const [controller, owner] = [await a.as('controller'), await a.as('owner')];
        const e = await a.propose(book, laptop, '2026-02-15', impairment);
        const before = await journals();
        const done = await approveErpAssetEvent(controller, book.bookId, laptop, e.id, { expectedVersion: 1 });
        expect(done).toMatchObject({ eventStatus: 'APPROVED', approvedAlone: false, replayed: false });
        expect(await approveErpAssetEvent(controller, book.bookId, laptop, e.id, { expectedVersion: 1 })).toEqual({ ...done, replayed: true });
        expect(await reasonOf(approveErpAssetEvent(owner, book.bookId, laptop, e.id, { expectedVersion: 1 }))).toBe('ERP_ASSET_CHANGE_STATE');
        expect(await journals()).toBe(before + 1);
        expect(await a.balance(book, '608')).toBe(30_000);
        expect(await prisma.fixedAssetSchedule.count({ where: { assetId: laptop, eventId: e.id } })).toBe(1);
    });
});

describe('deciding a month\'s batch', () => {
    it('approved twice by one person it is posted once, and a decided one is not set aside', async () => {
        const [clerk, controller, owner] = [await a.as('clerk'), await a.as('controller'), await a.as('owner')];
        const run = await prepareErpDepreciation(clerk, book.bookId, { commandId: a.cmd(), periodCode: '2026-03' });
        // €1,200 less €200 charged and €300 impaired, over the ten months left.
        expect(run.bookTotalMinor).toBe('7000');
        const before = await journals();
        const done = await approveErpDepreciation(controller, book.bookId, run.id, { expectedVersion: 1 });
        expect(await approveErpDepreciation(controller, book.bookId, run.id, { expectedVersion: 1 })).toEqual({ ...done, replayed: true });
        expect(await reasonOf(approveErpDepreciation(owner, book.bookId, run.id, { expectedVersion: 1 }))).toBe('ERP_DEPRECIATION_STATE');
        expect(await reasonOf(discardErpDepreciation(clerk, book.bookId, run.id, { expectedVersion: 2, closedCode: 'DUPLICATE' }))).toBe('ERP_DEPRECIATION_STATE');
        expect(await journals()).toBe(before + 1);
        expect(await prisma.erpDepreciationLine.count({ where: { runId: run.id } })).toBe(2);
    });

    it('set aside twice it is set aside once, and the month can be prepared again', async () => {
        const clerk = await a.as('clerk');
        const run = await prepareErpDepreciation(clerk, book.bookId, { commandId: a.cmd(), periodCode: '2026-04' });
        const act = { expectedVersion: 1, closedCode: 'WRONG_DATE' };
        const done = await discardErpDepreciation(clerk, book.bookId, run.id, act);
        expect(done).toMatchObject({ runStatus: 'DISCARDED', closedCode: 'WRONG_DATE', journalId: null });
        expect(await discardErpDepreciation(clerk, book.bookId, run.id, act)).toEqual({ ...done, replayed: true });
        expect(await reasonOf(discardErpDepreciation(clerk, book.bookId, run.id, { ...act, closedCode: 'DUPLICATE' }))).toBe('ERP_DEPRECIATION_STATE');
        expect(await prepareErpDepreciation(clerk, book.bookId, { commandId: a.cmd(), periodCode: '2026-04' })).toMatchObject({ runNo: 2, runStatus: 'PREPARED', bookTotalMinor: run.bookTotalMinor });
    });
});
