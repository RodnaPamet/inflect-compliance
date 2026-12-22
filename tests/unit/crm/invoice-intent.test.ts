/**
 * CRM's finance queue (Inflect Business P06.3b): the vocabularies, the key
 * and the routes. The queue itself (eligibility, one intent per revision,
 * holds, releases and the database's own refusals) is proved against the
 * database in `tests/integration/crm-invoice-intents.test.ts`; this file
 * proves:
 *
 *   • the statuses and hold reasons are the database's enum and CHECK;
 *   • `crm.finance_review` is OWNER and ADMIN by default and no other role,
 *     and a key never counts as a finance reviewer;
 *   • the routes ask their keys before the usecase, take a hold's command id
 *     from the body or the header, answer 201 or 200 for a replay, and refuse
 *     a body naming an amount, a digest, a status or a workspace.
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
jest.mock('@/app-layer/usecases/crm/invoice-intents', () => {
    const actual = jest.requireActual('@/app-layer/usecases/crm/invoice-intents');
    const record = (fn: string, result: (args: unknown[]) => unknown) =>
        jest.fn(async (...args: unknown[]) => {
            calls.push({ fn, args });
            return result(args);
        });
    return {
        ...actual,
        offerCrmInvoiceIntents: record('offer', () => ({ rows: [] })),
        listCrmInvoiceIntents: record('list', () => ({ items: [], nextCursor: null })),
        getCrmInvoiceIntent: record('get', () => ({ intent: { id: 'intent-1' } })),
        holdCrmInvoiceIntent: record('hold', (args) => ({ intent: { id: 'intent-1' }, event: {}, replayed: (args[2] as { commandId: string }).commandId === 'seen-before-1' })),
        releaseCrmInvoiceIntent: record('release', (args) => ({ intent: { id: 'intent-1' }, event: {}, replayed: (args[2] as { commandId: string }).commandId === 'seen-before-1' })),
    };
});

import { NextRequest } from 'next/server';
import { CrmInvoiceIntentEventKind, CrmInvoiceIntentStatus } from '@prisma/client';
import { getPermissionsForRole } from '@/lib/permissions';
import { isCrmFinanceReviewer } from '@/app-layer/usecases/crm/policy';
import { CRM_INVOICE_ERP_HOLD_REASON, CRM_INVOICE_INTENT_HOLD_REASONS, CRM_INVOICE_INTENT_STATUSES } from '@/app-layer/usecases/crm/invoice-intents';
import {
    CRM_INVOICE_INTENT_HOLD_REASON_VALUES,
    CRM_INVOICE_INTENT_STATUS_VALUES,
} from '@/app-layer/schemas/crm/invoice-intent.schemas';
import * as intents from '@/app/api/t/[tenantSlug]/crm/finance/intents/route';
import * as intent from '@/app/api/t/[tenantSlug]/crm/finance/intents/[intentId]/route';
import * as hold from '@/app/api/t/[tenantSlug]/crm/finance/intents/[intentId]/hold/route';
import * as release from '@/app/api/t/[tenantSlug]/crm/finance/intents/[intentId]/release/route';
import { makeRequestContext } from '../../helpers/make-context';

const MIGRATION = readFileSync(
    join(process.cwd(), 'prisma/migrations/20261214040000_crm_invoice_intents/migration.sql'),
    'utf8',
);

// The CHECKs in force, since ERP's answer added the hold CRM records itself.
const ERP_MIGRATION = readFileSync(
    join(process.cwd(), 'prisma/migrations/20261225120000_crm_invoice_issued_by_erp/migration.sql'),
    'utf8',
);

describe('the closed vocabularies', () => {
    it('the statuses are the database enum, in the schema and the usecase alike', () => {
        expect([...CRM_INVOICE_INTENT_STATUS_VALUES].sort()).toEqual(Object.values(CrmInvoiceIntentStatus).sort());
        expect([...CRM_INVOICE_INTENT_STATUSES].sort()).toEqual(Object.values(CrmInvoiceIntentStatus).sort());
        expect(Object.values(CrmInvoiceIntentEventKind).sort()).toEqual(
            ['HANDED_OFF', 'HELD', 'ISSUE_STARTED', 'LINKED', 'OFFERED', 'RELEASED', 'REVIEW_OPENED', 'REVIEW_RESOLVED'],
        );
    });

    it('the hold reasons are the CHECK’s list, in the schema and the usecase alike', () => {
        const shape = /"holdReasonCode" IN \(([^)]*)\)/.exec(MIGRATION);
        expect(shape).not.toBeNull();
        const listed = shape![1].split(',').map((s) => s.trim().replace(/'/g, ''));
        expect([...CRM_INVOICE_INTENT_HOLD_REASON_VALUES]).toEqual(listed);
        expect([...CRM_INVOICE_INTENT_HOLD_REASONS]).toEqual(listed);
        const event = /"reasonCode" IN \(([^)]*)\)/.exec(MIGRATION);
        expect(event![1].split(',').map((s) => s.trim().replace(/'/g, ''))).toEqual(listed);
    });

    it('CRM’s own hold reason is in the CHECKs in force and in no request', () => {
        for (const column of ['holdReasonCode', 'reasonCode']) {
            const list = new RegExp(`"${column}" IN \\(([^)]*)\\)`).exec(ERP_MIGRATION);
            expect(list![1].split(',').map((s) => s.trim().replace(/'/g, ''))).toEqual([
                ...CRM_INVOICE_INTENT_HOLD_REASONS, CRM_INVOICE_ERP_HOLD_REASON,
            ]);
        }
        expect(CRM_INVOICE_INTENT_HOLD_REASON_VALUES as readonly string[]).not.toContain(CRM_INVOICE_ERP_HOLD_REASON);
    });
});

describe('who reviews the finance queue', () => {
    it('is OWNER and ADMIN by default, and no other built-in role', () => {
        expect(getPermissionsForRole('OWNER').crm.finance_review).toBe(true);
        expect(getPermissionsForRole('ADMIN').crm.finance_review).toBe(true);
        for (const role of ['EDITOR', 'READER', 'AUDITOR', 'AI_ADMIN'] as const) {
            expect(getPermissionsForRole(role).crm.finance_review).toBe(false);
        }
    });

    it('is a person holding the key, never a key acting for one, and never where CRM is not held', () => {
        expect(isCrmFinanceReviewer(makeRequestContext('ADMIN', { userId: 'finance', heldModules: ['CRM'] }))).toBe(true);
        expect(isCrmFinanceReviewer(makeRequestContext('ADMIN', { userId: 'finance', heldModules: ['CRM'], apiKeyId: 'key-1' }))).toBe(false);
        expect(isCrmFinanceReviewer(makeRequestContext('EDITOR', { userId: 'seller', heldModules: ['CRM'] }))).toBe(false);
    });
});

describe('the finance routes', () => {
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
    const one = { params: Promise.resolve({ tenantSlug: 'acme', intentId: 'intent-1' }) };

    beforeEach(() => {
        calls.length = 0;
        getTenantCtxMock.mockReset();
        getTenantCtxMock.mockResolvedValue(ctx());
    });

    it('lists the queue only for crm.finance_review, with its filters', async () => {
        expect((await intents.GET(json('/api/t/acme/crm/finance/intents', 'GET'), slug)).status).toBe(403);
        expect(calls).toEqual([]);
        getTenantCtxMock.mockResolvedValue(ctx({ finance_review: true }));
        const res = await intents.GET(json('/api/t/acme/crm/finance/intents?status=HELD&currency=EUR&limit=5&ignored=x', 'GET'), slug);
        expect(res.status).toBe(200);
        expect(calls[0]).toMatchObject({ fn: 'list', args: [expect.anything(), { status: 'HELD', currency: 'EUR', limit: 5 }] });
        expect((await intents.GET(json('/api/t/acme/crm/finance/intents?status=ISSUED', 'GET'), slug)).status).toBe(400);
    });

    it('offers only for crm.deals_manage, revisions only, and refuses anything else in the body', async () => {
        getTenantCtxMock.mockResolvedValue(ctx({ deals_manage: false }));
        expect((await intents.POST(json('/api/t/acme/crm/finance/intents', 'POST', { revisionIds: ['rev-1'] }), slug)).status).toBe(403);
        getTenantCtxMock.mockResolvedValue(ctx());
        const res = await intents.POST(json('/api/t/acme/crm/finance/intents', 'POST', { revisionIds: ['rev-1', 'rev-2'], documentLocale: 'en' }), slug);
        expect(res.status).toBe(200);
        expect(calls[0]).toMatchObject({ fn: 'offer', args: [expect.anything(), { revisionIds: ['rev-1', 'rev-2'], documentLocale: 'en' }] });
        for (const body of [
            { revisionIds: [] },
            { revisionIds: Array.from({ length: 21 }, (_, i) => `rev-${i}`) },
            { revisionIds: ['rev-1'], grossMinor: 1 },
            { revisionIds: ['rev-1'], contentHash: 'a'.repeat(64) },
            { revisionIds: ['rev-1'], tenantId: 'tenant-B' },
            { revisionIds: ['rev-1'], status: 'QUEUED' },
            { revisionIds: ['rev-1'], documentLocale: 'de' },
        ]) {
            expect((await intents.POST(json('/api/t/acme/crm/finance/intents', 'POST', body), slug)).status).toBe(400);
        }
        expect(calls).toHaveLength(1);
    });

    it('reads one entry for any CRM reader (the usecase narrows it)', async () => {
        const res = await intent.GET(json('/api/t/acme/crm/finance/intents/intent-1', 'GET'), one);
        expect(res.status).toBe(200);
        expect(calls[0]).toMatchObject({ fn: 'get', args: [expect.anything(), 'intent-1'] });
        getTenantCtxMock.mockResolvedValue(ctx({ view: false }));
        expect((await intent.GET(json('/api/t/acme/crm/finance/intents/intent-1', 'GET'), one)).status).toBe(403);
    });

    it('holds with the command from the body or the header, 201 then 200 for a replay', async () => {
        const url = '/api/t/acme/crm/finance/intents/intent-1/hold';
        const first = await hold.POST(json(url, 'POST', { reasonCode: 'PRICE_ERROR', expectedVersion: 1, commandId: 'command-1' }), one);
        expect(first.status).toBe(201);
        expect(calls[0]).toMatchObject({ fn: 'hold', args: [expect.anything(), 'intent-1', { reasonCode: 'PRICE_ERROR', expectedVersion: 1, commandId: 'command-1' }] });
        const replay = await hold.POST(json(url, 'POST', { reasonCode: 'PRICE_ERROR', expectedVersion: 1 }, { 'idempotency-key': 'seen-before-1' }), one);
        expect(replay.status).toBe(200);
        expect((await hold.POST(json(url, 'POST', { reasonCode: 'PRICE_ERROR', expectedVersion: 1 }), one)).status).toBe(400);
        for (const extra of [{ status: 'HELD' }, { version: 2 }, { intentNote: 'x' }, { tenantId: 'tenant-B' }]) {
            expect((await hold.POST(json(url, 'POST', { reasonCode: 'PRICE_ERROR', expectedVersion: 1, commandId: 'command-2', ...extra }), one)).status).toBe(400);
        }
        expect((await hold.POST(json(url, 'POST', { reasonCode: 'WRONG', expectedVersion: 1, commandId: 'command-3' }), one)).status).toBe(400);
        expect(calls).toHaveLength(2);
    });

    it('releases only for crm.finance_review', async () => {
        const url = '/api/t/acme/crm/finance/intents/intent-1/release';
        expect((await release.POST(json(url, 'POST', { expectedVersion: 2, commandId: 'command-1' }), one)).status).toBe(403);
        expect(calls).toEqual([]);
        getTenantCtxMock.mockResolvedValue(ctx({ finance_review: true }));
        const res = await release.POST(json(url, 'POST', { expectedVersion: 2 }, { 'idempotency-key': 'command-9' }), one);
        expect(res.status).toBe(201);
        expect(calls[0]).toMatchObject({ fn: 'release', args: [expect.anything(), 'intent-1', { expectedVersion: 2, commandId: 'command-9' }] });
        expect((await release.POST(json(url, 'POST', { expectedVersion: 2, commandId: 'command-1', reasonCode: 'OTHER' }), one)).status).toBe(400);
    });
});
