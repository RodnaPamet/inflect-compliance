/**
 * The tax rules of an asset that changed for 2027 (Inflect Business P35.3),
 * against the real database: the value a tax asset starts at, the double rate
 * of equipment for artificial intelligence and its last month, and the higher
 * rate of an electric car.
 */
import { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld, reasonOf } from '../helpers/erp-ledger-fixture';
import { assetWorld, COMPUTERS, type AssetBook } from '../helpers/erp-assets-fixture';
import { createErpAssetClass } from '@/app-layer/usecases/erp/assets/classes';
import { getErpAsset, listErpAssetCharges } from '@/app-layer/usecases/erp/assets/reads';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(240_000);
const w = ledgerWorld(prisma, 'erparegime', { explicitT1: true });
const a = assetWorld(prisma, w);
let book: AssetBook;
let carClass = '';

beforeAll(async () => {
    await w.setUp();
    book = await a.openAssetBook('REG', '200000642', ['2026-12', '2027-01', '2027-02']);
    carClass = (await createErpAssetClass(await a.as('clerk'), book.bookId, { code: 'CAR', label: 'Cars', usefulLifeMonths: 48, taxCategory: 'V', ...COMPUTERS })).id;
});
afterAll(async () => {
    await w.tearDown(a.tables());
    await prisma.$disconnect();
});

const shown = async (assetId: string) => getErpAsset(await a.as('reader'), book.bookId, assetId);
const taxCharges = async (assetId: string) => (await listErpAssetCharges(await a.as('reader'), book.bookId, assetId)).charges.filter((c) => c.purpose === 'TAX').map((c) => [c.periodCode, c.amountMinor]);

it('tells an asset for the books alone from one for tax, by the day it was acquired', async () => {
    const at = async (day: string, costMinor: number) => {
        const { belowTaxAssetFrom, taxAssetFromMinor } = await shown((await a.owned(book, day, costMinor)).id);
        return [belowTaxAssetFrom, taxAssetFromMinor];
    };
    expect(await at('2026-12-31', 35_790)).toEqual([false, '35790']);
    expect(await at('2026-12-31', 35_789)).toEqual([true, '35790']);
    expect(await at('2027-01-04', 99_999)).toEqual([true, '100000']);
    expect(await at('2027-01-04', 100_000)).toEqual([false, '100000']);
});

it('takes the double rate only for what the law allows, and falls back after 2029', async () => {
    const server = await a.owned(book, '2027-01-04', 1_200_000, { label: 'Server', taxRegime: 'AI_DOUBLE', components: [{ label: 'Server', costMinor: 1_200_000 }] });
    expect(await shown(server.id)).toMatchObject({ taxRegime: 'AI_DOUBLE' });
    expect(await prisma.fixedAssetSchedule.findFirst({ where: { assetId: server.id, schedulePurpose: 'TAX' }, select: { annualRateBp: true, rateThroughPeriod: true, laterRateBp: true } }))
        .toEqual({ annualRateBp: 10_000, rateThroughPeriod: '2029-12', laterRateBp: 5000 });
    const before = await a.bill(book, '2026-12-31', 1_200_000);
    expect(await reasonOf(a.submitted(book, a.draftOf(book, before.id, '2026-12-31', 1_200_000, { taxRegime: 'AI_DOUBLE' })))).not.toBeNull();
    // The stored rule is the database's as well: a rate above a category's own never stands without one.
    await expect(prisma.$executeRawUnsafe(`UPDATE "FixedAssetSchedule" SET "taxRegime" = 'ORDINARY' WHERE "assetId" = $1`, server.id)).rejects.toThrow();
});

it('writes an electric car off at half a year, and never calls a laptop one', async () => {
    const car = await a.owned(book, '2027-01-04', 2_400_000, { label: 'Car', classId: carClass, taxRegime: 'ELECTRIC_CAR', components: [{ label: 'Car', costMinor: 2_400_000, taxRateBp: 5000 }] });
    const laptop = await a.bill(book, '2027-01-04', 200_000);
    expect(await reasonOf(a.submitted(book, a.draftOf(book, laptop.id, '2027-01-04', 200_000, { taxRegime: 'ELECTRIC_CAR' })))).not.toBeNull();
    await a.charge(book, '2026-12');
    await a.charge(book, '2027-01');
    await a.charge(book, '2027-02');
    const charges = await taxCharges(car.id);
    // 24,000.00 at 50% a year is 1,000.00 a month.
    expect(charges.length).toBeGreaterThan(0);
    expect(new Set(charges.map(([, minor]) => String(minor)))).toEqual(new Set(['100000']));
});
