/**
 * The PM public API's door, without a database (Islestone module A37b;
 * Islestone's `tests/unit/api-v1-context.test.ts`, same licensor; its owner
 * decisions 641 and 650): a person's session is refused, the budgets are per key
 * and per workspace and never per address, and an answer is never cached.
 */
jest.mock('@/lib/audit', () => ({ ...jest.requireActual('@/lib/audit'), appendAuditEntry: jest.fn(async () => undefined) }));

import { NextRequest } from 'next/server';

import { created, withPmApiKey, type V1Scope } from '@/lib/pm/api/v1/context';
import { clearAllRateLimits, PM_API_KEY_READ_LIMIT, PM_API_KEY_WORKSPACE_LIMIT, PM_API_KEY_WRITE_LIMIT } from '@/lib/security/rate-limit';

import { makeRequestContext } from '../../helpers/make-context';

const params = { tenantSlug: 'acme' };
const key = (apiKeyId: string | undefined, tenantId = 'tenant-1') => makeRequestContext('OWNER', { tenantId, apiKeyId, apiKeyScopes: ['pm:read', 'pm_work_items:write'] });

async function knock(apiKeyId: string | undefined, init: { method?: string; body?: string; scope?: V1Scope; tenantId?: string } = {}): Promise<Response> {
    const handler = withPmApiKey(init.scope ?? 'pm:read', async (_req, { body }) => (init.method === 'POST' ? created({ version: 3, body }) : { items: [] }));
    const req = new NextRequest('http://localhost/api/t/acme/pm/v1/projects', { method: init.method ?? 'GET', headers: { 'x-forwarded-for': '203.0.113.9' }, ...(init.body === undefined ? {} : { body: init.body }) });
    return handler(req, { params }, key(apiKeyId, init.tenantId));
}
async function statuses(times: number, call: (i: number) => Promise<Response>): Promise<number[]> {
    const out: number[] = [];
    for (let i = 0; i < times; i += 1) out.push((await call(i)).status);
    return out;
}

describe('the PM public API’s door', () => {
    const saved = process.env.RATE_LIMIT_ENABLED;
    beforeEach(() => clearAllRateLimits());
    afterEach(() => {
        if (saved === undefined) delete process.env.RATE_LIMIT_ENABLED;
        else process.env.RATE_LIMIT_ENABLED = saved;
    });

    it('refuses a person’s session: the pages have their own routes', async () => {
        await expect(knock(undefined)).rejects.toMatchObject({ status: 403, details: { reason: 'API_KEY_REQUIRED' } });
    });

    it('refuses a key without the route’s scope', async () => {
        await expect(knock('k', { scope: 'pm_work_items:delete' })).rejects.toMatchObject({ status: 403, details: { reason: 'SCOPE_REQUIRED', scope: 'pm_work_items:delete' } });
    });

    it('hands a write its JSON body, answers its status and version, and is never cached', async () => {
        const res = await knock('k', { method: 'POST', body: '{"a":1}', scope: 'pm_work_items:write' });
        expect(res.status).toBe(201);
        expect(await res.json()).toEqual({ version: 3, body: { a: 1 } });
        expect([res.headers.get('etag'), res.headers.get('cache-control')]).toEqual(['"3"', 'no-store']);
        await expect(knock('k', { method: 'POST', body: '{', scope: 'pm_work_items:write' })).rejects.toMatchObject({ status: 400 });
    });

    it('has the budgets Islestone decided: 120 reads and 60 writes a key, 1,200 a workspace, a minute', () => {
        expect([PM_API_KEY_READ_LIMIT, PM_API_KEY_WRITE_LIMIT, PM_API_KEY_WORKSPACE_LIMIT].map((l) => [l.maxAttempts, l.windowMs])).toEqual([[120, 60_000], [60, 60_000], [1_200, 60_000]]);
    });

    it('meters each key by itself, whatever address its program shares, and the workspace over all of them', async () => {
        process.env.RATE_LIMIT_ENABLED = '1';
        const first = await statuses(121, () => knock('k1'));
        expect([first.filter((s) => s === 200).length, first[120]]).toEqual([120, 429]);
        expect((await knock('k2')).status).toBe(200);
        // Nine more keys take the workspace to its 1,200: the next key is refused, another workspace is not.
        await statuses(1_080, (i) => knock(`n${i % 9}`));
        expect((await knock('last')).status).toBe(429);
        expect((await knock('theirs', { tenantId: 'tenant-2' })).status).toBe(200);
    });
});
