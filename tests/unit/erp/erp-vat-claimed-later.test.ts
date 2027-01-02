/**
 * What a month's late bills, claimed in a later month, account for on its VAT
 * accounts. The whole path, from a posted bill to the close, is in
 * tests/integration/erp-cross-document-mistakes.test.ts.
 */
import { claimedLaterMinor, type LateBill } from '@/lib/erp/vat/claimed-later';

const bill = (before: number, after: number, claim: LateBill['claim'] | number | [credit: number, tax: number], accounts = before + after === 0 ? 0 : 1): LateBill => ({
    beforeMinor: BigInt(before), afterMinor: BigInt(after), accounts,
    claim: typeof claim === 'number' ? { creditMinor: BigInt(claim), taxMinor: BigInt(claim) } : Array.isArray(claim) ? { creditMinor: BigInt(claim[0]), taxMinor: BigInt(claim[1]) } : claim,
});
const explained = (...bills: LateBill[]) => Number(claimedLaterMinor(bills));

describe('a late bill claimed in a later month', () => {
    it.each([
        ['all its tax claimed', bill(0, 1600, 1600), 1600],
        ['none of it claimed', bill(0, 1600, [0, 1600]), 0],
        ['part of it claimed, the rest posted as recoverable too', bill(0, 1600, [640, 1600]), 640],
        ['part of it claimed, and only that part posted', bill(0, 640, [640, 1600]), 640],
        ['a cent more in the books than on the claim', bill(0, 1601, 1600), 0],
        ['a cent less', bill(0, 1599, 1600), 0],
        ['its tax on two accounts', bill(0, 1600, 1600, 2), 0],
        ['tax with the other sign', bill(0, -1600, -1600), -1600],
        ['the books and the claim on opposite sides', bill(0, -1600, 1600), 0],
        ['no claim at all', bill(0, 1600, 'NONE'), 0],
        ['a claim of another kind', bill(0, 1600, 'OTHER'), 0],
        ['posted before the return, which already saw it', bill(1600, 0, 1600), 0],
        ['the half the return had not seen', bill(800, 800, 1600), 800],
        ['a claim the half already seen covers', bill(800, 800, [800, 1600]), 0],
        ['taken back out of the books with its claim left', bill(1600, -1600, 1600), 0],
        ['posted and taken back, both after the return', bill(0, 0, 1600), 0],
    ] as const)('%s', (_name, one, expected) => {
        expect(explained(one)).toBe(expected);
    });

    // The bill's own posting, what moved to its cost (before and after the return), and who claims the rest.
    const moved = (b: LateBill, before: number, after: number): LateBill => ({ ...b, toCost: { beforeMinor: BigInt(before), afterMinor: BigInt(after) } });
    it.each([
        ['all of it, of a bill the return had seen', moved(bill(1600, 0, [0, 1600]), 0, -1600), -1600],
        ['all of it, of a bill it had not', moved(bill(0, 1600, [0, 1600]), 0, -1600), 0],
        ['the rest of a claimed one the return had seen', moved(bill(1600, 0, [640, 1600]), 0, -960), -960],
        ['the rest of a claimed one it had not', moved(bill(0, 1600, [640, 1600]), 0, -960), 640],
        ['a larger share recorded after the entry', moved(bill(0, 1600, [800, 1600]), 0, -960), 640],
        ['a smaller one', moved(bill(0, 1600, [480, 1600]), 0, -960), 480],
        ['where the claim and the books differ: the entry and as much of the posting', moved(bill(0, 1860, [736, 1840]), 0, -1104), 0],
        ['the same, seen by the return', moved(bill(1860, 0, [736, 1840]), 0, -1104), -1104],
        ['of a bill its own month claims', moved(bill(1600, 0, 'OTHER'), 0, -960), -960],
        ['of a bill no return reports', moved(bill(1600, 0, 'NONE'), 0, -960), -960],
        ['before the return, and taken back after it', moved(bill(1600, 0, 'OTHER'), -960, 960), 960],
        ['moved, taken back and moved again', moved(bill(1600, 0, [640, 1600]), -960, 0), 0],
    ] as const)('moved to the cost: %s', (_name, one, expected) => {
        expect(explained(one)).toBe(expected);
    });

    it('a bill taken back and entered again with its tax in the cost leaves nothing over', () => {
        expect(explained(bill(1600, -1600, 'NONE'), moved(bill(0, 1600, [0, 1600]), 0, -1600))).toBe(-1600);
        // Taken back whole after its tax was: the posting is gone, and what the entry did is undone.
        expect(explained(moved(bill(1600, -1600, 'NONE'), -960, 960))).toBe(960);
    });

    it('entered again is counted once, and a bill taken back on its own accounts for nothing', () => {
        const back = bill(1600, -1600, 'NONE');
        expect(explained(back)).toBe(0);
        expect(explained(back, bill(0, 1600, 1600))).toBe(0);
        expect(explained(back, bill(0, 1600, 1600), bill(0, 500, 500))).toBe(500);
        // More taken back than claimed is the month's own difference, as far as it goes.
        expect(explained(back, bill(0, 500, 500))).toBe(0);
        // Claimed still: the claim stands on nothing, so its amount is not taken out of the other's.
        expect(explained(bill(1600, -1600, 1600), bill(0, 1600, 1600))).toBe(1600);
        // Not out of the books: only half of it was taken back.
        expect(explained(bill(1600, -800, 'NONE'), bill(0, 1600, 1600))).toBe(1600);
    });

    it.each([
        ['one moved by a second person meets it in full', 1600, -1600],
        ['a smaller one only as far as its own tax', 400, -400],
        ['a larger one only as far as what was taken back', 2000, -1600],
        ['a moved bill itself taken back meets nothing', -1600, 0],
        ['none moved', 0, 0],
    ])('a bill taken back: %s', (_name, moved, expected) => {
        expect(Number(claimedLaterMinor([bill(1600, -1600, 'NONE')], BigInt(moved)))).toBe(expected);
        // A moved bill is the caller's to account for. Without one taken back it changes nothing here.
        expect(Number(claimedLaterMinor([bill(0, 500, 500)], BigInt(moved)))).toBe(500);
    });
});
