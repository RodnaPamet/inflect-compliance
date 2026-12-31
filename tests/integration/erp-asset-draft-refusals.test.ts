/**
 * What the fixed-asset register refuses before anything is written (Inflect
 * Business P18.1): dates, amounts and rates that cannot be right, purchases an
 * asset cannot come from, and asset classes whose accounts would mix cost with
 * what is written off.
 */
import { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld, reasonOf } from '../helpers/erp-ledger-fixture';
import { assetWorld, COMPUTERS, type AssetBook } from '../helpers/erp-assets-fixture';
import { runInTenantContext } from '@/lib/db-context';
import { draftErpAsset, submitErpAsset, type AssetComponentInput, type AssetDraftInput } from '@/app-layer/usecases/erp/assets/assets';
import { ASSET_CLASSES_MAX, createErpAssetClass, updateErpAssetClass, type AssetClassChange, type AssetClassInput } from '@/app-layer/usecases/erp/assets/classes';
import { getErpAsset } from '@/app-layer/usecases/erp/assets/reads';
import { resolveAssetSource, type AssetSource } from '@/app-layer/usecases/erp/assets/sources';

jest.mock('@/lib/storage/av-scan', () => {
    const actual = jest.requireActual('@/lib/storage/av-scan');
    return { ...actual, scanBuffer: async () => ({ status: 'CLEAN', engine: 'test', durationMs: 1 }) };
});

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);
const w = ledgerWorld(prisma, 'erpadref', { explicitT1: true });
const a = assetWorld(prisma, w);
let book: AssetBook;
/** A posted purchase of €900, already on the cost account. */
let journalId = '';

const NOT_AN_ID = 'x'.repeat(65);

beforeAll(async () => {
    await w.setUp();
    book = await a.openAssetBook('REF', '200000651', ['2025-12', '2026-01', '2026-02']);
    journalId = (await a.journal(book, '2026-01-12', '204', '499', 90_000)).id;
});

afterAll(async () => {
    await w.tearDown(a.tables());
    await prisma.$disconnect();
});

/** The details a refused command carries. */
async function refusal(p: Promise<unknown>): Promise<Record<string, unknown>> {
    try {
        await p;
    } catch (err) {
        return (err as { details?: Record<string, unknown> }).details ?? { status: (err as { status?: number }).status };
    }
    return { reason: 'resolved' };
}
const inT1 = { where: { tenantId: w.T1 } };
const written = async () => ({
    assets: await prisma.fixedAsset.count(inT1), components: await prisma.fixedAssetComponent.count(inT1), classes: await prisma.erpAssetClass.aggregate({ ...inT1, _count: true, _sum: { version: true } }),
    audited: await prisma.auditLog.count({ where: { tenantId: w.T1, action: { startsWith: 'ERP_ASSET' } } }),
});

const bought = (over: Partial<AssetDraftInput> = {}) => a.draftOf(book, '', '2026-01-12', 90_000, { source: { kind: 'JOURNAL', journalId, accountCode: '204' }, ...over });
const opening = (component: Partial<AssetComponentInput> = {}, over: Partial<AssetDraftInput> = {}) => a.draftOf(book, '', '2025-06-10', 90_000, {
    source: { kind: 'OPENING', openingPeriod: '2026-01' }, components: [{ label: 'Laptop', costMinor: 90_000, lifeMonths: 9, ...component }], ...over,
});
const part = (costMinor: number): AssetComponentInput => ({ label: 'Part', costMinor });

describe('a draft that cannot be right', () => {
    const cases: Array<[string, () => AssetDraftInput, Record<string, unknown>]> = [
        ['in service before it was acquired', () => bought({ inServiceOn: '2026-01-11' }), { reason: 'ERP_ASSET_DATES', field: 'inServiceOn' }],
        ['an opening record put in service in its opening month', () => opening({}, { inServiceOn: '2026-01-01' }), { reason: 'ERP_ASSET_DATES', field: 'inServiceOn' }],
        ['a purchase before the euro', () => bought({ acquiredOn: '2025-12-31' }), { reason: 'ERP_ASSET_BEFORE_EURO', field: 'acquiredOn' }],
        ['an opening month before the euro', () => opening({}, { source: { kind: 'OPENING', openingPeriod: '2025-12' } }), { reason: 'ERP_ASSET_BEFORE_EURO', field: 'openingPeriod' }],
        ['no component', () => bought({ components: [] }), { reason: 'ERP_FIELD_INVALID', field: 'components' }],
        ['21 components', () => bought({ components: Array.from({ length: 21 }, () => part(1)) }), { reason: 'ERP_FIELD_INVALID', field: 'components' }],
        ['components above one journal line together', () => bought({ components: [part(2_000_000_000), part(1)] }), { reason: 'ERP_FIELD_INVALID', field: 'components' }],
        ['a purchase with earlier accounting depreciation', () => bought({ components: [{ ...part(90_000), priorBookMinor: 1 }] }), { reason: 'ERP_ASSET_PRIOR_DEPRECIATION' }],
        ['a purchase with earlier tax depreciation', () => bought({ components: [{ ...part(90_000), priorTaxMinor: 1 }] }), { reason: 'ERP_ASSET_PRIOR_DEPRECIATION' }],
        ['a residual value and earlier depreciation above the cost', () => opening({ residualMinor: 45_000, priorBookMinor: 45_001 }), { reason: 'ERP_ASSET_ABOVE_COST' }],
        ['earlier tax depreciation above the cost', () => opening({ priorTaxMinor: 90_001 }), { reason: 'ERP_ASSET_ABOVE_COST' }],
        ['an opening record with no life left stated', () => opening({ lifeMonths: undefined }), { reason: 'ERP_FIELD_INVALID', field: 'lifeMonths' }],
        ['an IT asset named by something else than an id', () => bought({ itAssetId: NOT_AN_ID }), { reason: 'ERP_FIELD_INVALID', field: 'itAssetId' }],
        ['a tax rate above the category\'s', () => opening({ taxRateBp: 5_001 }), { reason: 'ERP_ASSET_TAX_RATE', refusal: 'RATE_ABOVE_CAP', capBp: 5_000, taxCategory: 'IV', componentNo: 1 }],
        ['a class by a malformed id', () => bought({ classId: NOT_AN_ID }), { status: 404 }],
    ];

    it.each(cases)('refuses %s and writes nothing', async (_name, draft, expected) => {
        const before = await written();
        expect(await refusal(draftErpAsset(await a.as('clerk'), book.bookId, draft()))).toMatchObject(expected);
        expect(await written()).toEqual(before);
    });

    it('a class whose tax category has no single rate asks for one, and takes the one stated', async () => {
        const clerk = await a.as('clerk');
        const licence = await createErpAssetClass(clerk, book.bookId, { code: 'LIC', label: 'Licences', usefulLifeMonths: 36, taxCategory: 'VI', ...COMPUTERS });
        const draft = opening({}, { classId: licence.id });
        expect(await refusal(draftErpAsset(clerk, book.bookId, draft))).toMatchObject({ reason: 'ERP_ASSET_TAX_RATE', refusal: 'RATE_REQUIRED', capBp: 3_333 });
        const made = await draftErpAsset(clerk, book.bookId, opening({ taxRateBp: 2_000 }, { classId: licence.id, itAssetId: 'it-9' }));
        expect(made).toMatchObject({ itAssetId: 'it-9', assetStatus: 'DRAFT' });
        const { components } = await getErpAsset(await a.as('reader'), book.bookId, made.id);
        expect(components[0].schedules.find((s) => s.purpose === 'TAX')?.revisions[0]).toMatchObject({ annualRateBp: 2_000, firstPeriod: '2026-01' });
        expect(await reasonOf(getErpAsset(await a.as('reader'), book.bookId, NOT_AN_ID))).toBe('status-404');
    });
});

describe('a purchase an asset cannot come from', () => {
    const from = async (id: string, accountCode: string) => {
        const before = await written();
        const outcome = await refusal(draftErpAsset(await a.as('clerk'), book.bookId, bought({ source: { kind: 'JOURNAL', journalId: id, accountCode }, components: [part(100)] })));
        expect(await written()).toEqual(before);
        return outcome;
    };

    it('refuses a journal it does not know, and an account the journal has no debit on', async () => {
        expect(await from('no-such-journal', '204')).toEqual({ status: 404 });
        // On the journal, but on the credit side; then not on the journal at all.
        expect(await from(journalId, '499')).toMatchObject({ reason: 'ERP_ASSET_SOURCE_NO_AMOUNT' });
        expect(await from(journalId, '602')).toMatchObject({ reason: 'ERP_ASSET_SOURCE_NO_AMOUNT' });
    });

    it('refuses a journal kept in leva', async () => {
        const leva = await a.journal(book, '2025-12-10', '204', '499', 50_000);
        expect(await from(leva.id, '204')).toMatchObject({ reason: 'ERP_ASSET_SOURCE_CURRENCY' });
    });

    it('sends a bill\'s journal to the bill, and takes none of the register\'s own', async () => {
        const bill = await a.bill(book, '2026-01-13', 40_000);
        const { journalId: ofBill } = await prisma.erpSupplierBill.findUniqueOrThrow({ where: { id: bill.id } });
        expect(await from(ofBill as string, '602')).toMatchObject({ reason: 'ERP_ASSET_SOURCE_IS_A_BILL' });
        const asset = await a.approved(book, a.draftOf(book, bill.id, '2026-01-13', 40_000));
        expect(await from(asset.capitalizationJournalId as string, '204')).toMatchObject({ reason: 'ERP_ASSET_SOURCE_IS_OWN' });
    });

    it('refuses a purchase booked on the accumulated depreciation account', async () => {
        const wrong = await a.journal(book, '2026-01-14', '2414', '499', 30_000);
        expect(await from(wrong.id, '2414')).toMatchObject({ reason: 'ERP_ASSET_ACCOUNTS_MIXED', field: 'sourceAccount' });
        // Off again, so the account is as it was.
        await a.journal(book, '2026-01-14', '499', '2414', 30_000);
    });

    it('answers a source with no bill, journal or account named as one it cannot find', async () => {
        const clerk = await a.as('clerk');
        const resolve = (source: AssetSource) => refusal(runInTenantContext(clerk, (db) => resolveAssetSource(db, clerk, book.bookId, source)));
        const none = { billId: null, journalId: null, account: null };
        expect(await resolve({ kind: 'SUPPLIER_BILL', ...none })).toEqual({ status: 404 });
        expect(await resolve({ kind: 'JOURNAL', ...none })).toEqual({ status: 404 });
        expect(await resolve({ kind: 'JOURNAL', ...none, journalId })).toMatchObject({ reason: 'ERP_ASSET_SOURCE_NO_AMOUNT' });
    });

    it('lets a draft take the whole purchase, and counts it only once it is sent', async () => {
        const clerk = await a.as('clerk');
        const [first, second] = [await draftErpAsset(clerk, book.bookId, bought()), await draftErpAsset(clerk, book.bookId, bought())];
        await submitErpAsset(clerk, book.bookId, first.id, { expectedVersion: first.version });
        expect(await refusal(submitErpAsset(clerk, book.bookId, second.id, { expectedVersion: second.version }))).toMatchObject({ reason: 'ERP_ASSET_ABOVE_SOURCE', netMinor: '90000', remainingMinor: '0' });
        expect((await prisma.fixedAsset.findUniqueOrThrow({ where: { id: second.id } })).assetStatus).toBe('DRAFT');
    });
});

describe('a class of assets', () => {
    const cls = (over: Partial<AssetClassInput> = {}): AssetClassInput => ({ code: 'DESK', label: 'Desks', usefulLifeMonths: 60, taxCategory: 'VII', ...COMPUTERS, ...over });
    const create = async (input: AssetClassInput, b = book) => createErpAssetClass(await a.as('clerk'), b.bookId, input);
    const update = async (id: string, change: AssetClassChange) => updateErpAssetClass(await a.as('clerk'), book.bookId, id, change);
    /** A body as it would come from a caller that ignores the types. */
    const untyped = (over: Record<string, unknown>) => ({ ...cls(), ...over }) as unknown as AssetClassInput;

    it.each<[string, AssetClassInput, Record<string, unknown>]>([
        ['one account for cost and depreciation', cls({ accumulatedAccount: '204' }), { reason: 'ERP_ASSET_ACCOUNTS_MIXED' }],
        ['the cost account as the expense', cls({ expenseAccount: '204' }), { reason: 'ERP_ASSET_ACCOUNTS_MIXED' }],
        ['the depreciation account as the gain', cls({ gainAccount: '2414' }), { reason: 'ERP_ASSET_ACCOUNTS_MIXED' }],
        ['the accounts of another class the other way round', cls({ costAccount: '2414', accumulatedAccount: '204' }), { reason: 'ERP_ASSET_ACCOUNTS_MIXED', classCode: 'COMP' }],
        ['a tax category there is none of', untyped({ taxCategory: 'VIII' }), { reason: 'ERP_FIELD_INVALID', field: 'taxCategory' }],
        ['a code with a space', cls({ code: 'OLD DESK' }), { reason: 'ERP_FIELD_INVALID', field: 'code' }],
        ['a code that is not text', untyped({ code: 7 }), { reason: 'ERP_FIELD_INVALID', field: 'code' }],
    ])('refuses %s and writes nothing', async (_name, input, expected) => {
        const before = await written();
        expect(await refusal(create(input))).toMatchObject(expected);
        expect(await written()).toEqual(before);
    });

    it('sent again it is the one there is; the same code for something else is refused', async () => {
        const made = await create(cls({ code: ' desk ' }));
        expect(made).toMatchObject({ code: 'DESK', version: 1, replayed: false });
        const before = await written();
        expect(await create(cls())).toMatchObject({ id: made.id, version: 1, replayed: true });
        expect(await refusal(create(cls({ usefulLifeMonths: 61 })))).toEqual({ reason: 'ERP_ASSET_CLASS_TAKEN', classId: made.id });
        expect(await written()).toEqual(before);
    });

    it('never takes the accounts an asset kept from its class the other way round', async () => {
        const old = await create(cls({ code: 'KEPT', costAccount: '602', accumulatedAccount: '709', gainAccount: '703' }));
        const draft = await draftErpAsset(await a.as('clerk'), book.bookId, opening({}, { classId: old.id }));
        await update(old.id, { expectedVersion: 1, costAccount: '204', accumulatedAccount: '2414' });
        const swapped = cls({ code: 'SWAP', costAccount: '709', accumulatedAccount: '602', gainAccount: '703' });
        const before = await written();
        expect(await refusal(create(swapped))).toEqual({ reason: 'ERP_ASSET_ACCOUNTS_MIXED', assetNumber: draft.assetNumber });
        expect(await refusal(update(old.id, { expectedVersion: 2, costAccount: '709', accumulatedAccount: '602' }))).toEqual({ reason: 'ERP_ASSET_ACCOUNTS_MIXED', assetNumber: draft.assetNumber });
        expect(await written()).toEqual(before);
    });

    it('changes its life and category once, whether the answer was seen or not', async () => {
        const { id } = await create(cls({ code: 'SHELF' }));
        const change = { expectedVersion: 1, usefulLifeMonths: 72, taxCategory: 'III' } as const;
        expect(await update(id, change)).toMatchObject({ version: 2, usefulLifeMonths: 72, taxCategory: 'III', label: 'Desks', replayed: false });
        // The same change sent again, and the class saved as it stands.
        for (const expectedVersion of [1, 2]) expect(await update(id, { ...change, expectedVersion })).toMatchObject({ version: 2, replayed: true });
        expect(await refusal(update(id, { ...change, expectedVersion: 9 }))).toMatchObject({ reason: 'ERP_STALE_VERSION', latest: { version: 2 } });
        expect(await prisma.auditLog.count({ where: { tenantId: w.T1, action: 'ERP_ASSET_CLASS_CHANGED', entityId: id } })).toBe(1);
    });

    it('once retired does not change, and a malformed or unknown id is no class', async () => {
        const { id } = await create(cls({ code: 'LAMP' }));
        expect(await update(id, { expectedVersion: 1, retire: true })).toMatchObject({ classStatus: 'RETIRED', version: 2 });
        expect(await refusal(update(id, { expectedVersion: 2, label: 'Lamps' }))).toMatchObject({ reason: 'ERP_ASSET_CLASS_RETIRED' });
        expect((await prisma.erpAssetClass.findUniqueOrThrow({ where: { id } })).label).toBe('Desks');
        for (const unknown of [NOT_AN_ID, 'no-such-class']) expect(await refusal(update(unknown, { expectedVersion: 1, label: 'Lamps' }))).toEqual({ status: 404 });
    });

    it('a book keeps so many and no more', async () => {
        const full = await a.openAssetBook('FUL', '200000652', ['2026-01']);
        const row = { tenantId: w.T1, bookId: full.bookId, label: 'Filler', usefulLifeMonths: 12, taxCategory: 'IV', ...COMPUTERS, createdByUserId: w.user.clerk };
        await prisma.erpAssetClass.createMany({ data: Array.from({ length: ASSET_CLASSES_MAX - 2 }, (_, i) => ({ ...row, code: `F${i}` })) });
        expect(await create(cls({ code: 'LAST' }), full)).toMatchObject({ replayed: false });
        expect(await refusal(create(cls({ code: 'OVER' }), full))).toEqual({ reason: 'ERP_ASSET_CLASS_LIMIT' });
        expect(await prisma.erpAssetClass.count({ where: { bookId: full.bookId } })).toBe(ASSET_CLASSES_MAX);
    });
});
