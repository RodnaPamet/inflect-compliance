/**
 * The clerk's list (Inflect Business P25.2c): how a scan becomes an entry,
 * what an entry lacks, what is sent, and how a pick is matched to the stock
 * the order holds.
 */
import type { StockFormItem, StockTracking } from '@/lib/erp/inventory-ui';
import {
    countedOf, entryBase, entryMissing, lineByCode, lineForItem, lotStanding, planPick, warehouseJobOf, withScan, withSerial, workBodyLines,
    workUnitsOf, type HeldStock, type WorkEntry, type WorkLine, type WorkUnit,
} from '@/lib/erp/warehouse-work-ui';

const item = (id: string, tracking: StockTracking = 'NONE', expiryTracked = false): StockFormItem => ({
    id, sku: id.toUpperCase(), itemLabel: id, unit: { id: 'pcs', unitCode: 'PCS', quantityDecimals: 0 }, stockRule: { tracking, expiryTracked },
});
const PCS: WorkUnit = { unitId: 'pcs', unitCode: 'PCS', quantityDecimals: 0, numerator: 1, denominator: 1 };
const BOX: WorkUnit = { unitId: 'box', unitCode: 'BOX', quantityDecimals: 0, numerator: 12, denominator: 1 };
const line = (id: string, itemId: string, open: string, over: Partial<WorkLine> = {}): WorkLine => ({ id, lineNo: 1, itemId, lotCode: null, serialCode: null, open, ...over });
const entry = (over: Partial<WorkEntry> & { item: StockFormItem }): WorkEntry => ({
    key: over.item.id, lineId: null, units: [PCS, BOX], unitId: 'pcs', quantity: '1', binId: '', lotCode: '', expiryDay: '', serials: [], fixed: false, ...over,
});
const held = (id: string, lineId: string, open: string, over: Partial<HeldStock> = {}): HeldStock => ({
    id, lineId, itemId: 'x', binId: 'a1', binCode: 'A1', lotCode: null, serialCode: null, open, ...over,
});

describe('one more scan', () => {
    const x = item('x');
    const scan = { item: x, units: [PCS, BOX], unitId: 'pcs', line: line('l1', 'x', '10'), binId: 'a1', quantity: '1' };

    it('counts the same item, unit, line and bin up, and starts a new entry for anything else', () => {
        const once = withScan([], scan, 'k1');
        const twice = withScan(once, scan, 'k2');
        expect(twice).toMatchObject([{ key: 'k1', quantity: '2' }]);
        const boxed = withScan(twice, { ...scan, unitId: 'box' }, 'k3');
        expect(boxed.map((e) => [e.key, e.unitId, e.quantity])).toEqual([['k3', 'box', '1'], ['k1', 'pcs', '2']]);
        expect(countedOf(boxed, 'l1')).toBe('14');
        expect(withScan(twice, { ...scan, binId: 'b1' }, 'k4')).toHaveLength(2);
    });

    it('leaves an amount that cannot be read exactly as it was typed', () => {
        const typed = [{ ...withScan([], scan, 'k1')[0], quantity: '1,250' }];
        expect(withScan(typed, scan, 'k2')[0].quantity).toBe('1,250');
    });

    it('adds a unit with a serial number once, and refuses it twice', () => {
        const s = item('s', 'SERIAL');
        const first = withScan([], { ...scan, item: s, line: null, serialCode: 'SN1' }, 'k1');
        expect(first[0]).toMatchObject({ quantity: '', serials: ['SN1'] });
        expect(withScan(first, { ...scan, item: s, line: null, serialCode: 'SN1' }, 'k2')[0].serials).toEqual(['SN1']);
        expect(withSerial(first[0], first, ' sn1 ')).toEqual({ ok: false, why: 'twice' });
        expect(withSerial(first[0], first, '')).toEqual({ ok: false, why: 'code' });
        expect(withSerial(first[0], first, 'sn2')).toMatchObject({ ok: true, entry: { serials: ['SN1', 'SN2'] } });
        expect(entryBase({ ...first[0], serials: ['SN1', 'SN2'] })).toBe(BigInt(2_000_000));
    });

    it('goes to the first line the list does not cover, and to a line by its lot or unit', () => {
        const lines = [line('l1', 'x', '2'), line('l2', 'x', '5'), line('l3', 'y', '1', { lotCode: 'LOT-7' })];
        expect(lineForItem(lines, [], 'x')?.id).toBe('l1');
        expect(lineForItem(lines, [entry({ item: x, lineId: 'l1', quantity: '2' })], 'x')?.id).toBe('l2');
        expect(lineForItem(lines, [], 'z')).toBeNull();
        expect(lineByCode(lines, 'lot-7')?.id).toBe('l3');
        expect(lineByCode(lines, 'other')).toBeNull();
    });
});

describe('what an entry lacks', () => {
    it('asks for what its tracking and the job need, and nothing more', () => {
        const plain = entry({ item: item('x') });
        expect(entryMissing(plain, 'ORDER_RECEIPT')).toBe('bin');
        expect(entryMissing(plain, 'PICK')).toBeNull();
        expect(entryMissing({ ...plain, quantity: '' }, 'PICK')).toBe('quantity');
        const lot = entry({ item: item('l', 'LOT', true), binId: 'a1' });
        expect(entryMissing(lot, 'ORDER_RECEIPT')).toBe('lot');
        expect(entryMissing({ ...lot, lotCode: 'L 1' }, 'ORDER_RECEIPT')).toBe('code');
        expect(entryMissing({ ...lot, lotCode: 'L1' }, 'ORDER_RECEIPT')).toBe('expiry');
        expect(entryMissing({ ...lot, lotCode: 'L1' }, 'TRANSFER')).toBeNull();
        expect(entryMissing(entry({ item: item('s', 'SERIAL'), quantity: '' }), 'PICK')).toBe('serials');
    });

    it('refuses an amount that is not a whole number of the base unit', () => {
        const third: WorkUnit = { unitId: 'third', unitCode: 'T', quantityDecimals: 0, numerator: 1, denominator: 3 };
        const e = entry({ item: item('x'), units: [PCS, third], unitId: 'third' });
        expect(entryMissing(e, 'PICK')).toBe('whole');
        expect(entryMissing({ ...e, quantity: '3' }, 'PICK')).toBeNull();
    });
});

describe('what is sent', () => {
    it('names the unit only when it is not the item’s own, and never a price', () => {
        const entries = [
            entry({ item: item('x'), lineId: 'l1', binId: 'a1', unitId: 'box', quantity: ' 2 ' }),
            entry({ item: item('l', 'LOT', true), lineId: 'l2', binId: 'a1', lotCode: ' L1 ', expiryDay: '2027-01-31' }),
            entry({ item: item('s', 'SERIAL'), lineId: 'l3', binId: 'a1', quantity: '', serials: ['SN1'] }),
        ];
        expect(workBodyLines(entries, 'ORDER_RECEIPT')).toEqual([
            { orderLineId: 'l1', binId: 'a1', quantity: '2', unitId: 'box' },
            { orderLineId: 'l2', binId: 'a1', quantity: '1', lotCode: 'L1', expiryDay: '2027-01-31' },
            { orderLineId: 'l3', binId: 'a1', serialCodes: ['SN1'] },
        ]);
        expect(workBodyLines([{ ...entries[0], binId: '' }], 'TRANSFER')).toEqual([{ itemId: 'x', quantity: '2', unitId: 'box' }]);
        expect(workBodyLines([entries[0]], 'TRANSFER_RECEIPT')).toEqual([{ transferLineId: 'l1', binId: 'a1', quantity: '2', unitId: 'box' }]);
    });
});

describe('a pick against the held stock', () => {
    const x = item('x');

    it('uses what is held, and asks for the rest first', () => {
        const plan = planPick([entry({ item: x, lineId: 'l1', quantity: '5' })], [held('r1', 'l1', '2'), held('r2', 'l1', '1', { binId: 'b1' }), held('r3', 'l2', '9')]);
        expect(plan).toEqual({ uses: [{ reservationId: 'r1', quantity: '2' }, { reservationId: 'r2', quantity: '1' }], shortages: [{ lineId: 'l1', quantity: '2' }] });
    });

    it('lets an entry that names a bin take its stock before one that takes any', () => {
        const plan = planPick(
            [entry({ key: 'any', item: x, lineId: 'l1', quantity: '2' }), entry({ key: 'b1', item: x, lineId: 'l1', quantity: '2', binId: 'b1' })],
            [held('r1', 'l1', '2', { binId: 'b1' }), held('r2', 'l1', '2')],
        );
        expect(plan.shortages).toEqual([]);
        expect(plan.uses).toEqual([{ reservationId: 'r1', quantity: '2' }, { reservationId: 'r2', quantity: '2' }]);
    });

    it('takes the unit and the lot that were picked, never another', () => {
        const s = entry({ item: item('s', 'SERIAL'), lineId: 'l1', quantity: '', serials: ['SN1', 'SN2'] });
        expect(planPick([s], [held('r1', 'l1', '1', { serialCode: 'SN2' })])).toEqual({
            uses: [{ reservationId: 'r1', quantity: '1' }], shortages: [{ lineId: 'l1', serialCodes: ['SN1'] }],
        });
        const l = entry({ item: item('l', 'LOT'), lineId: 'l1', lotCode: 'b', binId: 'a1' });
        expect(planPick([l], [held('r1', 'l1', '4', { lotCode: 'A' })])).toEqual({ uses: [], shortages: [{ lineId: 'l1', binId: 'a1', quantity: '1', lotCode: 'B' }] });
    });
});

describe('a lot in the warehouse, units and jobs', () => {
    const balance = { binId: 'a1', binUse: 'STORAGE', lotCode: 'L1', expiryDay: '2027-01-31', expired: false, onHand: '5', reserved: '2' };

    it('says what is free, that it is not here, or that it is past its day', () => {
        expect(lotStanding([balance, { ...balance, binUse: 'QUARANTINE', onHand: '9' }], 'l1')).toEqual({ kind: 'free', quantity: '3', day: '2027-01-31' });
        expect(lotStanding([balance], 'L2')).toEqual({ kind: 'absent' });
        expect(lotStanding([{ ...balance, expired: true }], 'L1')).toEqual({ kind: 'expired', day: '2027-01-31' });
        expect(lotStanding([balance], ' ')).toBeNull();
    });

    it('offers the item’s own unit first and only conversions in use', () => {
        const unit = { unitCode: 'BOX', quantityDecimals: 0 };
        expect(workUnitsOf({ item: item('x'), conversions: [
            { active: true, unitId: 'box', numerator: 12, denominator: 1, unit }, { active: false, unitId: 'old', numerator: 6, denominator: 1, unit },
        ] }).map((u) => u.unitId)).toEqual(['pcs', 'box']);
        expect(warehouseJobOf('pick')).toBe('pick');
        expect(warehouseJobOf('delete')).toBe('receive');
    });
});
