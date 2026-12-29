/**
 * The server holds a guest of a project to the module's list (module map, 8.4f),
 * behind the edge (`project-guest-edge-allowlist.test.ts`) and for the same requests:
 *
 *   - `getTenantCtx`: a listed API request gets a context with the keys of its own
 *     level and no other, and says what level it asks of a project; any other is a
 *     403 naming `PROJECT_GUEST_SCOPE`, and any other page is sent to the projects;
 *   - an API route that does not hand its request over is on no list;
 *   - `getLegacyCtx`: refused outright;
 *   - the `(app)` frame: a listed page of this workspace, its two MFA pages, and
 *     nothing else; it fails closed when no path was stamped.
 *
 * Every other role is unchanged. The population is the whole list, not a sample.
 */
const sessionMock = jest.fn();
jest.mock('@/lib/auth', () => ({
    __esModule: true,
    getSessionOrThrow: () => sessionMock(),
}));

let membershipRole = 'PROJECT_GUEST';
let heldModules: string[] = ['PM'];
let readOnlyModules: string[] = [];
jest.mock('@/lib/tenant-context', () => {
    const actual = jest.requireActual('@/lib/tenant-context');
    const { getPermissionsForRole } = jest.requireActual('@/lib/permissions');
    return {
        ...actual,
        resolveTenantContext: jest.fn(async (params: { tenantSlug?: string }) => ({
            tenant: { id: 'tenant-a', slug: params.tenantSlug ?? 'acme', name: 'acme', currencySymbol: '€', organizationId: 'org-1' },
            membership: { role: membershipRole, status: 'ACTIVE' },
            role: membershipRole,
            customRole: null,
            permissions: actual.computePermissions(membershipRole),
            appPermissions: getPermissionsForRole(membershipRole),
            heldModules,
            readOnlyModules,
            moduleRoles: membershipRole === 'PROJECT_GUEST' ? { PM: 'GUEST' } : {},
        })),
    };
});
/** Whether the workspace shows the module is `module-gate.test.ts`'s subject; the gate here has already said so. */
jest.mock('@/lib/server/module-grants.server', () => ({
    ...jest.requireActual('@/lib/server/module-grants.server'),
    assertModuleAdmitsRequest: jest.fn(async () => undefined),
}));
jest.mock('@/lib/prisma', () => {
    const prisma = {
        tenantSecuritySettings: { findUnique: jest.fn(async () => null), findMany: jest.fn(async () => []) },
        userMfaEnrollment: { findMany: jest.fn(async () => []) },
        userSession: { findUnique: jest.fn(async () => null) },
        tenantIdentityProvider: { findMany: jest.fn(async () => []) },
        organization: { findUnique: jest.fn(async () => ({ productEdition: 'COMPLIANCE' })) },
    };
    return { __esModule: true, default: prisma, prisma };
});
jest.mock('@/lib/security/session-tracker', () => ({
    currentSessionIdOf: jest.fn(async () => 'sess-1'),
    currentSessionIdFromCookies: jest.fn(async () => 'sess-1'),
}));
const redirectMock = jest.fn((url: string) => {
    throw new Error(`NEXT_REDIRECT ${url}`);
});
jest.mock('next/navigation', () => ({ redirect: (url: string) => redirectMock(url) }));
let stampedPath: string | null = null;
jest.mock('next/headers', () => ({
    headers: async () => new Headers(stampedPath === null ? {} : { 'x-inflect-pathname': stampedPath }),
}));
jest.mock('@/lib/observability/context', () => ({
    __esModule: true,
    mergeRequestContext: () => undefined,
    getRequestContext: () => null,
    setRequestContext: () => undefined,
}));

import { NextRequest } from 'next/server';
import { PROJECT_GUEST_SCOPE, getLegacyCtx, getTenantCtx } from '@/app-layer/context';
import { appFrameRefusalHome } from '@/lib/server/external-auditor-frame.server';
import { PM_GUEST_API, PM_GUEST_PAGES } from '@/lib/modules/pm/contract/guest-routes';
import type { PermissionSet } from '@/lib/permissions';

const api = (path: string, method = 'GET', site = 'same-origin') => new NextRequest(`http://localhost${path}`, { method, headers: { 'sec-fetch-site': site } });
const at = (folder: string) => folder.replace(/\[([^\]]+)\]/g, '$1-1');
const HOME = '/t/acme/pm/projects';

/** Every key a permission set turns on, by its dotted name. */
const keysOf = (set: PermissionSet) =>
    Object.entries(set as unknown as Record<string, Record<string, boolean>>)
        .flatMap(([domain, actions]) => Object.entries(actions).filter(([, on]) => on === true).map(([a]) => `${domain}.${a}`))
        .sort();

const READING = ['pm.view', 'pm_checklists.view', 'pm_pages.view', 'pm_projects.view', 'pm_work_items.view'];
const COMMENTING = [...READING, 'pm_pages.comment', 'pm_work_items.comment'].sort();
const CONTRIBUTING = [...COMMENTING, 'pm_work_items.assign', 'pm_work_items.create', 'pm_work_items.edit'].sort();
const OF_LEVEL = { READ: READING, COMMENT: COMMENTING, CONTRIBUTE: CONTRIBUTING };

beforeEach(() => {
    membershipRole = 'PROJECT_GUEST';
    heldModules = ['PM'];
    readOnlyModules = [];
    stampedPath = null;
    redirectMock.mockClear();
    sessionMock.mockResolvedValue({
        userId: 'user-1',
        tenantId: 'tenant-a',
        email: 'guest@example.com',
        role: 'PROJECT_GUEST',
        ssoTenantId: null,
        signInMethod: 'password',
        entraGateDeniedTenantIds: [],
        membershipTenantIds: undefined,
        mfaPendingTenantIds: [],
    });
});

describe('getTenantCtx', () => {
    it('gives each listed call the keys of its level and its own, and no other key of the product', async () => {
        for (const [folder, methods] of Object.entries(PM_GUEST_API)) {
            for (const [method, access] of Object.entries(methods)) {
                const ctx = await getTenantCtx({ tenantSlug: 'acme' }, api(`/api/t/acme/pm/${at(folder)}`, method));
                expect({ folder, method, keys: keysOf(ctx.appPermissions), asks: ctx.projectGuest }).toEqual({
                    folder,
                    method,
                    keys: [...OF_LEVEL[access.needs], ...(access.also ?? [])].sort(),
                    asks: { needs: access.needs },
                });
                // The Platform's own flags stay off: a guest reads nothing of the workspace.
                expect(Object.values(ctx.permissions).some(Boolean)).toBe(false);
            }
        }
    });

    it('refuses any other API request with a 403 naming the scope, the method included', async () => {
        for (const [path, method] of [
            ['/api/t/acme/controls', 'GET'],
            ['/api/t/acme/pm/goals', 'GET'],
            ['/api/t/acme/pm/projects', 'POST'],
            ['/api/t/acme/pm/work-items/i-1', 'DELETE'],
            ['/api/t/acme/pm/work-items/deleted', 'GET'],
            ['/api/t/acme/security/mfa/policy', 'GET'],
        ] as const) {
            await expect(getTenantCtx({ tenantSlug: 'acme' }, api(path, method))).rejects.toMatchObject({ status: 403, message: PROJECT_GUEST_SCOPE });
        }
    });

    it('refuses a listed write that comes from another site', async () => {
        await expect(getTenantCtx({ tenantSlug: 'acme' }, api('/api/t/acme/pm/work-items', 'POST', 'cross-site'))).rejects.toMatchObject({ status: 403 });
    });

    it('a page: a listed one reads, any other is sent home, and so is a call that handed no request over', async () => {
        for (const [folder, access] of Object.entries(PM_GUEST_PAGES)) {
            stampedPath = `/t/acme/pm/${at(folder)}`;
            const ctx = await getTenantCtx({ tenantSlug: 'acme' });
            expect({ folder, keys: keysOf(ctx.appPermissions) }).toEqual({ folder, keys: [...READING, ...(access.also ?? [])].sort() });
        }
        for (const path of ['/t/acme/dashboard', '/t/acme/pm', '/t/acme/pm/time', '/api/t/acme/pm/projects', null]) {
            stampedPath = path;
            await expect(getTenantCtx({ tenantSlug: 'acme' })).rejects.toThrow(`NEXT_REDIRECT ${HOME}`);
        }
    });

    it('keeps the MFA challenge and enrolment APIs reachable, without a key', async () => {
        for (const path of ['/api/t/acme/security/mfa/enroll', '/api/t/acme/security/mfa/challenge/verify']) {
            const ctx = await getTenantCtx({ tenantSlug: 'acme' }, api(path, 'POST'));
            expect({ keys: keysOf(ctx.appPermissions), asks: ctx.projectGuest }).toEqual({ keys: [], asks: undefined });
        }
    });

    it('holds nothing where the workspace does not hold the module, and only the reading keys where it holds it read-only', async () => {
        const write = () => getTenantCtx({ tenantSlug: 'acme' }, api('/api/t/acme/pm/work-items', 'POST'));
        // CRM and ERP beside it (owner decision 862) add nothing to a guest.
        const alone = keysOf((await write()).appPermissions);
        heldModules = ['CRM', 'ERP', 'PM'];
        expect(keysOf((await write()).appPermissions)).toEqual(alone);
        heldModules = ['PM'];
        readOnlyModules = ['PM'];
        expect(keysOf((await write()).appPermissions)).toEqual(READING);
        heldModules = [];
        readOnlyModules = [];
        expect(keysOf((await write()).appPermissions)).toEqual([]);
    });

    it.each(['OWNER', 'ADMIN', 'EDITOR', 'READER', 'AUDITOR', 'AI_ADMIN'])('%s is unchanged', async (role) => {
        membershipRole = role;
        const ctx = await getTenantCtx({ tenantSlug: 'acme' }, api('/api/t/acme/controls'));
        expect({ role: ctx.role, asks: 'projectGuest' in ctx }).toEqual({ role, asks: false });
        expect(ctx.appPermissions).toEqual(jest.requireActual('@/lib/permissions').getPermissionsForRole(role));
    });
});

describe('getLegacyCtx', () => {
    it('refuses the role outright: no legacy API is on the list', async () => {
        await expect(getLegacyCtx(api('/api/controls'))).rejects.toMatchObject({ status: 403, message: PROJECT_GUEST_SCOPE });
        await expect(getLegacyCtx()).rejects.toMatchObject({ status: 403 });
    });
});

describe('the (app) frame', () => {
    const viewer = (role: string) => ({ userId: 'user-1', tenantSlug: 'acme', memberships: [{ slug: 'acme', role }] });

    it('is a guest’s for every listed page, and for nothing else', async () => {
        for (const folder of Object.keys(PM_GUEST_PAGES)) {
            stampedPath = `/t/acme/pm/${at(folder)}`;
            expect({ folder, home: await appFrameRefusalHome(viewer('PROJECT_GUEST')) }).toEqual({ folder, home: null });
        }
        for (const path of ['/t/acme/dashboard', '/t/acme/pm', '/t/acme/pm/goals', '/api/t/acme/pm/projects', null]) {
            stampedPath = path;
            expect({ path, home: await appFrameRefusalHome(viewer('PROJECT_GUEST')) }).toEqual({ path, home: HOME });
        }
    });

    it('for a page of this workspace alone, and its two MFA pages', async () => {
        for (const path of ['/t/acme/auth/mfa', '/t/acme/security/mfa']) {
            stampedPath = path;
            expect(await appFrameRefusalHome(viewer('PROJECT_GUEST'))).toBeNull();
        }
        for (const path of ['/t/beta/pm/projects', '/t/beta/auth/mfa']) {
            stampedPath = path;
            expect(await appFrameRefusalHome(viewer('PROJECT_GUEST'))).toBe(HOME);
        }
    });

    it('reads the role from the database when the claim has no entry for the workspace', async () => {
        stampedPath = '/t/acme/dashboard';
        expect(await appFrameRefusalHome({ userId: 'user-1', tenantSlug: 'acme', memberships: [] })).toBe(HOME);
    });

    it('no other confined role gains a page of the module by it', async () => {
        stampedPath = HOME;
        expect(await appFrameRefusalHome(viewer('CLIENT'))).toBe('/t/acme/client');
        expect(await appFrameRefusalHome(viewer('EXTERNAL_AUDITOR'))).toBe('/t/acme/external-audit');
    });
});
