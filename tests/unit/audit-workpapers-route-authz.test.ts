/**
 * #6034 — `GET /api/t/:slug/audits/workpapers` and `…/workpapers/:workpaperId`,
 * the workpapers page's two reads.
 *
 * The usecase's own gate and its tenant scoping are covered in
 * `tests/integration/audit-workpaper.test.ts`. This file proves the ROUTES:
 *
 *   • gated on `audits.manage` OR `audits.workpaper_view`: OWNER, ADMIN and
 *     AUDITOR (owner decision 2026-11-29) reach the usecase; EDITOR and READER
 *     are refused with a 403 BEFORE it, and the refusal writes an
 *     `AUTHZ_DENIED` row (an `assertCan*` refusal would write nothing);
 *   • a custom role holding the view key alone is admitted, and one holding
 *     neither key is refused;
 *   • the list's query is validated: an unknown filter is a 400, never passed
 *     through to the read.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const getTenantCtxMock = jest.fn<any, [unknown, unknown]>();
jest.mock('@/app-layer/context', () => ({
    getTenantCtx: (params: unknown, req: unknown) => getTenantCtxMock(params, req),
}));

const auditWrites: Array<{ action?: string; details?: unknown }> = [];
jest.mock('@/lib/audit', () => ({
    ...jest.requireActual('@/lib/audit'),
    appendAuditEntryOrQueue: jest.fn(async (entry: { action?: string }) => {
        auditWrites.push(entry);
        return { recorded: 'chain' as const, auditId: 'audit-x' };
    }),
    appendAuditEntry: jest.fn(async (entry: { action?: string }) => {
        auditWrites.push(entry);
        return { id: 'audit-x', entryHash: 'hash-x', previousHash: null };
    }),
}));

const listMock = jest.fn(async (_ctx: unknown, _filters?: unknown) => ({ rows: [], truncated: false, cap: 200 }));
const detailMock = jest.fn(async (_ctx: unknown, id: string) => ({
    workpaper: { id },
    narrative: null,
    auditorAgent: null,
}));
jest.mock('@/app-layer/usecases/audit-workpaper', () => ({
    listAuditWorkpaperPage: (ctx: unknown, filters?: unknown) => listMock(ctx, filters),
    getAuditWorkpaperDetail: (ctx: unknown, id: string) => detailMock(ctx, id),
}));

import { NextRequest } from 'next/server';
import { GET as LIST } from '@/app/api/t/[tenantSlug]/audits/workpapers/route';
import { GET as DETAIL } from '@/app/api/t/[tenantSlug]/audits/workpapers/[workpaperId]/route';
import { getPermissionsForRole, type PermissionSet } from '@/lib/permissions';

type Role = 'OWNER' | 'ADMIN' | 'EDITOR' | 'READER' | 'AUDITOR';

function ctxFor(role: Role, appPermissions: PermissionSet = getPermissionsForRole(role)) {
    return {
        requestId: 'req-1',
        userId: `${role.toLowerCase()}-1`,
        tenantId: 'tenant-A',
        role,
        permissions: {
            canRead: true,
            canWrite: role === 'OWNER' || role === 'ADMIN' || role === 'EDITOR',
            canAdmin: role === 'OWNER' || role === 'ADMIN',
            canAudit: role !== 'EDITOR',
            canExport: true,
        },
        appPermissions,
    };
}

const listReq = (query = '') =>
    new NextRequest(`http://localhost/api/t/acme/audits/workpapers${query}`, { method: 'GET' });
const detailReq = () => new NextRequest('http://localhost/api/t/acme/audits/workpapers/wp-1', { method: 'GET' });
const listArgs = { params: Promise.resolve({ tenantSlug: 'acme' }) };
const detailArgs = { params: Promise.resolve({ tenantSlug: 'acme', workpaperId: 'wp-1' }) };

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const callList = (query?: string) => LIST(listReq(query), listArgs as any);
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const callDetail = () => DETAIL(detailReq(), detailArgs as any);

const deniedRows = () => auditWrites.filter((e) => e.action === 'AUTHZ_DENIED');

beforeEach(() => {
    jest.clearAllMocks();
    auditWrites.length = 0;
});

describe('who reaches the workpaper reads', () => {
    it.each(['OWNER', 'ADMIN', 'AUDITOR'] as const)('%s reaches the list and the detail', async (role) => {
        getTenantCtxMock.mockResolvedValue(ctxFor(role));
        expect((await callList()).status).toBe(200);
        expect((await callDetail()).status).toBe(200);
        expect(listMock).toHaveBeenCalledTimes(1);
        expect(detailMock).toHaveBeenCalledWith(expect.anything(), 'wp-1');
        expect(deniedRows()).toEqual([]);
    });

    it.each(['EDITOR', 'READER'] as const)(
        '%s is refused both with a 403 and an AUTHZ_DENIED row, before the usecase',
        async (role) => {
            getTenantCtxMock.mockResolvedValue(ctxFor(role));
            expect((await callList()).status).toBe(403);
            expect((await callDetail()).status).toBe(403);
            expect(listMock).not.toHaveBeenCalled();
            expect(detailMock).not.toHaveBeenCalled();
            expect(deniedRows()).toHaveLength(2);
        },
    );

    it('a custom role holding audits.workpaper_view alone is admitted; holding neither key is refused', async () => {
        const reader = getPermissionsForRole('READER');
        getTenantCtxMock.mockResolvedValue(
            ctxFor('READER', { ...reader, audits: { ...reader.audits, manage: false, workpaper_view: true } }),
        );
        expect((await callList()).status).toBe(200);

        const owner = getPermissionsForRole('OWNER');
        getTenantCtxMock.mockResolvedValue(
            ctxFor('OWNER', { ...owner, audits: { ...owner.audits, manage: false, workpaper_view: false } }),
        );
        expect((await callDetail()).status).toBe(403);
        expect(deniedRows()).toHaveLength(1);
    });
});

describe('the list query', () => {
    it('passes the known filters through', async () => {
        getTenantCtxMock.mockResolvedValue(ctxFor('AUDITOR'));
        expect((await callList('?periodLabel=2026-11&procedureId=leaver-timeliness')).status).toBe(200);
        expect(listMock.mock.calls[0][1]).toEqual({ periodLabel: '2026-11', procedureId: 'leaver-timeliness' });
    });

    it('refuses an unknown filter with a 400 and does not read', async () => {
        getTenantCtxMock.mockResolvedValue(ctxFor('AUDITOR'));
        expect((await callList('?tenantId=other')).status).toBe(400);
        expect(listMock).not.toHaveBeenCalled();
    });
});
