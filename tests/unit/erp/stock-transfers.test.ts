/** The pure rules of a transfer between warehouses (Inflect Business P25.2b). */
import {
    stockConservationState,
    stockExceptionLabel,
    stockTransferLabel,
    transferLineBreakdown,
    transferLinesOf,
    type StockExceptionResolution,
} from '@/lib/erp/stock-transfers';

const part = (itemId: string, base: number, lotId: string | null = null, serialId: string | null = null) => ({ itemId, lotId, serialId, quantity: { base: BigInt(base) } });

describe('transfer lines', () => {
    it('are one per item, lot or serial, however many bins they were taken from', () => {
        const { lines, lineOf } = transferLinesOf([part('i1', 3, 'l1'), part('i2', 5), part('i1', 2, 'l1'), part('i1', 1, 'l2'), part('i3', 1, null, 's1'), part('i3', 1, null, 's2')]);
        expect(lines.map((l) => `${l.itemId}/${l.lotId}/${l.serialId}:${l.sent}`)).toEqual([
            'i1/l1/null:5', 'i2/null/null:5', 'i1/l2/null:1', 'i3/null/s1:1', 'i3/null/s2:1',
        ]);
        expect(lineOf).toEqual([0, 1, 0, 2, 3, 4]);
    });
});

describe('where the units of a line are', () => {
    const open = (quantity: number) => ({ quantity: BigInt(quantity), state: 'OPEN' as const, outcome: null });
    const resolved = (quantity: number, outcome: StockExceptionResolution) => ({ quantity: BigInt(quantity), state: 'RESOLVED' as const, outcome });

    it('adds up to what was sent, whatever became of them', () => {
        const at = transferLineBreakdown({ sent: BigInt(20), received: BigInt(15) }, [
            open(2), resolved(3, 'RETURNED_TO_SOURCE'), resolved(1, 'WRITTEN_OFF'), resolved(4, 'FOUND'),
        ]);
        expect(at).toEqual({
            arrived: BigInt(11), returned: BigInt(3), writtenOff: BigInt(1), missing: BigInt(2), inTransit: BigInt(5), receivable: BigInt(3),
        });
        expect(at.arrived + at.returned + at.writtenOff + at.inTransit).toBe(BigInt(20));
    });

    it('a missing unit is on its way and may not be received', () => {
        expect(transferLineBreakdown({ sent: BigInt(4), received: BigInt(3) }, [open(1)])).toMatchObject({ inTransit: BigInt(1), receivable: BigInt(0) });
    });
});

describe('conservation', () => {
    const figures = (onHand: number, inTransit: number, journal: number, lines: number) => ({ onHand: BigInt(onHand), inTransit: BigInt(inTransit), journal: BigInt(journal), lines });
    it('is what is in the warehouses and on the way against the journal, and nothing at all is not conserved', () => {
        expect(stockConservationState(figures(9, 1, 10, 4))).toBe('CONSERVED');
        expect(stockConservationState(figures(9, 0, 10, 4))).toBe('DIFFERENT');
        expect(stockConservationState(figures(0, 0, 0, 0))).toBe('EMPTY');
        // Everything sold again is a journal that adds up, not an empty one.
        expect(stockConservationState(figures(0, 0, 0, 2))).toBe('CONSERVED');
        expect(stockConservationState(figures(1, 0, 0, 0))).toBe('DIFFERENT');
    });
});

it('labels', () => {
    expect([stockTransferLabel(7), stockTransferLabel(12345), stockExceptionLabel(31)]).toEqual(['TR-0007', 'TR-12345', 'EX-0031']);
});
