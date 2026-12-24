/**
 * A provider's consent callback acts only for the administrator who started the
 * flow, in the workspace and on the connection it was started for, and only
 * while they hold what starting it takes.
 *
 * All four callbacks that end in a stored credential are held to one table:
 *
 *   BOUND      the flow cookie must be ours, unexpired, for this callback and
 *              for the `state` the provider returned.
 *   STARTER    the session must be the administrator the flow names.
 *   AUTHORITY  the session must hold `admin.manage`, the start route's key. The
 *              admin tier alone is not it: a custom role on ADMIN may turn the
 *              key off.
 *   NOTHING    a refusal exchanges no code and so stores nothing.
 *
 * The sealing and the permission check are real; the exchanges are replaced so
 * the route's decision is what is observed. No provider is contacted.
 */
import { NextRequest, NextResponse } from 'next/server';

jest.mock('@/lib/errors/api', () => ({
    withApiErrorHandling: (handler: unknown) => handler,
}));
jest.mock('@/lib/security/permission-middleware', () => ({
    requirePermission:
        (_key: unknown, handler: (req: unknown, route: unknown, ctx: unknown) => unknown) =>
        async (req: unknown, route: { params: Promise<unknown> }) =>
            handler(req, { params: await route.params }, currentCtx()),
}));

let ctxUserId = 'admin-1';
let ctxMayManage = true;
const currentCtx = () => ({
    tenantId: 't1',
    userId: ctxUserId,
    requestId: 'r1',
    role: 'ADMIN',
    permissions: { canRead: true, canWrite: true, canAdmin: true, canAudit: true, canExport: true },
    appPermissions: { admin: { manage: ctxMayManage } },
});

const getTenantCtx = jest.fn(async () => currentCtx());
jest.mock('@/app-layer/context', () => ({
    getTenantCtx: (...a: unknown[]) => getTenantCtx(...(a as [])),
}));
jest.mock('@/lib/edition/tenant-edition', () => ({
    ...jest.requireActual('@/lib/edition/tenant-edition'),
    tenantRefusesSideDoor: jest.fn(async () => false),
}));

const appendAuditEntryOrQueue = jest.fn(async () => undefined);
jest.mock('@/lib/audit', () => ({
    ...jest.requireActual('@/lib/audit'),
    appendAuditEntryOrQueue: (...a: unknown[]) => appendAuditEntryOrQueue(...(a as [])),
}));

const exchange = {
    sharepoint: jest.fn(async (..._a: unknown[]) => undefined),
    mcp: jest.fn(async (..._a: unknown[]) => undefined),
    workday: jest.fn(async (..._a: unknown[]) => undefined),
    orangehrm: jest.fn(async (..._a: unknown[]) => undefined),
};
jest.mock('@/app-layer/integrations/providers/sharepoint', () => ({
    buildSharePointAuthorizeUrl: ({ state }: { state: string }) => `https://provider.test/authorize?state=${state}`,
    completeSharePointConnect: (...a: unknown[]) => exchange.sharepoint(...a),
}));
jest.mock('@/app-layer/usecases/mcp-connection-consent', () => ({
    mcpConsentTarget: async () => ({ tenantId: '72f988bf-86f1-41af-91ab-2d7cd011db47', clientId: 'client' }),
    completeMcpConsent: (...a: unknown[]) => exchange.mcp(...a),
}));
jest.mock('@/app-layer/integrations/mcp/token', () => ({
    buildMcpAuthorizeUrl: ({ state }: { state: string }) => `https://provider.test/authorize?state=${state}`,
}));
jest.mock('@/app-layer/usecases/workday-connection-consent', () => ({
    workdayConsentTarget: async () => ({ host: 'h', tenant: 't', clientId: 'client' }),
    completeWorkdayConsent: (...a: unknown[]) => exchange.workday(...a),
}));
jest.mock('@/app-layer/integrations/providers/workday/token', () => ({
    buildWorkdayAuthorizeUrl: ({ state }: { state: string }) => `https://provider.test/authorize?state=${state}`,
}));
jest.mock('@/app-layer/usecases/orangehrm-connection-consent', () => ({
    orangeHrmConsentTarget: async () => ({ host: 'h', clientId: 'client' }),
    completeOrangeHrmConsent: (...a: unknown[]) => exchange.orangehrm(...a),
}));
jest.mock('@/app-layer/integrations/providers/orangehrm/token', () => ({
    buildOrangeHrmAuthorizeUrl: ({ state }: { state: string }) => `https://provider.test/authorize?state=${state}`,
}));

import { POST as startSharePoint } from '@/app/api/t/[tenantSlug]/admin/integrations/sharepoint/connect/route';
import { POST as startMcp } from '@/app/api/t/[tenantSlug]/admin/integrations/[connectionId]/mcp-consent/route';
import { POST as startWorkday } from '@/app/api/t/[tenantSlug]/admin/integrations/[connectionId]/workday-consent/route';
import { POST as startOrangeHrm } from '@/app/api/t/[tenantSlug]/admin/integrations/[connectionId]/orangehrm-consent/route';
import { GET as callbackSharePoint } from '@/app/api/integrations/sharepoint/callback/route';
import { GET as callbackMcp } from '@/app/api/integrations/mcp-server/callback/route';
import { GET as callbackWorkday } from '@/app/api/integrations/workday/callback/route';
import { GET as callbackOrangeHrm } from '@/app/api/integrations/orangehrm/callback/route';

const ORIGIN = 'https://app.example.test';
const PROXY_HEADERS = { 'x-forwarded-host': 'app.example.test', 'x-forwarded-proto': 'https' };
type Handler = (r: NextRequest, c?: unknown) => Promise<NextResponse>;

const PROVIDERS = [
    { name: 'sharepoint', start: startSharePoint, callback: callbackSharePoint, path: 'sharepoint', outcome: 'sp', legacy: 'sp_oauth_state', exchanged: exchange.sharepoint, attaches: false },
    { name: 'mcp-server', start: startMcp, callback: callbackMcp, path: 'mcp-server', outcome: 'mcp', legacy: 'mcp_oauth_state', exchanged: exchange.mcp, attaches: true },
    { name: 'workday', start: startWorkday, callback: callbackWorkday, path: 'workday', outcome: 'wd', legacy: 'wd_oauth_state', exchanged: exchange.workday, attaches: true },
    { name: 'orangehrm', start: startOrangeHrm, callback: callbackOrangeHrm, path: 'orangehrm', outcome: 'ohrm', legacy: 'ohrm_oauth_state', exchanged: exchange.orangehrm, attaches: true },
];
type Provider = (typeof PROVIDERS)[number];

/** Start a flow as the signed-in administrator; what the browser then holds. */
async function start(p: Provider) {
    const req = new NextRequest(`${ORIGIN}/api/t/acme/admin/integrations/start`, { method: 'POST' });
    const res = await (p.start as unknown as Handler)(req, {
        params: Promise.resolve({ tenantSlug: 'acme', connectionId: 'conn-1' }),
    });
    const { authorizeUrl } = (await res.json()) as { authorizeUrl: string };
    const cookie = res.cookies.getAll().find((c) => c.value !== '');
    if (!cookie) throw new Error('start set no flow cookie');
    return { state: new URL(authorizeUrl).searchParams.get('state')!, cookie };
}

async function callback(p: Provider, query: Record<string, string>, cookie?: string) {
    const url = new URL(`${ORIGIN}/api/integrations/${p.path}/callback`);
    for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v);
    const res = await (p.callback as unknown as Handler)(
        new NextRequest(url, { headers: { ...PROXY_HEADERS, ...(cookie === undefined ? {} : { cookie }) } }),
    );
    return { res, location: new URL(res.headers.get('location')!) };
}

function reseal(value: string, change: Record<string, unknown>): string {
    const [body, mac] = value.split('.');
    const flow = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    return `${Buffer.from(JSON.stringify({ ...flow, ...change })).toString('base64url')}.${mac}`;
}

beforeEach(() => {
    jest.clearAllMocks();
    ctxUserId = 'admin-1';
    ctxMayManage = true;
});

describe.each(PROVIDERS)('$name consent callback', (p) => {
    /** Refused: nothing exchanged, the outcome shown where a trusted slug says. */
    const refused = (location: URL, slug: string | null) => {
        expect(p.exchanged).not.toHaveBeenCalled();
        expect(location.origin).toBe(ORIGIN);
        expect(location.pathname).toBe(slug ? `/t/${slug}/admin/integrations` : '/');
        if (slug) expect(location.searchParams.get(p.outcome)).toBe('error');
    };

    it('exchanges the code for the administrator who started the flow, on the connection it names', async () => {
        const f = await start(p);
        const { res, location } = await callback(p, { code: 'c', state: f.state }, `${f.cookie.name}=${f.cookie.value}`);

        expect(p.exchanged).toHaveBeenCalledTimes(1);
        const [ctx, input] = p.exchanged.mock.calls[0];
        expect(ctx).toMatchObject({ tenantId: 't1', userId: 'admin-1' });
        expect(input).toMatchObject({ code: 'c', ...(p.attaches ? { connectionId: 'conn-1' } : {}) });
        expect(location.searchParams.get(p.outcome)).toBe('connected');
        // The flow is spent, and scoped to the one path that reads it.
        expect(f.cookie).toMatchObject({ httpOnly: true, sameSite: 'lax', path: `/api/integrations/${p.path}/callback` });
        expect(res.cookies.get(f.cookie.name)).toMatchObject({ value: '', maxAge: 0 });
    });

    it('refuses the admin tier without admin.manage, and records the denial', async () => {
        const f = await start(p);
        ctxMayManage = false;
        const { location } = await callback(p, { code: 'c', state: f.state }, `${f.cookie.name}=${f.cookie.value}`);
        refused(location, 'acme');
        expect(appendAuditEntryOrQueue).toHaveBeenCalledWith(expect.objectContaining({ action: 'AUTHZ_DENIED' }));
    });

    it('refuses a flow another administrator started', async () => {
        const f = await start(p);
        ctxUserId = 'admin-2';
        const { location } = await callback(p, { code: 'c', state: f.state }, `${f.cookie.name}=${f.cookie.value}`);
        refused(location, 'acme');
    });

    it.each([
        ['workspace', { tenantSlug: 'other' }],
        ['administrator', { userId: 'admin-2' }],
        ['connection', { connectionId: 'conn-2' }],
    ])('refuses a flow whose %s was changed after it was sealed', async (_what, change) => {
        const f = await start(p);
        const { location } = await callback(
            p,
            { code: 'c', state: f.state },
            `${f.cookie.name}=${reseal(f.cookie.value, change)}`,
        );
        refused(location, null);
        expect(getTenantCtx).not.toHaveBeenCalled();
    });

    it('refuses an unsigned cookie, and does not trust the workspace it names', async () => {
        const { location } = await callback(p, { code: 'c', state: 'abc' }, `${p.legacy}=abc.acme.conn-1`);
        refused(location, null);
        expect(getTenantCtx).not.toHaveBeenCalled();
    });

    it('refuses a state the flow does not name, and an absent flow', async () => {
        const f = await start(p);
        refused((await callback(p, { code: 'c', state: 'other' }, `${f.cookie.name}=${f.cookie.value}`)).location, 'acme');
        refused((await callback(p, { code: 'c' }, `${f.cookie.name}=${f.cookie.value}`)).location, 'acme');
        refused((await callback(p, { code: 'c', state: f.state })).location, null);
    });

    it('refuses a flow sealed for another callback', async () => {
        const f = await start(p);
        const other = PROVIDERS[(PROVIDERS.indexOf(p) + 1) % PROVIDERS.length];
        const g = await start(other);
        const { location } = await callback(p, { code: 'c', state: g.state }, `${f.cookie.name}=${g.cookie.value}`);
        refused(location, null);
    });

    it('refuses an expired flow', async () => {
        const f = await start(p);
        const now = jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 11 * 60 * 1000);
        try {
            const { location } = await callback(p, { code: 'c', state: f.state }, `${f.cookie.name}=${f.cookie.value}`);
            refused(location, 'acme');
        } finally {
            now.mockRestore();
        }
    });
});
