/**
 * #6036 — the three review-track routes:
 *   POST /api/t/:slug/findings/:id/prepare
 *   POST /api/t/:slug/findings/:id/review
 *   PUT  /api/t/:slug/findings/:id/text
 *
 * Each takes `audits.fieldwork` at the route. OWNER, ADMIN, EDITOR and AUDITOR
 * reach the usecase; READER and AI_ADMIN are refused with a 403 BEFORE it, and
 * the refusal writes an `AUTHZ_DENIED` row. The usecase's own rules (state,
 * preparer, assignee, raiser) are proved in `tests/integration/finding-review.test.ts`.
 * The bodies are validated: an unknown member is a 400 and never reaches it.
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

const prepareMock = jest.fn(async (_ctx: unknown, id: string) => ({ id, reviewState: 'PREPARED' }));
const reviewMock = jest.fn(async (_ctx: unknown, id: string, _body: unknown) => ({ id, reviewState: 'REVIEWED' }));
const textMock = jest.fn(async (_ctx: unknown, id: string, _body: unknown) => ({ id }));
jest.mock('@/app-layer/usecases/finding-review', () => ({
    prepareFinding: (ctx: unknown, id: string) => prepareMock(ctx, id),
    reviewFinding: (ctx: unknown, id: string, body: unknown) => reviewMock(ctx, id, body),
    updateFindingText: (ctx: unknown, id: string, body: unknown) => textMock(ctx, id, body),
}));

import { NextRequest } from 'next/server';
import { POST as PREPARE } from '@/app/api/t/[tenantSlug]/findings/[id]/prepare/route';
import { POST as REVIEW } from '@/app/api/t/[tenantSlug]/findings/[id]/review/route';
import { PUT as TEXT } from '@/app/api/t/[tenantSlug]/findings/[id]/text/route';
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

const args = { params: Promise.resolve({ tenantSlug: 'acme', id: 'f-1' }) };
const req = (path: string, method: string, body: unknown) =>
    new NextRequest(`http://localhost/api/t/acme/findings/f-1/${path}`, {
        method,
        body: JSON.stringify(body),
        headers: { 'content-type': 'application/json' },
    });

const ROUTES = [
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    { name: 'prepare', call: () => PREPARE(req('prepare', 'POST', {}), args as any), mock: prepareMock },
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    { name: 'review', call: () => REVIEW(req('review', 'POST', { decision: 'APPROVE' }), args as any), mock: reviewMock },
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    { name: 'text', call: () => TEXT(req('text', 'PUT', { title: 'New title' }), args as any), mock: textMock },
];

const denied = () => auditWrites.filter((e) => e.action === 'AUTHZ_DENIED');

beforeEach(() => {
    jest.clearAllMocks();
    auditWrites.length = 0;
});

describe.each(ROUTES)('$name', (route) => {
    it.each(['OWNER', 'ADMIN', 'EDITOR', 'AUDITOR'] as const)('%s reaches the usecase', async (role) => {
        getTenantCtxMock.mockResolvedValue(ctxFor(role));
        expect((await route.call()).status).toBe(200);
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

describe('the bodies are validated', () => {
    it('a review names its decision; an unknown member is a 400', async () => {
        getTenantCtxMock.mockResolvedValue(ctxFor('AUDITOR'));
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        expect((await REVIEW(req('review', 'POST', { decision: 'MAYBE' }), args as any)).status).toBe(400);
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        expect((await TEXT(req('text', 'PUT', { assigneeUserId: 'u-2' }), args as any)).status).toBe(400);
        expect(reviewMock).not.toHaveBeenCalled();
        expect(textMock).not.toHaveBeenCalled();
    });
});
