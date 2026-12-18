/**
 * The sales order screens' pure helpers (Inflect Business P10.1b): the
 * list's query and paths, the open, confirm and cancel bodies as the API
 * takes them, the order-policy body, and an event's reason key.
 */
import {
    cancelOrderBody,
    confirmOrderBody,
    openOrderBody,
    orderEventDetailKey,
    orderListPath,
    orderListQuery,
    orderPagePath,
} from '@/app/t/[tenantSlug]/(app)/crm/orders/order-ui';
import { instantOf } from '@/app/t/[tenantSlug]/(app)/crm/quotes/quote-ui';
import { orderSettingsBody, orderSettingsOf } from '@/app/t/[tenantSlug]/(app)/admin/crm/order-settings/order-settings-ui';

describe('the order list query and paths', () => {
    it('keeps a known status and drops anything else', () => {
        expect(orderListQuery({ status: 'CONFIRMED' })).toEqual({ status: 'CONFIRMED' });
        expect(orderListQuery({ status: 'SHIPPED' })).toEqual({});
        expect(orderListQuery({ status: null })).toEqual({});
        expect(orderListQuery({})).toEqual({});
    });

    it('reads one page of the list with the filter and the cursor', () => {
        expect(orderListPath({})).toBe('/crm/orders?limit=50');
        expect(orderListPath({ status: 'DRAFT' }, 'c1')).toBe('/crm/orders?status=DRAFT&limit=50&cursor=c1');
    });

    it('opens one order as the list with its sheet open', () => {
        expect(orderPagePath('ord_1')).toBe('crm/orders?order=ord_1');
        expect(orderPagePath('a&b')).toBe('crm/orders?order=a%26b');
    });
});

describe('openOrderBody', () => {
    it('sends the references and the note only when typed, trimmed', () => {
        expect(openOrderBody({ customerReference: '  ', shopReference: '', note: '' }, 'rev_1', 'key_1')).toEqual({
            revisionId: 'rev_1',
            createKey: 'key_1',
        });
        expect(openOrderBody({ customerReference: ' PO-7 ', shopReference: 'S-1', note: ' call first ' }, 'rev_1', 'key_1')).toEqual({
            revisionId: 'rev_1',
            customerReference: 'PO-7',
            shopReference: 'S-1',
            note: 'call first',
            createKey: 'key_1',
        });
    });
});

describe('confirmOrderBody', () => {
    it('asks for the channel first, then a readable time', () => {
        expect(confirmOrderBody({ channel: null, day: '2026-12-18', time: '10:00', note: '' }, 1, 'c')).toEqual({
            ok: false,
            missing: 'channel',
        });
        expect(confirmOrderBody({ channel: 'EMAIL', day: '2026-12-18', time: '', note: '' }, 1, 'c')).toEqual({
            ok: false,
            missing: 'time',
        });
    });

    it('names the version on screen, the command and the instant the fields show', () => {
        expect(confirmOrderBody({ channel: 'PHONE', day: '2026-12-18', time: '09:30', note: ' agreed ' }, 3, 'cmd')).toEqual({
            ok: true,
            body: {
                channel: 'PHONE',
                confirmedAt: instantOf('2026-12-18', '09:30'),
                note: 'agreed',
                expectedVersion: 3,
                commandId: 'cmd',
            },
        });
    });
});

describe('cancelOrderBody', () => {
    it('needs a reason, and a note for OTHER', () => {
        expect(cancelOrderBody({ reasonCode: null, note: '' }, 1, 'c')).toEqual({ ok: false, missing: 'reason' });
        expect(cancelOrderBody({ reasonCode: 'OTHER', note: '  ' }, 1, 'c')).toEqual({ ok: false, missing: 'note' });
    });

    it('sends the reason, the note when typed, the version and the command', () => {
        expect(cancelOrderBody({ reasonCode: 'DUPLICATE', note: '' }, 2, 'cmd')).toEqual({
            ok: true,
            body: { reasonCode: 'DUPLICATE', expectedVersion: 2, commandId: 'cmd' },
        });
        expect(cancelOrderBody({ reasonCode: 'OTHER', note: ' wrong account ' }, 2, 'cmd')).toEqual({
            ok: true,
            body: { reasonCode: 'OTHER', note: 'wrong account', expectedVersion: 2, commandId: 'cmd' },
        });
    });
});

describe('orderEventDetailKey', () => {
    it('names the channel of a confirmation and the reason of a cancellation', () => {
        expect(orderEventDetailKey({ kind: 'CONFIRMED', channel: 'EMAIL', reasonCode: null })).toBe('crm.orders.channel.EMAIL');
        expect(orderEventDetailKey({ kind: 'CANCELLED', channel: null, reasonCode: 'PRICE_ERROR' })).toBe(
            'crm.orders.cancelReason.PRICE_ERROR',
        );
    });

    it('names nothing for an event that carries no reason', () => {
        expect(orderEventDetailKey({ kind: 'CREATED', channel: null, reasonCode: null })).toBeNull();
        expect(orderEventDetailKey({ kind: 'CONFIRMED', channel: null, reasonCode: null })).toBeNull();
    });
});

describe('the order policy settings', () => {
    const settings = { orderPolicy: 'DIRECT' as const, version: 4, openOrders: 2 };

    it('turns the server view into the route answer', () => {
        expect(orderSettingsOf({ ...settings, updatedAt: new Date('2026-12-01T00:00:00.000Z') })).toEqual({
            ...settings,
            updatedAt: '2026-12-01T00:00:00.000Z',
        });
        expect(orderSettingsOf({ ...settings, updatedAt: '2026-12-02T00:00:00.000Z' }).updatedAt).toBe('2026-12-02T00:00:00.000Z');
    });

    it('sends nothing for no change, and nothing until the open orders are reviewed', () => {
        expect(orderSettingsBody({ orderPolicy: 'DIRECT', reviewed: true }, settings)).toEqual({ ok: false, missing: 'nothing' });
        expect(orderSettingsBody({ orderPolicy: 'ORDER_REQUIRED', reviewed: false }, settings)).toEqual({
            ok: false,
            missing: 'review',
        });
    });

    it('names the version and the open orders the page showed', () => {
        expect(orderSettingsBody({ orderPolicy: 'ORDER_REQUIRED', reviewed: true }, settings)).toEqual({
            ok: true,
            body: { orderPolicy: 'ORDER_REQUIRED', expectedVersion: 4, reviewedOpenOrders: 2 },
        });
    });
});
