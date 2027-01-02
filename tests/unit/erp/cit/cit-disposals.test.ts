import { disposalTax } from '@/lib/erp/cit/disposals';

const left = (assetId: string, periodCode: string, carryingMinor: number, taxCarryingMinor: number) => ({ assetId, periodCode, disposal: { carryingMinor, taxCarryingMinor } });
const charge = (assetId: string, periodCode: string, minor: number) => ({ assetId, periodCode, amountMinor: BigInt(minor) });

describe('an asset that leaves during the year', () => {
    it('has no tax depreciation for the month it leaves: that charge is tax value', () => {
        // 1,200.00 at 50% a year is 50.00 a month; it leaves in December with three months charged.
        const out = disposalTax([left('a', '2026-12', 100_000, 105_000)], [charge('a', '2026-10', 5_000), charge('a', '2026-11', 5_000), charge('a', '2026-12', 5_000)]);
        expect(out).toEqual({ carryingMinor: BigInt(100_000), taxValueMinor: BigInt(110_000), moved: [charge('a', '2026-12', 5_000)], movedMinor: BigInt(5_000), goesOn: [] });
    });

    it('goes on in the tax plan when the books had written it off in full', () => {
        const out = disposalTax([left('a', '2026-12', 0, 30_000), left('b', '2026-06', 0, 0)], [charge('a', '2026-12', 1_000), charge('b', '2026-05', 700)]);
        expect(out).toMatchObject({ carryingMinor: BigInt(0), taxValueMinor: BigInt(0), moved: [], goesOn: [{ assetId: 'a', amountMinor: BigInt(30_000) }] });
    });
});
