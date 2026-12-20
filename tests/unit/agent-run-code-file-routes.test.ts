/**
 * A run's code-file routes (agent code execution, Step 5). The usecases are
 * proved against the database in `tests/integration/code-run-evidence-proposal.test.ts`;
 * here, each route's gate and answer:
 *
 *   • both take the run page's own gate (`admin.view` or the inventory view
 *     key) before the usecase is reached;
 *   • the file is served INLINE only as the verified image the usecase says it
 *     is, and as an `application/octet-stream` attachment otherwise, with
 *     `nosniff` and a CSP that sandboxes the document on every answer;
 *   • "Attach as evidence" takes a strict body naming no run, file, hash or
 *     workspace, and answers 201 with the queued proposal.
 */
import { strictMock } from '../helpers/strict-mock';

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
let mockFile: { name: string; content: Buffer; sha256: string; inlineType: string | null; claimedType: string };
jest.mock('@/app-layer/usecases/agent-run-code', () => ({
    readRunCodeFile: jest.fn(async (...args: unknown[]) => {
        calls.push({ fn: 'read', args });
        return mockFile;
    }),
    proposeRunCodeEvidence: jest.fn(async (...args: unknown[]) => {
        calls.push({ fn: 'propose', args });
        return { id: 'prop-1', kind: 'EVIDENCE', operation: 'CREATE', status: 'PENDING', guardVerdict: 'CLEAN' };
    }),
}));

import { NextRequest } from 'next/server';
import { getPermissionsForRole } from '@/lib/permissions';
import * as fileRoute from '@/app/api/t/[tenantSlug]/agent-runs/[id]/code-files/[artefactId]/route';
import * as proposalRoute from '@/app/api/t/[tenantSlug]/agent-runs/[id]/code-files/[artefactId]/evidence-proposal/route';

function ctx(role: 'OWNER' | 'ADMIN' | 'EDITOR' | 'AUDITOR') {
    return {
        requestId: 'req-1',
        userId: 'user-1',
        tenantId: 'tenant-A',
        tenantSlug: 'acme',
        role,
        permissions: { canRead: true, canWrite: role !== 'AUDITOR', canAdmin: role === 'ADMIN' || role === 'OWNER', canAudit: false, canExport: false },
        appPermissions: getPermissionsForRole(role),
    };
}
const req = (url: string, method: string, body?: unknown) =>
    new NextRequest(`http://localhost${url}`, {
        method,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        headers: { 'content-type': 'application/json' },
    });
const params = { params: Promise.resolve({ tenantSlug: 'acme', id: 'run-1', artefactId: 'art-1' }) };
const FILE_URL = '/api/t/acme/agent-runs/run-1/code-files/art-1';

beforeEach(() => {
    calls.length = 0;
    getTenantCtxMock.mockReset();
    getTenantCtxMock.mockResolvedValue(ctx('ADMIN'));
    mockFile = { name: 'chart.png', content: Buffer.from('png'), sha256: 'a'.repeat(64), inlineType: 'image/png', claimedType: 'image/png' };
});

describe('the code-file route', () => {
    it('serves a verified image inline, with its own type, nosniff and a sandboxing CSP', async () => {
        const res = await fileRoute.GET(req(FILE_URL, 'GET'), params);
        expect(res.status).toBe(200);
        expect(res.headers.get('content-type')).toBe('image/png');
        expect(res.headers.get('content-disposition')).toMatch(/^inline/);
        expect(res.headers.get('x-content-type-options')).toBe('nosniff');
        expect(res.headers.get('content-security-policy')).toBe("default-src 'none'; sandbox");
        expect(res.headers.get('cache-control')).toBe('private, no-store');
        expect(calls[0]).toMatchObject({ fn: 'read', args: [expect.anything(), 'run-1', 'art-1'] });
    });

    it('serves anything else (an SVG included) as an octet-stream attachment', async () => {
        mockFile = { name: 'chart.svg', content: Buffer.from('<svg/>'), sha256: 'b'.repeat(64), inlineType: null, claimedType: 'image/svg+xml' };
        const res = await fileRoute.GET(req(FILE_URL, 'GET'), params);
        expect(res.headers.get('content-type')).toBe('application/octet-stream');
        expect(res.headers.get('content-disposition')).toMatch(/^attachment/);
        expect(res.headers.get('content-security-policy')).toBe("default-src 'none'; sandbox");
    });

    it('takes the run page\'s gate: an AUDITOR holds the inventory view, an EDITOR holds neither key', async () => {
        getTenantCtxMock.mockResolvedValue(ctx('AUDITOR'));
        expect((await fileRoute.GET(req(FILE_URL, 'GET'), params)).status).toBe(200);
        getTenantCtxMock.mockResolvedValue(ctx('EDITOR'));
        const before = calls.length;
        expect((await fileRoute.GET(req(FILE_URL, 'GET'), params)).status).toBe(403);
        expect(calls).toHaveLength(before);
    });
});

describe('the evidence-proposal route', () => {
    const URL = `${FILE_URL}/evidence-proposal`;

    it('queues a proposal and answers 201', async () => {
        const res = await proposalRoute.POST(req(URL, 'POST', { title: 'Q3 chart', controlIds: ['c1'] }), params);
        expect(res.status).toBe(201);
        expect(calls[0]).toMatchObject({
            fn: 'propose',
            args: [expect.anything(), 'run-1', 'art-1', { title: 'Q3 chart', controlIds: ['c1'] }],
        });
    });

    it('refuses a body naming a run, a file, a hash or a workspace', async () => {
        for (const body of [{ runId: 'run-2' }, { artefactId: 'x' }, { sha256: 'a'.repeat(64) }, { tenantId: 'tenant-B' }]) {
            expect((await proposalRoute.POST(req(URL, 'POST', body), params)).status).toBe(400);
        }
        expect(calls).toHaveLength(0);
    });

    it('refuses an EDITOR before the usecase', async () => {
        getTenantCtxMock.mockResolvedValue(ctx('EDITOR'));
        expect((await proposalRoute.POST(req(URL, 'POST', {}), params)).status).toBe(403);
        expect(calls).toHaveLength(0);
    });
});
