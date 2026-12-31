/**
 * Who gets past the real edge middleware to the notes vault's routes. An API key
 * does, as at every tenant route: the usecase refuses it, which
 * `tests/integration/notes-vault-routes.test.ts` shows.
 */
import { NextRequest, type NextFetchEvent } from 'next/server';

jest.mock('../../src/lib/rate-limit/authRateLimit', () => ({
    checkAuthRateLimit: jest.fn().mockResolvedValue({ ok: true }),
}));
jest.mock('../../src/lib/rate-limit/apiReadRateLimit', () => ({
    checkApiReadRateLimit: jest.fn().mockResolvedValue({ ok: true }),
    isApiReadRateLimited: jest.fn().mockReturnValue(false),
    extractTenantSlug: jest.fn().mockReturnValue(null),
}));
jest.mock('next-auth/jwt', () => ({ getToken: jest.fn() }));

import middleware from '../../src/middleware';
import { getToken } from 'next-auth/jwt';
import { TENANT_ROLES } from '@/lib/roles';

const REQUESTS: ReadonlyArray<[string, string]> = [
    ['GET', ''],
    ['DELETE', ''],
    ['POST', '/import'],
    ['POST', '/import/batches'],
    ['POST', '/import/finish'],
    ['POST', '/import/cancel'],
];

async function atEdge(method: string, leaf: string, membership: { role: string } & Record<string, unknown>, section = 'notes-vault') {
    const entry = { slug: 'acme', tenantId: 'tenant-1', ...membership };
    jest.mocked(getToken).mockResolvedValue({
        sub: 'user-1', userId: 'user-1', role: entry.role, mfaPending: false,
        tenantId: 'tenant-1', tenantSlug: 'acme', memberships: [entry], orgMemberships: [],
    } as never);
    const res = await middleware(
        new NextRequest(`http://localhost:3000/api/t/acme/admin/${section}${leaf}`, {
            method,
            headers: new Headers({ 'sec-fetch-site': 'same-origin' }),
        }),
        {} as NextFetchEvent,
    );
    return { status: res.status, passed: res.headers.get('x-middleware-next') === '1' };
}

describe.each(REQUESTS)('%s /admin/notes-vault%s', (method, leaf) => {
    it.each([...TENANT_ROLES])('%s', async (role) => {
        const admitted = role === 'OWNER' || role === 'ADMIN';
        expect(await atEdge(method, leaf, { role })).toEqual(admitted ? { status: 200, passed: true } : { status: 403, passed: false });
    });

    it.each([
        ['an audit firm', { edition: 'AUDIT' }, 403],
        ['a workspace with only the modules it was given', { modules: 'EXPLICIT' }, 404],
    ])('%s does not have it, as it does not have the agent register', async (_who, claim, status) => {
        const answer = await atEdge(method, leaf, { role: 'OWNER', ...claim });
        expect(answer).toEqual({ status, passed: false });
        expect(answer).toEqual(await atEdge(method, '', { role: 'OWNER', ...claim }, 'agents'));
    });
});
