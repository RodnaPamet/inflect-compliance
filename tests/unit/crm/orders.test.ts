/**
 * CRM's sales orders and order policy (Inflect Business P10.1a): the
 * vocabularies, the pure helpers and the routes. The orders themselves
 * (opening, confirming, cancelling, the policy, both finance paths and the
 * database's own refusals) are proved against the database in
 * `tests/integration/crm-orders.test.ts`; this file proves:
 *
 *   • the statuses, policies, channels and cancel reasons are the database's
 *     enums and CHECKs, in the schema and the usecases alike;
 *   • an order's reference reads `SO-0001`, and a database refusal of an
 *     intent insert is read back as the order exclusion it names;
 *   • the routes ask their keys before the usecase, take a command id from
 *     the body or the header, answer 201 or 200 for a replay, and refuse a
 *     body naming an amount, a line, a status or a workspace.
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import { strictMock } from '../../helpers/strict-mock';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const getTenantCtxMock = jest.fn<any, [unknown, unknown]>();
jest.mock('@/app-layer/context', () => ({
    getTenantCtx: (params: unknown, req: unknown) => getTenantCtxMock(params, req),
}));
jest.mock('@/lib/audit', () =>
    strictMock('@/lib/audit', jest.requireActual('@/lib/audit'), {
        appendAuditEntryOrQueue: jest.fn(async () => ({ recorded: 'chain' as const, auditId: 'audit-x' })),
        appendAuditEntry: jest.fn(async () => ({ id: 'audit-x', entryHash: 'hash-x', previousHash: null })),
    }),
);

const calls: Array<{ fn: string; args: unknown[] }> = [];
jest.mock('@/app-layer/usecases/crm/orders', () => {
    const actual = jest.requireActual('@/app-layer/usecases/crm/orders');
    const record = (fn: string, result: (args: unknown[]) => unknown) =>
        jest.fn(async (...args: unknown[]) => {
            calls.push({ fn, args });
            return result(args);
        });
    const replayedFor = (args: unknown[]) => (args[2] as { commandId: string }).commandId === 'seen-before-1';
    return {
        ...actual,
        listCrmSalesOrders: record('list', () => ({ items: [], nextCursor: null })),
        createCrmSalesOrder: record('create', (args) => {
            const key = (args[1] as { createKey?: string }).createKey;
            if (key === 'existing-1') return { outcome: 'EXISTING', order: { order: { id: 'order-1' } }, replayed: false, refusal: null };
            if (key === 'refused-1') return { outcome: 'REFUSED', order: null, replayed: false, refusal: { code: 'NOT_ACCEPTED', message: 'x' } };
            return { outcome: 'CREATED', order: { order: { id: 'order-1' } }, replayed: key === 'seen-before-1', refusal: null };
        }),
        getCrmSalesOrder: record('get', () => ({ order: { id: 'order-1' } })),
        confirmCrmSalesOrder: record('confirm', (args) => ({ order: { order: { id: 'order-1' } }, event: {}, replayed: replayedFor(args) })),
        cancelCrmSalesOrder: record('cancel', (args) => ({ order: { order: { id: 'order-1' } }, event: {}, replayed: replayedFor(args) })),
        getCrmOrderSettings: record('settings', () => ({ orderPolicy: 'DIRECT', version: 1, openOrders: 0 })),
        updateCrmOrderSettings: record('updateSettings', () => ({ orderPolicy: 'ORDER_REQUIRED', version: 2, openOrders: 0 })),
    };
});

import { NextRequest } from 'next/server';
import { CrmOrderPolicy, CrmSalesOrderEventKind, CrmSalesOrderStatus } from '@prisma/client';
import {
    CRM_CONFIRMED_ORDER_STATUSES,
    CRM_LIVE_ORDER_STATUSES,
    CRM_OPEN_ORDER_STATUSES,
    CRM_ORDER_EXCLUSIONS,
    CRM_ORDER_POLICIES,
    ORDER_EXCLUSION_MESSAGE,
    orderExclusionOfDbError,
    salesOrderReference,
} from '@/app-layer/usecases/crm/order-policy';
import {
    CRM_ORDER_CANCEL_REASONS,
    CRM_ORDER_CONFIRMATION_CHANNELS,
    CRM_SALES_ORDER_STATUSES,
} from '@/app-layer/usecases/crm/orders';
import {
    CRM_ORDER_CANCEL_REASON_VALUES,
    CRM_ORDER_CONFIRMATION_CHANNEL_VALUES,
    CRM_ORDER_POLICY_VALUES,
    CRM_SALES_ORDER_STATUS_VALUES,
} from '@/app-layer/schemas/crm/order.schemas';
import { getPermissionsForRole } from '@/lib/permissions';
import * as orders from '@/app/api/t/[tenantSlug]/crm/orders/route';
import * as order from '@/app/api/t/[tenantSlug]/crm/orders/[orderId]/route';
import * as confirm from '@/app/api/t/[tenantSlug]/crm/orders/[orderId]/confirm/route';
import * as cancel from '@/app/api/t/[tenantSlug]/crm/orders/[orderId]/cancel/route';
import * as settings from '@/app/api/t/[tenantSlug]/admin/crm/order-settings/route';

const MIGRATION = readFileSync(
    join(process.cwd(), 'prisma/migrations/20261219100100_crm_sales_orders/migration.sql'),
    'utf8',
);

/** The values a CHECK lists after `"<column>" IN (`. */
function checkList(column: string): string[] {
    const shape = new RegExp(`"${column}" IN \\(([^)]*)\\)`).exec(MIGRATION);
    expect(shape).not.toBeNull();
    return shape![1].split(',').map((s) => s.trim().replace(/'/g, ''));
}

describe('the closed vocabularies', () => {
    it('the statuses and policies are the database enums, in the schema and the usecases alike', () => {
        const statuses = Object.values(CrmSalesOrderStatus).sort();
        expect([...CRM_SALES_ORDER_STATUS_VALUES].sort()).toEqual(statuses);
        expect([...CRM_SALES_ORDER_STATUSES].sort()).toEqual(statuses);
        const policies = Object.values(CrmOrderPolicy).sort();
        expect([...CRM_ORDER_POLICY_VALUES].sort()).toEqual(policies);
        expect([...CRM_ORDER_POLICIES].sort()).toEqual(policies);
        expect(Object.values(CrmSalesOrderEventKind).sort()).toEqual(['CANCELLED', 'CONFIRMED', 'CREATED', 'FULFILMENT']);
    });

    it('the status groups are the subsets the database and the usecases read', () => {
        expect([...CRM_LIVE_ORDER_STATUSES].sort()).toEqual(
            Object.values(CrmSalesOrderStatus).filter((s) => s !== 'CANCELLED').sort(),
        );
        expect([...CRM_CONFIRMED_ORDER_STATUSES]).toEqual(['CONFIRMED', 'PARTIALLY_FULFILLED', 'FULFILLED']);
        expect([...CRM_OPEN_ORDER_STATUSES]).toEqual(['DRAFT', 'CONFIRMED', 'PARTIALLY_FULFILLED']);
        // The partial unique keeps one order per revision that is not cancelled.
        const live = /CREATE UNIQUE INDEX "CrmSalesOrder_live_revision_key"\s+ON "CrmSalesOrder"\("tenantId", "revisionId"\) WHERE ([^;]*);/.exec(MIGRATION);
        expect(live).not.toBeNull();
        expect(live![1]).toBe(`"status" <> 'CANCELLED'`);
    });

    it('the channels and cancel reasons are the CHECKs’ lists, in the schema and the usecase alike', () => {
        const channels = checkList('confirmationChannel');
        expect([...CRM_ORDER_CONFIRMATION_CHANNEL_VALUES]).toEqual(channels);
        expect([...CRM_ORDER_CONFIRMATION_CHANNELS]).toEqual(channels);
        expect(checkList('channel')).toEqual(channels);
        const reasons = checkList('cancelReasonCode');
        expect([...CRM_ORDER_CANCEL_REASON_VALUES]).toEqual(reasons);
        expect([...CRM_ORDER_CANCEL_REASONS]).toEqual(reasons);
        expect(checkList('reasonCode')).toEqual(reasons);
    });
});

describe('the order helpers', () => {
    it('numbers an order SO-0001, keeping a longer number whole', () => {
        expect(salesOrderReference(1)).toBe('SO-0001');
        expect(salesOrderReference(42)).toBe('SO-0042');
        expect(salesOrderReference(12345)).toBe('SO-12345');
    });

    it('reads the database’s refusal of an intent insert back as the exclusion it names, and nothing else as one', () => {
        expect(orderExclusionOfDbError(new Error('CRM_INVOICE_INTENT_ORDER_REQUIRED: the workspace requires an order'))).toBe('ORDER_REQUIRED');
        expect(orderExclusionOfDbError(new Error('CRM_INVOICE_INTENT_ORDER_NOT_CONFIRMED'))).toBe('ORDER_NOT_CONFIRMED');
        expect(orderExclusionOfDbError('CRM_INVOICE_INTENT_ORDER_CANCELLED')).toBe('ORDER_CANCELLED');
        expect(orderExclusionOfDbError(new Error('CRM_INVOICE_INTENT_NOT_ACCEPTED'))).toBeNull();
        expect(orderExclusionOfDbError(null)).toBeNull();
        expect(orderExclusionOfDbError({ message: 'CRM_INVOICE_INTENT_ORDER_REQUIRED' })).toBeNull();
    });

    it('says every exclusion in a sentence of its own', () => {
        for (const code of CRM_ORDER_EXCLUSIONS) {
            expect(ORDER_EXCLUSION_MESSAGE[code].length).toBeGreaterThan(20);
            expect(orderExclusionOfDbError(`CRM_INVOICE_INTENT_${code}`)).toBe(code);
        }
        expect(new Set(Object.values(ORDER_EXCLUSION_MESSAGE)).size).toBe(CRM_ORDER_EXCLUSIONS.length);
    });
});

describe('the order routes', () => {
    function ctx(over: Record<string, boolean> = {}) {
        const base = getPermissionsForRole('EDITOR');
        return {
            requestId: 'req-1',
            userId: 'user-1',
            tenantId: 'tenant-A',
            tenantSlug: 'acme',
            role: 'EDITOR',
            permissions: { canRead: true, canWrite: true, canAdmin: false, canAudit: false, canExport: false },
            appPermissions: { ...base, crm: { ...base.crm, ...over } },
            heldModules: ['CRM'],
        };
    }
    const json = (url: string, method: string, body?: unknown, headers: Record<string, string> = {}) =>
        new NextRequest(`http://localhost${url}`, {
            method,
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
            headers: { 'content-type': 'application/json', ...headers },
        });
    const slug = { params: Promise.resolve({ tenantSlug: 'acme' }) };
    const one = { params: Promise.resolve({ tenantSlug: 'acme', orderId: 'order-1' }) };

    beforeEach(() => {
        calls.length = 0;
        getTenantCtxMock.mockReset();
        getTenantCtxMock.mockResolvedValue(ctx());
    });

    it('lists the orders for a CRM reader, with its filters', async () => {
        const res = await orders.GET(json('/api/t/acme/crm/orders?status=CONFIRMED&dealId=deal-1&limit=5&ignored=x', 'GET'), slug);
        expect(res.status).toBe(200);
        expect(calls[0]).toMatchObject({ fn: 'list', args: [expect.anything(), { status: 'CONFIRMED', dealId: 'deal-1', limit: 5 }] });
        expect((await orders.GET(json('/api/t/acme/crm/orders?status=SHIPPED', 'GET'), slug)).status).toBe(400);
        getTenantCtxMock.mockResolvedValue(ctx({ view: false }));
        expect((await orders.GET(json('/api/t/acme/crm/orders', 'GET'), slug)).status).toBe(403);
        expect(calls).toHaveLength(1);
    });

    it('opens only for crm.deals_manage, a revision only, and answers 201, 200 or 200 by outcome', async () => {
        const url = '/api/t/acme/crm/orders';
        getTenantCtxMock.mockResolvedValue(ctx({ deals_manage: false }));
        expect((await orders.POST(json(url, 'POST', { revisionId: 'rev-1' }), slug)).status).toBe(403);
        expect(calls).toEqual([]);
        getTenantCtxMock.mockResolvedValue(ctx());
        const created = await orders.POST(json(url, 'POST', { revisionId: 'rev-1', customerReference: 'PO-77', createKey: 'key-1' }), slug);
        expect(created.status).toBe(201);
        expect(calls[0]).toMatchObject({ fn: 'create', args: [expect.anything(), { revisionId: 'rev-1', customerReference: 'PO-77', createKey: 'key-1' }] });
        const replay = await orders.POST(json(url, 'POST', { revisionId: 'rev-1' }, { 'idempotency-key': 'seen-before-1' }), slug);
        expect(replay.status).toBe(200);
        expect(calls[1]).toMatchObject({ args: [expect.anything(), { revisionId: 'rev-1', createKey: 'seen-before-1' }] });
        expect((await orders.POST(json(url, 'POST', { revisionId: 'rev-1', createKey: 'existing-1' }), slug)).status).toBe(200);
        expect((await orders.POST(json(url, 'POST', { revisionId: 'rev-1', createKey: 'refused-1' }), slug)).status).toBe(200);
        for (const body of [
            {},
            { revisionId: '' },
            { revisionId: 'rev-1', grossMinor: 100 },
            { revisionId: 'rev-1', lines: [] },
            { revisionId: 'rev-1', status: 'CONFIRMED' },
            { revisionId: 'rev-1', tenantId: 'tenant-B' },
            { revisionId: 'rev-1', orderNumber: 7 },
        ]) {
            expect((await orders.POST(json(url, 'POST', body), slug)).status).toBe(400);
        }
        expect(calls).toHaveLength(4);
    });

    it('reads one order for any CRM reader (the usecase narrows it)', async () => {
        const res = await order.GET(json('/api/t/acme/crm/orders/order-1', 'GET'), one);
        expect(res.status).toBe(200);
        expect(calls[0]).toMatchObject({ fn: 'get', args: [expect.anything(), 'order-1'] });
        getTenantCtxMock.mockResolvedValue(ctx({ view: false }));
        expect((await order.GET(json('/api/t/acme/crm/orders/order-1', 'GET'), one)).status).toBe(403);
    });

    it('confirms with the command from the body or the header, 201 then 200 for a replay', async () => {
        const url = '/api/t/acme/crm/orders/order-1/confirm';
        const step = { channel: 'EMAIL', confirmedAt: '2026-12-18T10:00:00.000Z', expectedVersion: 1 };
        const first = await confirm.POST(json(url, 'POST', { ...step, commandId: 'command-1' }), one);
        expect(first.status).toBe(201);
        expect(calls[0]).toMatchObject({ fn: 'confirm', args: [expect.anything(), 'order-1', { ...step, commandId: 'command-1' }] });
        expect((await confirm.POST(json(url, 'POST', step, { 'idempotency-key': 'seen-before-1' }), one)).status).toBe(200);
        expect((await confirm.POST(json(url, 'POST', step), one)).status).toBe(400);
        for (const extra of [{ status: 'CONFIRMED' }, { version: 2 }, { orderNote: 'x' }, { tenantId: 'tenant-B' }, { channel: 'FAX' }]) {
            expect((await confirm.POST(json(url, 'POST', { ...step, commandId: 'command-2', ...extra }), one)).status).toBe(400);
        }
        getTenantCtxMock.mockResolvedValue(ctx({ deals_manage: false }));
        expect((await confirm.POST(json(url, 'POST', { ...step, commandId: 'command-3' }), one)).status).toBe(403);
        expect(calls).toHaveLength(2);
    });

    it('cancels with a closed reason and a command, 201 then 200 for a replay', async () => {
        const url = '/api/t/acme/crm/orders/order-1/cancel';
        const step = { reasonCode: 'CUSTOMER_REQUEST', expectedVersion: 2 };
        expect((await cancel.POST(json(url, 'POST', step, { 'idempotency-key': 'command-9' }), one)).status).toBe(201);
        expect(calls[0]).toMatchObject({ fn: 'cancel', args: [expect.anything(), 'order-1', { ...step, commandId: 'command-9' }] });
        expect((await cancel.POST(json(url, 'POST', { ...step, commandId: 'seen-before-1' }), one)).status).toBe(200);
        expect((await cancel.POST(json(url, 'POST', step), one)).status).toBe(400);
        for (const body of [
            { ...step, commandId: 'command-2', reasonCode: 'BORED' },
            { ...step, commandId: 'command-2', status: 'CANCELLED' },
            { reasonCode: 'OTHER', commandId: 'command-2' },
        ]) {
            expect((await cancel.POST(json(url, 'POST', body), one)).status).toBe(400);
        }
        expect(calls).toHaveLength(2);
    });

    it('reads and changes the order policy only for crm.team_manage, naming the version and the open orders reviewed', async () => {
        const url = '/api/t/acme/admin/crm/order-settings';
        expect((await settings.GET(json(url, 'GET'), slug)).status).toBe(403);
        expect((await settings.PUT(json(url, 'PUT', { orderPolicy: 'ORDER_REQUIRED', expectedVersion: 1, reviewedOpenOrders: 0 }), slug)).status).toBe(403);
        expect(calls).toEqual([]);
        getTenantCtxMock.mockResolvedValue(ctx({ team_manage: true }));
        expect((await settings.GET(json(url, 'GET'), slug)).status).toBe(200);
        const res = await settings.PUT(json(url, 'PUT', { orderPolicy: 'ORDER_REQUIRED', expectedVersion: 1, reviewedOpenOrders: 3 }), slug);
        expect(res.status).toBe(200);
        expect(calls[1]).toMatchObject({
            fn: 'updateSettings',
            args: [expect.anything(), { orderPolicy: 'ORDER_REQUIRED', expectedVersion: 1, reviewedOpenOrders: 3 }],
        });
        for (const body of [
            { orderPolicy: 'ALWAYS', expectedVersion: 1, reviewedOpenOrders: 0 },
            { orderPolicy: 'DIRECT', expectedVersion: 1 },
            { orderPolicy: 'DIRECT', reviewedOpenOrders: 0 },
            { orderPolicy: 'DIRECT', expectedVersion: 1, reviewedOpenOrders: -1 },
            { orderPolicy: 'DIRECT', expectedVersion: 1, reviewedOpenOrders: 0, tenantId: 'tenant-B' },
        ]) {
            expect((await settings.PUT(json(url, 'PUT', body), slug)).status).toBe(400);
        }
        expect(calls).toHaveLength(2);
    });
});
