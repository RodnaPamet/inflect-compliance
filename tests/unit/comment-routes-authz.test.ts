/**
 * #6037 — the comment routes:
 *   GET    /api/t/:slug/comments          any of the four items' view keys
 *   POST   /api/t/:slug/comments          comments.create
 *   PATCH  /api/t/:slug/comments/:id      comments.create
 *   DELETE /api/t/:slug/comments/:id      comments.create or comments.moderate
 *
 * READER and AI_ADMIN post, edit and remove nothing: a 403 BEFORE the usecase,
 * with an `AUTHZ_DENIED` row. Every role reads. The usecase's own rules (the
 * item's view key, the author, the moderator, the thread) are proved in
 * `tests/integration/comments.test.ts`. Bodies are validated: an unknown
 * member or target type is a 400 that never reaches the usecase.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const getTenantCtxMock = jest.fn<any, [unknown, unknown]>();
jest.mock('@/app-layer/context', () => ({
    getTenantCtx: (params: unknown, req: unknown) => getTenantCtxMock(params, req),
}));

const auditWrites: Array<{ action?: string }> = [];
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

const listMock = jest.fn(async () => ({ threads: [], truncated: false, canComment: true }));
const addMock = jest.fn(async () => ({ id: 'c-1' }));
const editMock = jest.fn(async () => ({ id: 'c-1' }));
const removeMock = jest.fn(async () => ({ id: 'c-1' }));
jest.mock('@/app-layer/usecases/comments', () => ({
    listComments: () => listMock(),
    addComment: () => addMock(),
    editComment: () => editMock(),
    removeComment: () => removeMock(),
}));

import { NextRequest } from 'next/server';
import { GET, POST } from '@/app/api/t/[tenantSlug]/comments/route';
import { PATCH, DELETE } from '@/app/api/t/[tenantSlug]/comments/[id]/route';
import { getPermissionsForRole } from '@/lib/permissions';

type Role = 'OWNER' | 'ADMIN' | 'EDITOR' | 'READER' | 'AUDITOR' | 'AI_ADMIN';

function ctxFor(role: Role) {
    const canWrite = role === 'OWNER' || role === 'ADMIN' || role === 'EDITOR';
    return {
        requestId: 'req-1',
        userId: `${role.toLowerCase()}-1`,
        tenantId: 'tenant-A',
        role,
        permissions: { canRead: true, canWrite, canAdmin: role === 'OWNER' || role === 'ADMIN', canAudit: true, canExport: true },
        appPermissions: getPermissionsForRole(role),
    };
}

const listArgs = { params: Promise.resolve({ tenantSlug: 'acme' }) };
const oneArgs = { params: Promise.resolve({ tenantSlug: 'acme', id: 'c-1' }) };
const req = (path: string, method: string, body?: unknown) =>
    new NextRequest(`http://localhost/api/t/acme/${path}`, {
        method,
        ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }),
    });

const WRITES = [
    {
        name: 'POST',
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        call: () => POST(req('comments', 'POST', { targetType: 'CONTROL', targetId: 'ctl-1', body: 'Hi' }), listArgs as any),
        mock: addMock,
        ok: 201,
    },
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    { name: 'PATCH', call: () => PATCH(req('comments/c-1', 'PATCH', { body: 'Hi' }), oneArgs as any), mock: editMock, ok: 200 },
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    { name: 'DELETE', call: () => DELETE(req('comments/c-1', 'DELETE'), oneArgs as any), mock: removeMock, ok: 200 },
];

const denied = () => auditWrites.filter((e) => e.action === 'AUTHZ_DENIED');

beforeEach(() => {
    jest.clearAllMocks();
    auditWrites.length = 0;
});

describe.each(WRITES)('$name', (route) => {
    it.each(['OWNER', 'ADMIN', 'EDITOR', 'AUDITOR'] as const)('%s reaches the usecase', async (role) => {
        getTenantCtxMock.mockResolvedValue(ctxFor(role));
        expect((await route.call()).status).toBe(route.ok);
        expect(route.mock).toHaveBeenCalledTimes(1);
        expect(denied()).toEqual([]);
    });

    it.each(['READER', 'AI_ADMIN'] as const)('%s is refused with a 403 and an AUTHZ_DENIED row, before the usecase', async (role) => {
        getTenantCtxMock.mockResolvedValue(ctxFor(role));
        expect((await route.call()).status).toBe(403);
        expect(route.mock).not.toHaveBeenCalled();
        expect(denied()).toHaveLength(1);
    });
});

describe('GET', () => {
    it.each(['OWNER', 'ADMIN', 'EDITOR', 'AUDITOR', 'READER', 'AI_ADMIN'] as const)('%s reads', async (role) => {
        getTenantCtxMock.mockResolvedValue(ctxFor(role));
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const res = await GET(req('comments?targetType=FINDING&targetId=f-1', 'GET'), listArgs as any);
        expect(res.status).toBe(200);
        expect(listMock).toHaveBeenCalledTimes(1);
    });
});

describe('the requests are validated', () => {
    it('an unknown target type, an unknown member or a missing body is a 400', async () => {
        getTenantCtxMock.mockResolvedValue(ctxFor('AUDITOR'));
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        expect((await GET(req('comments?targetType=POLICY&targetId=p-1', 'GET'), listArgs as any)).status).toBe(400);
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        expect((await POST(req('comments', 'POST', { targetType: 'CONTROL', targetId: 'c', body: 'x', authorUserId: 'u-2' }), listArgs as any)).status).toBe(400);
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        expect((await PATCH(req('comments/c-1', 'PATCH', {}), oneArgs as any)).status).toBe(400);
        expect(listMock).not.toHaveBeenCalled();
        expect(addMock).not.toHaveBeenCalled();
        expect(editMock).not.toHaveBeenCalled();
    });
});
