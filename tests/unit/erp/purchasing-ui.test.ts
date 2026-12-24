/**
 * What the ERP purchasing screens send and show (Inflect Business P25.3d1):
 * the closed lists they repeat are the server's, an estimate comes to what
 * the server would keep, each form becomes the body its route takes, and a
 * change names the version on screen and only what differs.
 */
import * as match from '@/lib/erp/bill-match';
import * as ui from '@/lib/erp/purchasing-ui';
import * as purchasing from '@/lib/erp/purchasing';
import { quantityOf } from '@/lib/erp/quantity';
import en from '../../../messages/en.json';
import bg from '../../../messages/bg.json';

describe('the lists a browser cannot import', () => {
    it.each([
        ['order statuses', ui.PURCHASE_ORDER_STATUS_VALUES, purchasing.ERP_PURCHASE_ORDER_STATUSES],
        ['send-back reasons', ui.PURCHASE_RETURN_CODE_VALUES, purchasing.ERP_PURCHASE_RETURN_CODES],
        ['cancel reasons', ui.PURCHASE_CANCEL_CODE_VALUES, purchasing.ERP_PURCHASE_CANCEL_CODES],
        ['close reasons', ui.PURCHASE_CLOSE_CODE_VALUES, purchasing.ERP_PURCHASE_CLOSE_CODES],
        ['match states', ui.BILL_MATCH_STATE_VALUES, match.ERP_BILL_MATCH_STATES],
        ['states that hold a bill', ui.BILL_MATCH_HOLD_VALUES, match.ERP_BILL_MATCH_HOLDS],
        ['match flags', ui.BILL_MATCH_FLAG_VALUES, match.ERP_BILL_MATCH_FLAGS],
        ['accept reasons', ui.BILL_MATCH_ACCEPT_CODE_VALUES, match.ERP_BILL_MATCH_ACCEPT_CODES],
        ['dispute reasons', ui.BILL_MATCH_DISPUTE_CODE_VALUES, match.ERP_BILL_MATCH_DISPUTE_CODES],
    ])('repeats the server\'s %s', (_name, mirrored, server) => {
        expect([...mirrored]).toEqual([...server]);
    });

    it('takes as many lines as the server', () => {
        expect(ui.PURCHASE_LINES_MAX).toBe(purchasing.ERP_PURCHASE_LINES_MAX);
    });

    it.each([['en', en], ['bg', bg]])('names every status, flag and reason in %s', (_l, messages) => {
        const m = messages.modules.erp.purchasing;
        expect(Object.keys(m.orderStatus)).toEqual([...ui.PURCHASE_ORDER_STATUS_VALUES]);
        expect(Object.keys(m.matchState)).toEqual([...ui.BILL_MATCH_STATE_VALUES]);
        expect(Object.keys(m.flag)).toEqual([...ui.BILL_MATCH_FLAG_VALUES]);
        expect(Object.keys(m.returnCode)).toEqual([...ui.PURCHASE_RETURN_CODE_VALUES]);
        expect(Object.keys(m.cancelCode)).toEqual([...ui.PURCHASE_CANCEL_CODE_VALUES]);
        expect(Object.keys(m.closeCode)).toEqual([...ui.PURCHASE_CLOSE_CODE_VALUES]);
        expect(Object.keys(m.acceptCode)).toEqual([...ui.BILL_MATCH_ACCEPT_CODE_VALUES]);
        expect(Object.keys(m.disputeCode)).toEqual([...ui.BILL_MATCH_DISPUTE_CODE_VALUES]);
    });
});

describe('the estimate under a line', () => {
    it.each([['3', '0.335'], ['1', '0.005'], ['2.5', '19.99'], ['0.000001', '1'], ['12', '4.166667'], ['7', '0']])(
        'is what the server keeps for %s at %s', (quantity, price) => {
            expect(ui.estimateLineMinor(quantity, price)).toBe(Number(purchasing.purchaseLineNet(quantityOf(quantity), quantityOf(price))));
        },
    );

    it('reads a comma, and says nothing for a line that does not read', () => {
        expect(ui.estimateLineMinor('2,5', '4')).toBe(1000);
        expect(ui.estimateLineMinor('', '4')).toBeNull();
        expect(ui.estimateLineMinor('0', '4')).toBeNull();
        expect(ui.estimateLineMinor('2', 'x')).toBeNull();
    });
});

describe('the lists\' paths', () => {
    it('leave out a value the server would refuse', () => {
        expect(ui.purchaseOrderListPath({ status: 'SUBMITTED', supplier: 's1' })).toBe('/erp/purchasing/orders?status=SUBMITTED&supplierId=s1&limit=50');
        expect(ui.purchaseOrderListPath({ status: 'BOUGHT', warehouse: 'w'.repeat(65) }, 'c1')).toBe('/erp/purchasing/orders?limit=50&cursor=c1');
        expect(ui.billMatchListPath({ state: 'BLOCKED' })).toBe('/erp/purchasing/bill-matches?state=BLOCKED&limit=50');
        expect(ui.reorderRuleListPath({ use: 'retired' })).toBe('/erp/purchasing/reorder-rules?active=false&limit=50');
        expect(ui.supplierTermListPath({ use: 'all' })).toBe('/erp/purchasing/supplier-terms?limit=50');
    });
});

describe('what is typed', () => {
    it('reads percentages and amounts with either decimal mark', () => {
        expect(ui.basisPointsInput('2,5')).toBe(250);
        expect(ui.basisPointsInput('100')).toBe(10_000);
        expect(ui.basisPointsInput('100.01')).toBeNull();
        expect(ui.basisPointsInput('')).toBeNull();
        expect(ui.minorInput('1 250,5')).toBe(125_050);
        expect(ui.minorInput('1.255')).toBeNull();
        expect(ui.hundredthsForInput(250)).toBe('2.5');
        expect(ui.hundredthsForInput(200)).toBe('2');
    });
});

const UNIT = { id: 'u-box', unitCode: 'BOX' };
const TERM = { purchaseUnitId: 'u-box', minQuantity: '2', unitPrice: '12.5', currency: 'EUR', leadTimeDays: 4, purchaseUnit: { unitCode: 'BOX' } };
const LINE = { key: 'k', itemId: 'i1', itemLabel: 'Flour', baseUnit: { id: 'u-kg', unitCode: 'KG' }, quantity: '2', unit: null, unitPrice: null, vatRateBp: null };

describe('an order being written', () => {
    it('takes the supplier\'s unit and price until somebody types others', () => {
        expect(ui.resolveOrderLine(LINE, TERM, 'EUR')).toEqual({ unit: UNIT, unitPrice: '12.5' });
        expect(ui.resolveOrderLine({ ...LINE, unitPrice: '11' }, TERM, 'EUR').unitPrice).toBe('11');
        expect(ui.resolveOrderLine(LINE, null, 'EUR')).toEqual({ unit: LINE.baseUnit, unitPrice: '' });
        // Terms read without their price propose none.
        expect(ui.resolveOrderLine(LINE, { ...TERM, unitPrice: null }, 'EUR')).toEqual({ unit: UNIT, unitPrice: '' });
    });

    it('offers no price in another currency or for another unit', () => {
        expect(ui.resolveOrderLine(LINE, TERM, 'USD').unitPrice).toBe('');
        expect(ui.resolveOrderLine({ ...LINE, unit: LINE.baseUnit }, TERM, 'EUR').unitPrice).toBe('');
    });

    const form = { supplierId: 's', warehouseId: 'w', currency: 'eur', expectedDay: '2027-01-10', lines: [{ itemId: 'i1', quantity: '2,5', unit: UNIT, unitPrice: '12,5', vatRateBp: null }] };

    it('is sent as the route takes it', () => {
        expect(ui.purchaseOrderBody(form)).toEqual({
            ok: true,
            body: { supplierId: 's', warehouseId: 'w', currency: 'EUR', expectedDay: '2027-01-10', lines: [{ itemId: 'i1', quantity: '2.5', unitPrice: '12.5', unitId: 'u-box' }] },
        });
    });

    it.each([
        ['supplier', { supplierId: null }], ['warehouse', { warehouseId: null }], ['expectedDay', { expectedDay: '' }],
        ['currency', { currency: 'EU' }], ['lines', { lines: [] }],
    ])('names a missing %s', (missing, change) => {
        expect(ui.purchaseOrderBody({ ...form, ...change })).toEqual({ ok: false, missing });
    });

    it('names the line that does not read', () => {
        const good = form.lines[0];
        expect(ui.purchaseOrderBody({ ...form, lines: [good, { ...good, quantity: '0' }] })).toEqual({ ok: false, missing: 'quantity', line: 2 });
        expect(ui.purchaseOrderBody({ ...form, lines: [{ ...good, unitPrice: '' }] })).toEqual({ ok: false, missing: 'price', line: 1 });
    });
});

describe('goods', () => {
    const base = { orderLineId: 'l1', tracking: 'NONE', expiryTracked: false, quantity: '4', unitId: 'u', binId: 'b', lotCode: '', expiryDay: '', serials: '' };

    it('leaves out a line nothing arrived for, and asks for one at least', () => {
        const r = ui.goodsBody('receive', { documentRef: ' DN-7 ', lines: [{ ...base, quantity: '' }, { ...base, orderLineId: 'l2' }] }, 'cmd');
        expect(r).toEqual({ ok: true, body: { lines: [{ orderLineId: 'l2', binId: 'b', quantity: '4', unitId: 'u' }], documentRef: 'DN-7', commandId: 'cmd' } });
        expect(ui.goodsBody('receive', { documentRef: '', lines: [{ ...base, quantity: '' }] }, 'c')).toEqual({ ok: false, missing: 'lines' });
    });

    it('counts a serial item by its numbers', () => {
        const r = ui.goodsBody('return', { documentRef: '', lines: [{ ...base, tracking: 'SERIAL', quantity: '', serials: 'A1\nA2, A3\n' }] }, 'c');
        expect(r).toEqual({ ok: true, body: { lines: [{ orderLineId: 'l1', binId: 'b', serialCodes: ['A1', 'A2', 'A3'] }], commandId: 'c' } });
    });

    it('asks for the lot, and for the expiry date only when goods arrive', () => {
        const lot = { ...base, tracking: 'LOT', expiryTracked: true };
        expect(ui.goodsBody('receive', { documentRef: '', lines: [lot] }, 'c')).toEqual({ ok: false, missing: 'lot', line: 1 });
        expect(ui.goodsBody('receive', { documentRef: '', lines: [{ ...lot, lotCode: 'L1' }] }, 'c')).toEqual({ ok: false, missing: 'expiry', line: 1 });
        expect(ui.goodsBody('return', { documentRef: '', lines: [{ ...lot, lotCode: 'L1' }] }, 'c').ok).toBe(true);
        expect(ui.goodsBody('receive', { documentRef: '', lines: [{ ...base, binId: '' }] }, 'c')).toEqual({ ok: false, missing: 'bin', line: 1 });
    });
});

describe('a bill being compared', () => {
    const form = { billId: 'b', purchaseOrderId: 'o', expectedRevision: 1, reviewerUserId: null, lines: [{ purchaseOrderLineId: 'l1', quantity: '10', net: '100,5' }, { purchaseOrderLineId: 'l2', quantity: '', net: '' }] };

    it('sends the lines the bill names and the revision on screen', () => {
        expect(ui.billMatchBody(form, 'cmd')).toEqual({
            ok: true, body: { billId: 'b', purchaseOrderId: 'o', expectedRevision: 1, lines: [{ purchaseOrderLineId: 'l1', quantity: '10', net: '100.5' }], commandId: 'cmd' },
        });
        expect(ui.matchFormNetMinor(form.lines)).toBe(10_050);
    });

    it('refuses a line with only half its figures', () => {
        expect(ui.billMatchBody({ ...form, lines: [{ purchaseOrderLineId: 'l1', quantity: '10', net: '' }] }, 'c')).toEqual({ ok: false, missing: 'net', line: 1 });
        expect(ui.billMatchBody({ ...form, lines: [{ purchaseOrderLineId: 'l1', quantity: '', net: '3' }] }, 'c')).toEqual({ ok: false, missing: 'quantity', line: 1 });
        expect(ui.billMatchBody({ ...form, lines: [] }, 'c')).toEqual({ ok: false, missing: 'lines' });
    });
});

describe('a change to a rule or to terms', () => {
    const rule = { supplierId: 's1', reorderPoint: '5.5', reorderQuantity: '20', active: true, version: 3 };
    const ruleForm = { itemId: 'i', warehouseId: 'w', supplierId: 's1', reorderPoint: '5,50', reorderQuantity: '20', active: true };

    it('sends the version read and only what differs', () => {
        expect(ui.reorderRuleChange(rule, ruleForm)).toEqual({ ok: false, missing: 'nothing' });
        expect(ui.reorderRuleChange(rule, { ...ruleForm, reorderQuantity: '25', active: false })).toEqual({ ok: true, body: { expectedVersion: 3, reorderQuantity: '25', active: false } });
        expect(ui.reorderRuleBody({ ...ruleForm, reorderPoint: '0' })).toEqual({ ok: true, body: { itemId: 'i', warehouseId: 'w', supplierId: 's1', reorderPoint: '0', reorderQuantity: '20' } });
    });

    const term = { supplierSku: null, purchaseUnitId: 'u', minQuantity: '1', leadTimeDays: 3, unitPrice: '4.5', currency: 'EUR', active: true, version: 2 };
    const termForm = { supplierId: 's', itemId: 'i', supplierSku: '', purchaseUnitId: 'u', minQuantity: '1', leadTimeDays: '3', unitPrice: '4.5', currency: 'EUR', active: true };

    it('does the same for terms, and keeps the lead time within the API\'s days', () => {
        expect(ui.supplierTermChange(term, termForm)).toEqual({ ok: false, missing: 'nothing' });
        expect(ui.supplierTermChange(term, { ...termForm, unitPrice: '4,75' })).toEqual({ ok: true, body: { expectedVersion: 2, unitPrice: '4.75' } });
        expect(ui.supplierTermChange(term, { ...termForm, leadTimeDays: '731' })).toEqual({ ok: false, missing: 'leadTime' });
        expect(ui.supplierTermBody({ ...termForm, itemId: null })).toEqual({ ok: false, missing: 'item' });
    });
});
