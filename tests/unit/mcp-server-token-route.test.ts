/**
 * `POST /api/t/:slug/admin/mcp-server-token/:connectionId` stores the token
 * and answers without it. The connection presents it from the server, so no
 * browser, proxy or log needs a copy.
 */
const mockGetTenantCtx = jest.fn();
const mockMint = jest.fn();

jest.mock('@/app-layer/context', () => ({
    getTenantCtx: (...args: unknown[]) => mockGetTenantCtx(...args),
}));
jest.mock('@/app-layer/usecases/mcp-server-token', () => ({
    ...jest.requireActual('@/app-layer/usecases/mcp-server-token'),
    mintMcpServerToken: (...args: unknown[]) => mockMint(...args),
}));

import { NextRequest } from 'next/server';

import { POST } from '@/app/api/t/[tenantSlug]/admin/mcp-server-token/[connectionId]/route';
import { getPermissionsForRole } from '@/lib/permissions';
import { makeRequestContext } from '../helpers/make-context';

const post = () =>
    POST(new NextRequest('https://app.example/api/t/acme/admin/mcp-server-token/conn_1', { method: 'POST' }), {
        params: Promise.resolve({ tenantSlug: 'acme', connectionId: 'conn_1' }),
    });

beforeEach(() => {
    mockGetTenantCtx.mockResolvedValue(
        makeRequestContext('OWNER', { appPermissions: getPermissionsForRole('OWNER') }),
    );
});

it.each([false, true])('says only whether an earlier token was replaced (%s)', async (rotated) => {
    mockMint.mockResolvedValue({ ok: true, token: 'Bearer conn_1.the-secret-half', rotated });
    const res = await post();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ rotated });
});

it('answers a refusal with its reason', async () => {
    mockMint.mockResolvedValue({ ok: false, refusal: { kind: 'not_found' } });
    const res = await post();
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ reason: 'not_found' });
});
