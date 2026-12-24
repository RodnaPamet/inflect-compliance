/**
 * Deliveries and returns read from the stock provider (Inflect Business
 * P10.2), and each order line's availability: the pure rules. The mirror
 * itself (locks, replay by source id, the order's status, the database's own
 * refusals) is proved against the database in
 * `tests/integration/crm-stock.test.ts`; this file proves:
 *
 *   • a movement is read strictly, and one CRM cannot key stops the read;
 *   • four then six of ten delivered fulfils the line, a return of one takes
 *     it back to partly fulfilled, and nine is the net;
 *   • over-delivery, over-return, a unit that does not match, an item not on
 *     the order and an order not confirmed are each refused, never trimmed;
 *   • availability tells fresh, stale, unavailable, unlinked and zero apart,
 *     and only a fresh read says whether enough is there;
 *   • the refusal reasons are the database's CHECK.
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import {
    CRM_STOCK_REFUSAL_REASONS,
    foldDeliveryReference,
    fulfilmentStatusOf,
    orderNumberOfReference,
    planStockMovement,
    readStockMovement,
    type LineTotals,
    type PlanLink,
    type PlanOrder,
    type StockMovement,
} from '@/lib/crm/stock/movements';
import {
    CRM_STOCK_FRESH_MS,
    CRM_STOCK_FUTURE_SKEW_MS,
    isFreshStockFigure,
    lineAvailability,
} from '@/lib/crm/stock/availability';
import { parseStockQuantity } from '@/lib/crm/stock/quantity';
import type { StockBalance } from '@/lib/crm/stock/contract';
import { sqlCodeOf } from '../../helpers/source-blocks';

/** The newest migration that (re)defines the movement's CHECK: P10.H widened its reasons. */
const MIGRATION = sqlCodeOf(readFileSync(
    join(process.cwd(), 'prisma/migrations/20261219160000_crm_stock_duplicate_source/migration.sql'),
    'utf8',
));

const LINK: PlanLink = { externalItemId: 'ITEM-1', providerUnitCode: 'pcs', productId: 'prod-1', unitLabel: 'pcs' };
const SERVICE_LINE = { position: 2, productId: null, unitLabel: 'hour', quantity: '3' };

function order(status: PlanOrder['status'] = 'CONFIRMED', lines: PlanOrder['lines'] = [{ position: 1, productId: 'prod-1', unitLabel: 'pcs', quantity: '10' }, SERVICE_LINE]): PlanOrder {
    return { status, lines };
}

function movement(kind: 'DELIVERY' | 'RETURN', quantity: string, over: { sourceId?: string; deliveryReference?: string | null; lines?: unknown[] } = {}): StockMovement {
    const read = readStockMovement({
        sourceId: over.sourceId ?? `MOV-${kind}-${quantity}`,
        kind,
        orderReference: 'SO-0001',
        deliveryReference: over.deliveryReference === undefined ? null : over.deliveryReference,
        occurredAt: '2026-12-18T09:00:00Z',
        lines: over.lines ?? [{ externalItemId: 'ITEM-1', unitCode: 'pcs', quantity, warehouseCode: 'SOF' }],
    });
    if (!read.ok) throw new Error('fixture movement unreadable');
    return read.movement;
}

const none = { totals: new Map<number, LineTotals>(), deliveryReferences: new Set<string>(), sourceIds: new Set<string>() };

describe('reading a movement', () => {
    it('reads a movement in the documented shape, quantities as exact text', () => {
        const read = readStockMovement({
            sourceId: 'MOV-1',
            kind: 'DELIVERY',
            orderReference: ' SO-0007 ',
            deliveryReference: ' DN-1 ',
            occurredAt: new Date('2026-12-18T09:00:00Z'),
            lines: [{ externalItemId: 'ITEM-1', unitCode: 'pcs', quantity: '4.500', warehouseCode: 'SOF', lotCode: 'L-1', orderLine: 1 }],
        });
        expect(read).toEqual({
            ok: true,
            movement: {
                sourceId: 'MOV-1',
                kind: 'DELIVERY',
                orderReference: 'SO-0007',
                deliveryReference: 'DN-1',
                occurredAt: new Date('2026-12-18T09:00:00Z'),
                lines: [{
                    position: 1, externalItemId: 'ITEM-1', unitCode: 'pcs', quantity: '4.5', units: BigInt(4500000),
                    warehouseCode: 'SOF', lotCode: 'L-1', orderLine: 1,
                }],
            },
        });
    });

    it('takes the provider’s unit, warehouse and lot codes in its own words, on one line', () => {
        const withCodes = (over: Record<string, string>) => readStockMovement({
            sourceId: 'erp-mv:1', kind: 'DELIVERY', orderReference: 'SO-0007', deliveryReference: 'WB-17 #1', occurredAt: '2026-12-18T09:00:00Z',
            lines: [{ externalItemId: 'ITEM-1', unitCode: 'бр.', quantity: '4', warehouseCode: 'СОФ/2', lotCode: 'Партида 7', ...over }],
        });
        expect(withCodes({})).toMatchObject({ ok: true, movement: { lines: [{ unitCode: 'бр.', warehouseCode: 'СОФ/2', lotCode: 'Партида 7' }] } });
        for (const [field, value] of [['unitCode', 'x'.repeat(17)], ['warehouseCode', 'A\nB'], ['lotCode', 'y'.repeat(65)]] as const) {
            expect(withCodes({ [field]: value })).toMatchObject({ ok: false });
        }
    });

    it('keeps the key of a movement it cannot read, and has none for one with no usable source id', () => {
        const base = { sourceId: 'MOV-1', kind: 'DELIVERY', orderReference: 'SO-0001', deliveryReference: null, occurredAt: '2026-12-18T09:00:00Z' };
        const line = { externalItemId: 'ITEM-1', unitCode: 'pcs', quantity: '1', warehouseCode: 'SOF' };
        for (const lines of [[], [{ ...line, quantity: '0' }], [{ ...line, quantity: '-1' }], [{ ...line, unitCode: '' }], [{ ...line, orderLine: 0 }], 'x']) {
            expect(readStockMovement({ ...base, lines })).toEqual({ ok: false, sourceId: 'MOV-1', orderReference: 'SO-0001', occurredAt: new Date('2026-12-18T09:00:00Z') });
        }
        expect(readStockMovement({ ...base, kind: 'ADJUSTMENT', lines: [line] }).ok).toBe(false);
        expect(readStockMovement({ ...base, occurredAt: 'yesterday', lines: [line] })).toMatchObject({ ok: false, sourceId: 'MOV-1', occurredAt: null });
        for (const sourceId of [null, '', ' MOV', 'MOV 1', 42, 'x'.repeat(129)]) {
            expect(readStockMovement({ ...base, sourceId, lines: [line] })).toMatchObject({ ok: false, sourceId: null });
        }
    });

    it('reads an order reference as its number, and folds a delivery reference', () => {
        expect(orderNumberOfReference('SO-0001')).toBe(1);
        expect(orderNumberOfReference('so-42')).toBe(42);
        expect(orderNumberOfReference('SO-0000')).toBeNull();
        expect(orderNumberOfReference('INV-1')).toBeNull();
        expect(foldDeliveryReference('  dn   7 ')).toBe('DN 7');
    });
});

describe('what a movement does to its order', () => {
    it('delivers four then six of ten, returns one, and leaves nine net', () => {
        const first = planStockMovement(movement('DELIVERY', '4'), order(), [LINK], none);
        expect(first).toMatchObject({ state: 'APPLIED', targets: [1], toStatus: 'PARTIALLY_FULFILLED' });
        if (first.state !== 'APPLIED') return;
        expect(first.totals.get(1)).toEqual({ delivered: BigInt(4000000), returned: BigInt(0) });

        const second = planStockMovement(movement('DELIVERY', '6'), order('PARTIALLY_FULFILLED'), [LINK], { ...none, totals: first.totals });
        expect(second).toMatchObject({ state: 'APPLIED', toStatus: 'FULFILLED' });
        if (second.state !== 'APPLIED') return;
        expect(second.totals.get(1)).toEqual({ delivered: BigInt(10000000), returned: BigInt(0) });

        const ret = planStockMovement(movement('RETURN', '1'), order('FULFILLED'), [LINK], { ...none, totals: second.totals });
        expect(ret).toMatchObject({ state: 'APPLIED', toStatus: 'PARTIALLY_FULFILLED' });
        if (ret.state !== 'APPLIED') return;
        const t = ret.totals.get(1)!;
        expect([t.delivered, t.returned, t.delivered - t.returned]).toEqual([BigInt(10000000), BigInt(1000000), BigInt(9000000)]);
    });

    it('refuses a delivery past what was ordered, and a return past what was delivered, never trimming either', () => {
        const delivered = new Map([[1, { delivered: BigInt(10000000), returned: BigInt(0) }]]);
        expect(planStockMovement(movement('DELIVERY', '11'), order(), [LINK], none)).toEqual({ state: 'REJECTED', reason: 'OVER_DELIVERY' });
        expect(planStockMovement(movement('DELIVERY', '0.000001'), order('FULFILLED'), [LINK], { ...none, totals: delivered }))
            .toEqual({ state: 'REJECTED', reason: 'OVER_DELIVERY' });
        expect(planStockMovement(movement('RETURN', '1'), order(), [LINK], none)).toEqual({ state: 'REJECTED', reason: 'OVER_RETURN' });
        expect(planStockMovement(movement('RETURN', '10.5'), order('FULFILLED'), [LINK], { ...none, totals: delivered }))
            .toEqual({ state: 'REJECTED', reason: 'OVER_RETURN' });
        // A return makes room for a delivery again.
        const afterReturn = new Map([[1, { delivered: BigInt(10000000), returned: BigInt(1000000) }]]);
        expect(planStockMovement(movement('DELIVERY', '1'), order('PARTIALLY_FULFILLED'), [LINK], { ...none, totals: afterReturn }))
            .toMatchObject({ state: 'APPLIED', toStatus: 'FULFILLED' });
    });

    it('refuses a unit that does not match, whether the provider’s or the order line’s', () => {
        const otherUnit = movement('DELIVERY', '1', { lines: [{ externalItemId: 'ITEM-1', unitCode: 'box', quantity: '1', warehouseCode: 'SOF' }] });
        expect(planStockMovement(otherUnit, order(), [LINK], none)).toEqual({ state: 'REJECTED', reason: 'UNIT_MISMATCH' });
        const relabelled = order('CONFIRMED', [{ position: 1, productId: 'prod-1', unitLabel: 'kg', quantity: '10' }]);
        expect(planStockMovement(movement('DELIVERY', '1'), relabelled, [LINK], none)).toEqual({ state: 'REJECTED', reason: 'UNIT_MISMATCH' });
    });

    it('refuses an unknown order or item, an item not on the order and a line it cannot place', () => {
        expect(planStockMovement(movement('DELIVERY', '1'), null, [LINK], none)).toEqual({ state: 'REJECTED', reason: 'UNKNOWN_ORDER' });
        expect(planStockMovement(movement('DELIVERY', '1'), order(), [], none)).toEqual({ state: 'REJECTED', reason: 'UNKNOWN_ITEM' });
        const elsewhere = { ...LINK, productId: 'prod-9' };
        expect(planStockMovement(movement('DELIVERY', '1'), order(), [elsewhere], none)).toEqual({ state: 'REJECTED', reason: 'ITEM_NOT_ON_ORDER' });
        const twice = order('CONFIRMED', [
            { position: 1, productId: 'prod-1', unitLabel: 'pcs', quantity: '5' },
            { position: 2, productId: 'prod-1', unitLabel: 'pcs', quantity: '5' },
        ]);
        expect(planStockMovement(movement('DELIVERY', '1'), twice, [LINK], none)).toEqual({ state: 'REJECTED', reason: 'AMBIGUOUS_LINE' });
        const named = movement('DELIVERY', '1', { lines: [{ externalItemId: 'ITEM-1', unitCode: 'pcs', quantity: '1', warehouseCode: 'SOF', orderLine: 2 }] });
        expect(planStockMovement(named, twice, [LINK], none)).toMatchObject({ state: 'APPLIED', targets: [2] });
    });

    it('counts only on a confirmed order, and never on a draft or a cancelled one', () => {
        expect(planStockMovement(movement('DELIVERY', '1'), order('DRAFT'), [LINK], none)).toEqual({ state: 'REJECTED', reason: 'ORDER_NOT_CONFIRMED' });
        expect(planStockMovement(movement('DELIVERY', '1'), order('CANCELLED'), [LINK], none)).toEqual({ state: 'REJECTED', reason: 'ORDER_CANCELLED' });
    });

    it('refuses a second delivery under a delivery note already counted, of the same kind only', () => {
        const prior = { ...none, totals: new Map([[1, { delivered: BigInt(4000000), returned: BigInt(0) }]]), deliveryReferences: new Set(['DELIVERY:DN 1']) };
        expect(planStockMovement(movement('DELIVERY', '1', { deliveryReference: 'dn  1' }), order('PARTIALLY_FULFILLED'), [LINK], prior))
            .toEqual({ state: 'REJECTED', reason: 'DUPLICATE_DELIVERY_REFERENCE' });
        expect(planStockMovement(movement('RETURN', '1', { deliveryReference: 'DN 1' }), order('PARTIALLY_FULFILLED'), [LINK], prior))
            .toMatchObject({ state: 'APPLIED' });
    });

    it('refuses a movement its order already counted under the same source id, of the same kind, whatever its delivery reference', () => {
        // The read adapter switched with events pending: the second connection
        // reads the first one's movement again, under its own source id.
        const counted = { ...none, totals: new Map([[1, { delivered: BigInt(2000000), returned: BigInt(0) }]]), sourceIds: new Set(['DELIVERY:SRC-1']) };
        for (const deliveryReference of [null, 'DN-OTHER']) {
            expect(planStockMovement(movement('DELIVERY', '1', { sourceId: 'SRC-1', deliveryReference }), order('PARTIALLY_FULFILLED'), [LINK], counted))
                .toEqual({ state: 'REJECTED', reason: 'DUPLICATE_SOURCE_ID' });
        }
        // A delivery reference already counted is named first, as it always was.
        const both = { ...counted, deliveryReferences: new Set(['DELIVERY:DN 1']) };
        expect(planStockMovement(movement('DELIVERY', '1', { sourceId: 'SRC-1', deliveryReference: 'DN 1' }), order('PARTIALLY_FULFILLED'), [LINK], both))
            .toEqual({ state: 'REJECTED', reason: 'DUPLICATE_DELIVERY_REFERENCE' });
        // Another source id, or a return under a delivery's id, still counts.
        expect(planStockMovement(movement('DELIVERY', '1', { sourceId: 'SRC-2' }), order('PARTIALLY_FULFILLED'), [LINK], counted)).toMatchObject({ state: 'APPLIED' });
        expect(planStockMovement(movement('RETURN', '1', { sourceId: 'SRC-1' }), order('PARTIALLY_FULFILLED'), [LINK], counted)).toMatchObject({ state: 'APPLIED' });
    });

    it('waits only for the lines somebody tracks: a service line does not hold fulfilment back', () => {
        const full = new Map([[1, { delivered: BigInt(10000000), returned: BigInt(0) }]]);
        expect(fulfilmentStatusOf(order(), [LINK], full)).toBe('FULFILLED');
        expect(fulfilmentStatusOf(order(), [LINK, { ...LINK, externalItemId: 'ITEM-2', productId: 'prod-2' }], full)).toBe('FULFILLED');
        const second = order('CONFIRMED', [...order().lines, { position: 3, productId: 'prod-2', unitLabel: 'pcs', quantity: '1' }]);
        expect(fulfilmentStatusOf(second, [LINK, { ...LINK, externalItemId: 'ITEM-2', productId: 'prod-2' }], full)).toBe('PARTIALLY_FULFILLED');
        expect(fulfilmentStatusOf(order(), [], new Map())).toBe('PARTIALLY_FULFILLED');
    });

    it('refuses for the reasons the database’s CHECK lists, and no other', () => {
        const check = /"reasonCode" IN \(([^)]*)\)/.exec(MIGRATION);
        expect(check).not.toBeNull();
        expect(check![1].split(',').map((s) => s.trim().replace(/'/g, ''))).toEqual([...CRM_STOCK_REFUSAL_REASONS]);
    });
});

describe('an order line’s availability', () => {
    const NOW = new Date('2026-12-18T12:00:00Z');
    const line = { position: 1, unitLabel: 'pcs', quantity: '10' };
    const link = { externalItemId: 'ITEM-1', providerUnitCode: 'pcs', unitLabel: 'pcs' };
    const at = (minutesAgo: number) => new Date(NOW.getTime() - minutesAgo * 60_000);
    const bal = (over: Partial<StockBalance> = {}): StockBalance => ({
        warehouseCode: 'SOF', lotCode: null, unitCode: 'pcs', onHand: '8', reserved: '1', sourceTime: at(1), ...over,
    });
    const answer = (balances: StockBalance[]) => ({ ok: true as const, value: { externalItemId: 'ITEM-1', answeredAt: NOW, balances } });

    it('sums the warehouses less the provider’s reservations, fresh, and says whether enough is there', () => {
        const read = lineAvailability(line, link, answer([bal(), bal({ warehouseCode: 'VAR', onHand: '4', reserved: '0', sourceTime: at(5) })]), NOW);
        expect(read).toMatchObject({ state: 'FRESH', onHand: '12', reserved: '1', available: '11', sufficient: true, sourceTime: at(5), failure: null });
        expect(read.warehouses.map((w) => [w.warehouseCode, w.available])).toEqual([['SOF', '7'], ['VAR', '4']]);
        expect(lineAvailability(line, link, answer([bal()]), NOW)).toMatchObject({ available: '7', sufficient: false });
    });

    it('reads zero as a fresh answer with nothing, and below zero as the provider holds it', () => {
        expect(lineAvailability(line, link, answer([]), NOW)).toMatchObject({ state: 'FRESH', available: '0', sufficient: false, sourceTime: NOW });
        expect(lineAvailability(line, link, answer([bal({ onHand: '1', reserved: '3' })]), NOW)).toMatchObject({ available: '-2', sufficient: false });
    });

    it('shows a stale figure with its time and promises nothing from it', () => {
        const stale = lineAvailability(line, link, answer([bal({ onHand: '100', sourceTime: at(16) })]), NOW);
        expect(stale).toMatchObject({ state: 'STALE', available: '99', sufficient: null, sourceTime: at(16) });
        // One stale warehouse makes the whole line stale: a stale part cannot be promised either.
        expect(lineAvailability(line, link, answer([bal({ onHand: '100' }), bal({ warehouseCode: 'VAR', sourceTime: at(30) })]), NOW).state).toBe('STALE');
        const ahead = new Date(NOW.getTime() + CRM_STOCK_FUTURE_SKEW_MS + 1);
        expect(lineAvailability(line, link, answer([bal({ onHand: '100', sourceTime: ahead })]), NOW)).toMatchObject({ state: 'STALE', sufficient: null });
        expect(isFreshStockFigure(new Date(NOW.getTime() - CRM_STOCK_FRESH_MS), NOW)).toBe(true);
        expect(isFreshStockFigure(new Date(NOW.getTime() - CRM_STOCK_FRESH_MS - 1), NOW)).toBe(false);
    });

    it('has no figure when the provider did not answer, and says why: not zero', () => {
        expect(lineAvailability(line, link, { ok: false, failure: 'TIMEOUT' }, NOW))
            .toMatchObject({ state: 'UNAVAILABLE', failure: 'TIMEOUT', available: null, sufficient: null });
        expect(lineAvailability(line, link, null, NOW)).toMatchObject({ state: 'UNAVAILABLE', failure: 'UNEXPECTED_SHAPE' });
    });

    it('promises nothing from a figure the provider does not stand behind, or from part of the stock', () => {
        const frozen = lineAvailability(line, link, answer([bal({ onHand: '100' }), bal({ warehouseCode: 'VAR', notPromised: true })]), NOW);
        expect(frozen).toMatchObject({ state: 'STALE', available: '106', sufficient: null });
        const part = { ok: true as const, value: { externalItemId: 'ITEM-1', answeredAt: NOW, balances: [bal({ onHand: '100' })], incomplete: true } };
        expect(lineAvailability(line, link, part, NOW)).toMatchObject({ state: 'STALE', available: '99', sufficient: null });
        // Part of the stock with no figure in it is no answer: never zero.
        expect(lineAvailability(line, link, { ...part, value: { ...part.value, balances: [] } }, NOW))
            .toMatchObject({ state: 'UNAVAILABLE', available: null, sufficient: null, failure: 'UNAVAILABLE' });
    });

    it('tells an unlinked line and a unit that does not match apart from either', () => {
        expect(lineAvailability(line, null, null, NOW)).toMatchObject({ state: 'NOT_LINKED', externalItemId: null, available: null });
        expect(lineAvailability({ ...line, unitLabel: 'kg' }, link, answer([bal()]), NOW)).toMatchObject({ state: 'UNIT_MISMATCH', available: null });
        expect(lineAvailability(line, link, answer([bal({ unitCode: 'box' })]), NOW)).toMatchObject({ state: 'UNIT_MISMATCH', available: null });
    });

    it('compares exactly, never by float', () => {
        expect(lineAvailability({ ...line, quantity: '0.3' }, link, answer([bal({ onHand: '0.3', reserved: '0' })]), NOW).sufficient).toBe(true);
        expect(parseStockQuantity('0.1')! + parseStockQuantity('0.2')!).toBe(parseStockQuantity('0.3'));
    });
});
