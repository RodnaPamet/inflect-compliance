/**
 * CRM's mailbox and calendar connection routes (Inflect Business P08.1): each
 * asks `crm.team_manage` before the usecase, answers 201 for a new
 * connection, and refuses a body naming a token, a scope list, a sync result
 * or a workspace. The usecases themselves are proved against the database in
 * `tests/integration/crm-channel-connections.test.ts`.
 */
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
const record = (fn: string, result: (args: unknown[]) => unknown) =>
    jest.fn(async (...args: unknown[]) => {
        calls.push({ fn, args });
        return result(args);
    });
jest.mock('@/app-layer/usecases/crm/channel-connections', () => ({
    ...jest.requireActual('@/app-layer/usecases/crm/channel-connections'),
    listCrmChannelConnections: record('list', () => ({ connections: [], truncated: false })),
    getCrmChannelConnection: record('get', () => ({ id: 'conn-1' })),
    createCrmChannelConnection: record('create', () => ({ id: 'conn-1' })),
    updateCrmChannelConnection: record('update', () => ({ connection: { id: 'conn-1' }, providerNarrowed: null })),
    revokeCrmChannelConnection: record('revoke', () => ({ connection: { id: 'conn-1' }, providerRevoked: true })),
    checkCrmChannelConnection: record('check', () => ({ id: 'conn-1' })),
}));

import { NextRequest } from 'next/server';
import { CrmChannelKind, CrmChannelProvider } from '@prisma/client';
import { getPermissionsForRole } from '@/lib/permissions';
import { CRM_CHANNEL_KIND_VALUES, CRM_CHANNEL_PROVIDER_VALUES } from '@/app-layer/schemas/crm/channel.schemas';
import { CRM_CHANNEL_KINDS, CRM_CHANNEL_PROVIDERS } from '@/lib/crm/channels/contract';
import * as connections from '@/app/api/t/[tenantSlug]/admin/crm/channels/route';
import * as connection from '@/app/api/t/[tenantSlug]/admin/crm/channels/[connectionId]/route';
import * as revoke from '@/app/api/t/[tenantSlug]/admin/crm/channels/[connectionId]/revoke/route';
import * as check from '@/app/api/t/[tenantSlug]/admin/crm/channels/[connectionId]/check/route';

function ctx(over: Record<string, boolean> = {}) {
    const base = getPermissionsForRole('ADMIN');
    return {
        requestId: 'req-1',
        userId: 'user-1',
        tenantId: 'tenant-A',
        tenantSlug: 'acme',
        role: 'ADMIN',
        permissions: { canRead: true, canWrite: true, canAdmin: true, canAudit: false, canExport: false },
        appPermissions: { ...base, crm: { ...base.crm, team_manage: true, ...over } },
        heldModules: ['CRM'],
    };
}
const json = (url: string, method: string, body?: unknown) =>
    new NextRequest(`http://localhost${url}`, {
        method,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        headers: { 'content-type': 'application/json' },
    });
const slug = { params: Promise.resolve({ tenantSlug: 'acme' }) };
const one = { params: Promise.resolve({ tenantSlug: 'acme', connectionId: 'conn-1' }) };
const base = '/api/t/acme/admin/crm/channels';
const mailbox = { kind: 'MAILBOX', provider: 'SYNTHETIC', connectionLabel: 'Sales desk', channelAddress: 'sales@example.test' };

beforeEach(() => {
    calls.length = 0;
    getTenantCtxMock.mockReset();
    getTenantCtxMock.mockResolvedValue(ctx());
});

describe('the request values', () => {
    it('are the enums', () => {
        expect([...CRM_CHANNEL_KIND_VALUES].sort()).toEqual(Object.values(CrmChannelKind).sort());
        expect([...CRM_CHANNEL_PROVIDER_VALUES].sort()).toEqual(Object.values(CrmChannelProvider).sort());
        expect([...CRM_CHANNEL_KINDS]).toEqual([...CRM_CHANNEL_KIND_VALUES]);
        expect([...CRM_CHANNEL_PROVIDERS]).toEqual([...CRM_CHANNEL_PROVIDER_VALUES]);
    });
});

describe('the connection routes', () => {
    it('ask crm.team_manage before any usecase', async () => {
        getTenantCtxMock.mockResolvedValue(ctx({ team_manage: false }));
        expect((await connections.GET(json(base, 'GET'), slug)).status).toBe(403);
        expect((await connections.POST(json(base, 'POST', mailbox), slug)).status).toBe(403);
        expect((await connection.GET(json(`${base}/conn-1`, 'GET'), one)).status).toBe(403);
        expect((await connection.PATCH(json(`${base}/conn-1`, 'PATCH', { expectedVersion: 1 }), one)).status).toBe(403);
        expect((await revoke.POST(json(`${base}/conn-1/revoke`, 'POST', { expectedVersion: 1 }), one)).status).toBe(403);
        expect((await check.POST(json(`${base}/conn-1/check`, 'POST'), one)).status).toBe(403);
        expect(calls).toEqual([]);
    });

    it('list, read and create, refusing a token, scopes or a workspace in the body', async () => {
        expect((await connections.GET(json(`${base}?kind=CALENDAR&includeRevoked=true&x=1`, 'GET'), slug)).status).toBe(200);
        expect(calls[0]).toMatchObject({ fn: 'list', args: [expect.anything(), { kind: 'CALENDAR', includeRevoked: true }] });
        expect((await connections.GET(json(`${base}?kind=INBOX`, 'GET'), slug)).status).toBe(400);
        const created = await connections.POST(json(base, 'POST', mailbox), slug);
        expect(created.status).toBe(201);
        expect(calls[1]).toMatchObject({ fn: 'create', args: [expect.anything(), mailbox] });
        for (const body of [
            { ...mailbox, kind: 'INBOX' },
            { ...mailbox, provider: 'GMAIL' },
            { ...mailbox, grantToken: 'secret' },
            { ...mailbox, scopes: ['MAIL_CONTENT'] },
            { ...mailbox, content: true },
            { ...mailbox, tenantId: 'tenant-B' },
            { kind: 'MAILBOX', provider: 'SYNTHETIC', connectionLabel: 'Sales desk' },
        ]) {
            expect((await connections.POST(json(base, 'POST', body), slug)).status).toBe(400);
        }
        expect((await connection.GET(json(`${base}/conn-1`, 'GET'), one)).status).toBe(200);
        expect(calls[2]).toMatchObject({ fn: 'get', args: [expect.anything(), 'conn-1'] });
        expect(calls).toHaveLength(3);
    });

    it('change, revoke and check a connection', async () => {
        const change = { expectedVersion: 3, content: true, reply: true, assigneeUserIds: ['u-1'], syncPaused: false, connectionLabel: 'Desk' };
        expect((await connection.PATCH(json(`${base}/conn-1`, 'PATCH', change), one)).status).toBe(200);
        expect(calls[0]).toMatchObject({ fn: 'update', args: [expect.anything(), 'conn-1', change] });
        for (const body of [
            {},
            { expectedVersion: 0 },
            { expectedVersion: 1, grantToken: 'x' },
            { expectedVersion: 1, lastSyncOutcome: 'OK' },
            { expectedVersion: 1, kind: 'CALENDAR' },
            { expectedVersion: 1, channelAddress: 'other@example.test' },
            { expectedVersion: 1, content: 'yes' },
        ]) {
            expect((await connection.PATCH(json(`${base}/conn-1`, 'PATCH', body), one)).status).toBe(400);
        }
        expect((await revoke.POST(json(`${base}/conn-1/revoke`, 'POST', { expectedVersion: 4 }), one)).status).toBe(200);
        expect(calls[1]).toMatchObject({ fn: 'revoke', args: [expect.anything(), 'conn-1', { expectedVersion: 4 }] });
        expect((await revoke.POST(json(`${base}/conn-1/revoke`, 'POST', {}), one)).status).toBe(400);
        expect((await revoke.POST(json(`${base}/conn-1/revoke`, 'POST', { expectedVersion: 4, purge: true }), one)).status).toBe(400);
        expect((await check.POST(json(`${base}/conn-1/check`, 'POST'), one)).status).toBe(200);
        expect(calls[2]).toMatchObject({ fn: 'check', args: [expect.anything(), 'conn-1'] });
        expect(calls).toHaveLength(3);
    });
});
