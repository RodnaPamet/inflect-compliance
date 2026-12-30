/* eslint-disable @typescript-eslint/no-explicit-any -- test mocks. */
/**
 * Unit tests for `src/app-layer/usecases/org-tenants.ts` —
 * `createTenantUnderOrg`.
 *
 * Wave-10 / stage-3h branch coverage. The function composes a
 * Prisma transaction (tenant.create + tenant-membership OWNER +
 * tenant-onboarding) and then a best-effort post-tx
 * `provisionAllOrgAdminsToTenant`. Branches:
 *   - happy path
 *   - P2002 (unique violation on slug) → ConflictError
 *   - other Prisma error → bubble up unmodified
 *   - provisioning throws → warn-log + tenant creation still succeeds
 *   - provisioning throws non-Error → log handles String(err)
 *   - the module choice (P12.3b): planned first in the tx, applied after the
 *     tenant row, audited after the commit, and the access review read after
 *     it (null, with a warn log, when the read fails)
 *
 * The transaction lambda is invoked with a mocked `tx` so we can
 * assert the exact data passed to each table.
 */

const provisionCalls: any[] = [];
const warnCalls: any[] = [];
const infoCalls: any[] = [];

// Nobody leaves a workspace that is being made; its real module needs the real Prisma, which this suite replaces.
jest.mock('@/app-layer/usecases/leaver-access', () => ({}));
jest.mock('@/lib/security/tenant-keys', () => ({
    generateAndWrapDek: jest.fn(() => ({ wrapped: 'wrapped-dek-bytes' })),
}));

jest.mock('@/app-layer/usecases/org-provisioning', () => ({
    provisionAllOrgAdminsToTenant: jest.fn(async (orgId: string, tenantId: string) => {
        provisionCalls.push({ orgId, tenantId });
        return provisionResult;
    }),
}));

// The module grant writer's three new-workspace verbs (P12.3b) and the
// access reader the review asks.
const moduleCalls: string[] = [];
let mockPlan: any = { mode: 'LEGACY', granted: [], kept: [], optedOut: [] };
let mockPlanThrows: Error | null = null;
const planInputs: any[] = [];
jest.mock('@/app-layer/usecases/org-module-grants', () => ({
    planNewWorkspaceModulesInTx: jest.fn(async (_tx: unknown, input: any) => {
        moduleCalls.push('plan');
        planInputs.push(input);
        if (mockPlanThrows) throw mockPlanThrows;
        return mockPlan;
    }),
    applyNewWorkspaceModulesInTx: jest.fn(async () => {
        moduleCalls.push('apply');
    }),
    auditNewWorkspaceModuleChoice: jest.fn(async () => {
        moduleCalls.push('audit');
    }),
}));
let mockHeld: any = { full: [], readOnly: [], unseated: [] };
let mockHeldThrows: Error | null = null;
jest.mock('@/lib/server/module-grants.server', () => ({
    readModuleAccess: jest.fn(async () => {
        if (mockHeldThrows) throw mockHeldThrows;
        return mockHeld;
    }),
}));

let provisionResult: any = { created: 0 };
let provisionShouldThrow: Error | string | null = null;

jest.mock('@/lib/observability/logger', () => ({
    logger: {
        warn: jest.fn((msg: string, fields: any) => warnCalls.push({ msg, fields })),
        info: jest.fn((msg: string, fields: any) => infoCalls.push({ msg, fields })),
        error: jest.fn(),
        debug: jest.fn(),
    },
}));

// Captured per-test — what each tx table received + what each
// returned. Reset in beforeEach.
const txCalls: any = {
    tenantCreate: jest.fn(),
    tenantMembershipCreate: jest.fn(),
    tenantOnboardingCreate: jest.fn(),
};

let txCreateShouldThrow: any = null;

jest.mock('@/lib/prisma', () => {
    const prismaMock = {
        $transaction: jest.fn(async (cb: any) => {
            const tx: any = {
                tenant: {
                    create: jest.fn(async (args: any) => {
                        moduleCalls.push('tenant');
                        if (txCreateShouldThrow) throw txCreateShouldThrow;
                        const out = { id: 't-1', name: args.data.name, slug: args.data.slug };
                        txCalls.tenantCreate(args);
                        return out;
                    }),
                },
                tenantMembership: {
                    create: jest.fn(async (args: any) => {
                        txCalls.tenantMembershipCreate(args);
                        return { id: 'tm-1' };
                    }),
                },
                tenantOnboarding: {
                    create: jest.fn(async (args: any) => {
                        txCalls.tenantOnboardingCreate(args);
                        return { id: 'to-1' };
                    }),
                },
            };
            return cb(tx);
        }),
    };
    return { __esModule: true, default: prismaMock, prisma: prismaMock };
});

// Prisma.PrismaClientKnownRequestError shape — the source uses
// `instanceof` so we expose a real class.
class FakePrismaKnown extends Error {
    code: string;
    clientVersion = '0.0.0-test';
    constructor(code: string, message = 'fake') {
        super(message);
        this.code = code;
    }
}
jest.mock('@prisma/client', () => ({
    Prisma: {
        PrismaClientKnownRequestError: FakePrismaKnown,
    },
}));

import { createTenantUnderOrg } from '@/app-layer/usecases/org-tenants';
import { provisionAllOrgAdminsToTenant } from '@/app-layer/usecases/org-provisioning';
import { TENANT_TX_OPTIONS } from '@/lib/db/concurrency-limits';
import { ConflictError } from '@/lib/errors/types';
import prisma from '@/lib/prisma';

beforeEach(() => {
    provisionCalls.length = 0;
    warnCalls.length = 0;
    infoCalls.length = 0;
    provisionResult = { created: 0 };
    provisionShouldThrow = null;
    txCreateShouldThrow = null;
    txCalls.tenantCreate.mockClear();
    txCalls.tenantMembershipCreate.mockClear();
    txCalls.tenantOnboardingCreate.mockClear();
    moduleCalls.length = 0;
    planInputs.length = 0;
    mockPlan = { mode: 'LEGACY', granted: [], kept: [], optedOut: [] };
    mockPlanThrows = null;
    mockHeld = { full: [], readOnly: [], unseated: [] };
    mockHeldThrows = null;

    (provisionAllOrgAdminsToTenant as jest.Mock).mockImplementation(
        async (orgId: string, tenantId: string) => {
            provisionCalls.push({ orgId, tenantId });
            if (provisionShouldThrow) throw provisionShouldThrow;
            return provisionResult;
        },
    );
});

function orgCtx(overrides: Partial<any> = {}): import('@/app-layer/types').OrgContext {
    return {
        requestId: 'req-1',
        userId: 'u-1',
        organizationId: 'org-1',
        orgSlug: 'acme',
        // `OrgRole` is a Prisma enum — `as const` narrows the literal,
        // satisfying the OrgContext shape without pulling in @prisma/client
        // (which is heavy + mocked in this test).
        orgRole: 'ORG_ADMIN' as never,
        // The bag has to AGREE with the role above. It was `{}` while the role
        // said ORG_ADMIN, which only went unnoticed because nothing read it —
        // `createTenantUnderOrg` now asserts `canCreateTenants` (Infleqt Audit
        // 1a split creating from removing), and an admin whose permission bag
        // grants nothing is not a state the app produces.
        permissions: { canManageTenants: true, canCreateTenants: true } as never,
        ...overrides,
    };
}

describe('createTenantUnderOrg — authorization', () => {
    it('opens the transaction under the stated budget, not the 2 seconds Prisma waits by default', async () => {
        await createTenantUnderOrg(orgCtx(), { name: 'Acme', slug: 'acme' });
        expect(jest.mocked(prisma.$transaction)).toHaveBeenLastCalledWith(expect.any(Function), TENANT_TX_OPTIONS);
    });

    it('refuses a caller without canCreateTenants, before opening the transaction', async () => {
        // The route gate refuses over HTTP; this is the check that covers every
        // OTHER caller — a job, a script, the MCP surface. Deleting the assert
        // in the usecase leaves the route test green and this one red, which is
        // the whole point of asserting in both places.
        await expect(
            createTenantUnderOrg(orgCtx({ permissions: { canManageTenants: true, canCreateTenants: false } as never }), {
                name: 'Nope',
                slug: 'nope',
            }),
        ).rejects.toThrow(/permission/i);

        // Not merely "it threw" — nothing was created. A refusal that still ran
        // the transaction would mint a Tenant, an OWNER membership and a DEK.
        expect(txCalls.tenantCreate).not.toHaveBeenCalled();
    });
});

describe('createTenantUnderOrg — happy path', () => {
    it('creates tenant + OWNER membership + onboarding in one tx, then provisions org admins', async () => {
        provisionResult = { created: 3 };
        const out = await createTenantUnderOrg(orgCtx(), {
            name: ' New Tenant ',
            slug: ' New-Slug ',
        });
        // Name is trimmed; slug is trimmed + lower-cased BEFORE the
        // tenant row is written.
        expect(txCalls.tenantCreate).toHaveBeenCalledWith({
            data: expect.objectContaining({
                name: 'New Tenant',
                slug: 'new-slug',
                organizationId: 'org-1',
                encryptedDek: 'wrapped-dek-bytes',
            }),
            select: { id: true, name: true, slug: true },
        });
        // OWNER membership uses the same userId from ctx.
        expect(txCalls.tenantMembershipCreate).toHaveBeenCalledWith({
            data: {
                tenantId: 't-1',
                userId: 'u-1',
                role: 'OWNER',
                status: 'ACTIVE',
                // The creator joined by their own act.
                acceptedAt: expect.any(Date),
            },
        });
        expect(txCalls.tenantOnboardingCreate).toHaveBeenCalledWith({
            data: { tenantId: 't-1' },
        });
        // It waits for a connection as long as other writes do: Prisma's own two
        // seconds refused a workspace on a busy server.
        expect(jest.mocked(prisma.$transaction).mock.calls[0][1]).toEqual(TENANT_TX_OPTIONS);
        // Provisioning ran AFTER the tx, with the new tenantId.
        expect(provisionCalls).toEqual([{ orgId: 'org-1', tenantId: 't-1' }]);
        expect(out).toEqual({
            tenant: { id: 't-1', name: 'New Tenant', slug: 'new-slug' },
            provisionedAdmins: 3,
            access: { mode: 'LEGACY', creatorRole: 'OWNER', provisionedAdmins: 3, modules: [] },
        });
    });

    it('emits a structured info log on success with the operator-visible fields', async () => {
        provisionResult = { created: 2 };
        await createTenantUnderOrg(orgCtx(), { name: 'A', slug: 'a' });
        expect(infoCalls).toHaveLength(1);
        expect(infoCalls[0].msg).toBe('org-tenants.created');
        expect(infoCalls[0].fields).toMatchObject({
            organizationId: 'org-1',
            tenantId: 't-1',
            slug: 'a',
            creatorUserId: 'u-1',
            provisionedAdmins: 2,
            requestId: 'req-1',
        });
    });
});

describe('createTenantUnderOrg — error translation', () => {
    it('P2002 → ConflictError with the user-facing slug message', async () => {
        txCreateShouldThrow = new FakePrismaKnown('P2002', 'unique constraint');
        await expect(
            createTenantUnderOrg(orgCtx(), { name: 'X', slug: 'taken' }),
        ).rejects.toBeInstanceOf(ConflictError);
        await expect(
            createTenantUnderOrg(orgCtx(), { name: 'X', slug: 'taken' }),
        ).rejects.toThrow(/'taken' already exists/);
        // Provisioning never runs when the tx rejected.
        expect(provisionCalls).toHaveLength(0);
    });

    it('non-P2002 PrismaKnown errors bubble up unchanged', async () => {
        const original = new FakePrismaKnown('P2025', 'no such row');
        txCreateShouldThrow = original;
        await expect(
            createTenantUnderOrg(orgCtx(), { name: 'X', slug: 'y' }),
        ).rejects.toBe(original);
        expect(provisionCalls).toHaveLength(0);
    });

    it('generic Error from the tx bubbles up unchanged', async () => {
        const original = new Error('db unreachable');
        txCreateShouldThrow = original;
        await expect(
            createTenantUnderOrg(orgCtx(), { name: 'X', slug: 'y' }),
        ).rejects.toBe(original);
        expect(provisionCalls).toHaveLength(0);
    });
});

describe('createTenantUnderOrg — best-effort provisioning', () => {
    it('provisioning Error throws but tenant creation still succeeds + warn log emitted', async () => {
        provisionShouldThrow = new Error('provisioner down');
        const out = await createTenantUnderOrg(orgCtx(), { name: 'X', slug: 'y' });
        // Result still carries the created tenant; provisionedAdmins
        // defaults to 0 because the count was never set.
        expect(out.tenant.id).toBe('t-1');
        expect(out.provisionedAdmins).toBe(0);
        expect(warnCalls).toHaveLength(1);
        expect(warnCalls[0].msg).toBe('org-tenants.provision_after_create_failed');
        expect(warnCalls[0].fields.error).toContain('provisioner down');
    });

    it('provisioning throws a non-Error → warn log captures String(err)', async () => {
        provisionShouldThrow = 'not an Error' as any;
        const out = await createTenantUnderOrg(orgCtx(), { name: 'X', slug: 'y' });
        expect(out.tenant.id).toBe('t-1');
        expect(warnCalls[0].fields.error).toBe('not an Error');
    });

    it('successful tx + provisioned=0 still emits the structured info log', async () => {
        provisionResult = { created: 0 };
        await createTenantUnderOrg(orgCtx(), { name: 'X', slug: 'y' });
        expect(infoCalls[0].fields.provisionedAdmins).toBe(0);
    });
});

describe("createTenantUnderOrg — the workspace's modules (P12.3b)", () => {
    it('with no choice, plans every granted module before the tenant row, and switches nothing off', async () => {
        await createTenantUnderOrg(orgCtx(), { name: 'X', slug: 'y' });
        expect(planInputs).toEqual([{ organizationId: 'org-1', chosen: null }]);
        expect(moduleCalls).toEqual(['plan', 'tenant', 'apply', 'audit']);
    });

    it('passes the chosen modules to the plan, and reviews each granted module as the reader answers', async () => {
        provisionResult = { created: 1 };
        mockPlan = {
            mode: 'EXPLICIT',
            granted: ['CRM', 'ERP', 'PM'],
            kept: ['CRM', 'ERP'],
            optedOut: ['PM'],
        };
        mockHeld = { full: ['CRM'], readOnly: [], unseated: ['ERP'] };
        const out = await createTenantUnderOrg(orgCtx(), { name: 'X', slug: 'y', modules: ['CRM', 'ERP'] });
        expect(planInputs).toEqual([{ organizationId: 'org-1', chosen: ['CRM', 'ERP'] }]);
        expect(out.access).toEqual({
            mode: 'EXPLICIT',
            creatorRole: 'OWNER',
            provisionedAdmins: 1,
            modules: [
                { module: 'CRM', access: 'FULL' },
                { module: 'ERP', access: 'NEEDS_SEAT' },
                { module: 'PM', access: 'SWITCHED_OFF' },
            ],
        });
    });

    it('reads a read-only module and one not reachable yet apart', async () => {
        mockPlan = { mode: 'LEGACY', granted: ['CRM', 'ERP'], kept: ['CRM', 'ERP'], optedOut: [] };
        mockHeld = { full: [], readOnly: ['CRM'], unseated: [] };
        const out = await createTenantUnderOrg(orgCtx(), { name: 'X', slug: 'y' });
        expect(out.access?.modules).toEqual([
            { module: 'CRM', access: 'READ_ONLY' },
            { module: 'ERP', access: 'NOT_HELD' },
        ]);
    });

    it('a refused choice creates nothing and provisions nobody', async () => {
        mockPlanThrows = new ConflictError('This organization does not hold the ERP module.');
        await expect(createTenantUnderOrg(orgCtx(), { name: 'X', slug: 'y', modules: ['ERP'] })).rejects.toBe(
            mockPlanThrows,
        );
        expect(txCalls.tenantCreate).not.toHaveBeenCalled();
        expect(moduleCalls).toEqual(['plan']);
        expect(provisionCalls).toHaveLength(0);
    });

    it('a review that cannot be read leaves access null, logs a warning, and the workspace stands', async () => {
        mockHeldThrows = new Error('reader down');
        const out = await createTenantUnderOrg(orgCtx(), { name: 'X', slug: 'y' });
        expect(out.tenant.id).toBe('t-1');
        expect(out.access).toBeNull();
        expect(warnCalls.map((w) => w.msg)).toEqual(['org-tenants.access_review_failed']);
        expect(warnCalls[0].fields.error).toBe('reader down');
    });
});
