/**
 * The PM module's gate and access check (Islestone; module map, F1).
 *
 * `confirmPmAccess` answers the module frame and the home page. It asks two
 * things, each on its own: the workspace holds PM (else `MODULE_NOT_GRANTED`,
 * a 404, the same answer as an unknown route), and the person holds the
 * module's own `pm.view`, which comes from their role in the module (owner
 * decision 802) and never from their inflect role. A refusal of the second
 * kind writes an `AUTHZ_DENIED` row. The route is driven through its real
 * handler with the context builder stubbed.
 */
import { NextRequest } from 'next/server';

import { strictMock } from '../helpers/strict-mock';

const mockGetTenantCtx = jest.fn();
jest.mock('@/app-layer/context', () => ({
    getTenantCtx: (...args: unknown[]) => mockGetTenantCtx(...args),
}));
const mockAppendAuditEntry = jest.fn(async () => undefined);
jest.mock('@/lib/audit', () =>
    // strictMock, not a bare subset (#2897): an export this factory leaves out
    // names itself at the moment of access instead of resolving to undefined.
    strictMock('@/lib/audit', jest.requireActual('@/lib/audit'), {
        appendAuditEntry: (...args: unknown[]) => mockAppendAuditEntry(...(args as [])),
    }),
);
// The workspace `acme` belongs to an organization holding every module and has
// opted out of none, so the release flag decides (as in the CRM and ERP test).
jest.mock('@/lib/prisma', () => ({
    __esModule: true,
    default: {
        tenant: {
            findUnique: jest.fn(async (args: { where: { id: string } }) => ({
                id: args.where.id,
                slug: 'acme',
                organizationId: 'org-1',
                deletedAt: null,
            })),
        },
        organizationModuleGrant: {
            findMany: jest.fn(async (args: { where: { module: { in: string[] } } }) =>
                args.where.module.in.map((module) => ({ module })),
            ),
        },
        tenantModuleOptOut: { findMany: jest.fn(async () => []) },
    },
}));

import { confirmPmAccess } from '@/app-layer/usecases/pm/access';
import { holdsPmKey, pmKeyReason } from '@/app-layer/usecases/pm/policy';
import { MODULE_NOT_GRANTED } from '@/lib/modules/gate';
import { pmPermissionsForRole } from '@/lib/modules/pm/contract/roles';
import { GET as pmAccessGET } from '@/app/api/t/[tenantSlug]/pm/access/route';
import type { RequestContext } from '@/app-layer/types';

import { makeRequestContext } from '../helpers/make-context';

function grant(pm: string | undefined) {
    if (pm === undefined) delete process.env.MODULE_PREVIEW_PM_TENANTS;
    else process.env.MODULE_PREVIEW_PM_TENANTS = pm;
}

/** A member of `acme` whose role in the module is `moduleRole` (none: no key at all). */
function ctx(moduleRole: 'OWNER' | 'VIEWER' | null, role: Parameters<typeof makeRequestContext>[0] = 'READER'): RequestContext {
    const base = makeRequestContext(role, { tenantSlug: 'acme' });
    const keys = moduleRole ? pmPermissionsForRole(moduleRole) : {};
    return { ...base, appPermissions: { ...base.appPermissions, ...keys } } as RequestContext;
}

async function reasonOf(fn: () => Promise<unknown>): Promise<string | undefined> {
    try {
        await fn();
        return undefined;
    } catch (err) {
        return (err as { details?: { reason?: string } }).details?.reason ?? (err as Error).message;
    }
}

afterEach(() => {
    grant(undefined);
    mockAppendAuditEntry.mockClear();
});

describe('confirmPmAccess', () => {
    it('refuses a workspace that does not hold PM, whatever the person holds', async () => {
        expect(await reasonOf(() => confirmPmAccess(ctx('OWNER', 'OWNER')))).toBe(MODULE_NOT_GRANTED);
        grant('beta');
        expect(await reasonOf(() => confirmPmAccess(ctx('OWNER', 'OWNER')))).toBe(MODULE_NOT_GRANTED);
        expect(mockAppendAuditEntry).not.toHaveBeenCalled();
    });

    it('answers a member whose role in the module holds pm.view', async () => {
        grant('acme');
        await expect(confirmPmAccess(ctx('VIEWER'))).resolves.toEqual({ module: 'PM' });
        await expect(confirmPmAccess(ctx('OWNER'))).resolves.toEqual({ module: 'PM' });
    });

    it('refuses a member with no key in the module, as a refusal about who, audited', async () => {
        grant('acme');
        // An inflect OWNER's own set holds no module key: only the module role does.
        expect(await reasonOf(() => confirmPmAccess(ctx(null, 'OWNER')))).toBe('PM_VIEW_REQUIRED');
        expect(mockAppendAuditEntry).toHaveBeenCalledTimes(1);
        expect(mockAppendAuditEntry.mock.calls[0]).toEqual([
            expect.objectContaining({ action: 'AUTHZ_DENIED', entity: 'PmModule', detailsJson: expect.objectContaining({ reason: 'PM_VIEW_REQUIRED' }) }),
        ]);
    });
});

describe('the module keys', () => {
    it('reads one key of one domain, and nothing else', () => {
        const c = ctx('VIEWER');
        expect(holdsPmKey(c, 'pm', 'view')).toBe(true);
        expect(holdsPmKey(c, 'pm_work_items', 'edit')).toBe(false);
        expect(holdsPmKey(ctx(null), 'pm', 'view')).toBe(false);
    });

    it('names a refusal after its domain and action', () => {
        expect(pmKeyReason('pm_work_items', 'edit')).toBe('PM_WORK_ITEMS_EDIT_REQUIRED');
    });
});

describe('the access route refuses through the usecase', () => {
    const call = () => pmAccessGET(new NextRequest('http://localhost/api/t/acme/pm/access'), { params: Promise.resolve({ tenantSlug: 'acme' }) });

    beforeEach(() => mockGetTenantCtx.mockReset());

    it('404 for a workspace without the module', async () => {
        mockGetTenantCtx.mockResolvedValue(ctx('OWNER', 'OWNER'));
        expect((await call()).status).toBe(404);
    });

    it('403 for a member with no module key', async () => {
        grant('acme');
        mockGetTenantCtx.mockResolvedValue(ctx(null, 'ADMIN'));
        expect((await call()).status).toBe(403);
    });

    it('200 for a member who reads the module', async () => {
        grant('acme');
        mockGetTenantCtx.mockResolvedValue(ctx('VIEWER'));
        const res = await call();
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ module: 'PM' });
    });
});
