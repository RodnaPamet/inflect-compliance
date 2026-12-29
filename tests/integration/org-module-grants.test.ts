/**
 * Module grants on the organization, with a per-workspace opt-out (Inflect
 * Business P02.1, owner decision U26), against the real database: the platform
 * operator's grant command and its audit rows, the organization admin's
 * per-workspace switch and its audit rows, the server reader that both decide,
 * the API gate behind it, and the opt-out table's tenant isolation with RLS
 * live.
 */
import { PrismaClient } from '@prisma/client';
import { NextRequest } from 'next/server';
import { randomUUID } from 'crypto';

import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import {
    deleteAuditRowsForTenants,
    deleteAuditRowsForUsers,
    deleteOrgAuditRowsForOrganizations,
} from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import { POST } from '@/app/api/admin/organizations/[slug]/modules/route';
import {
    MODULE_COMBINATION_NOT_OFFERED,
    MODULE_NOT_OFFERED_TO_EDITION,
    getOrgModuleSettings,
    setOrganizationModuleGrantAsPlatform,
    setWorkspaceModuleOptOut,
} from '@/app-layer/usecases/org-module-grants';
import { assertModuleAdmitsRequest, readHeldModules } from '@/lib/server/module-grants.server';
import { runInTenantContext } from '@/lib/db/rls-middleware';
import { getOrgPermissions } from '@/lib/permissions';
import type { OrgContext } from '@/app-layer/types';
import type { OrgRole } from '@prisma/client';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const SUITE = randomUUID().slice(0, 8);
const ORG = `modules-org-${SUITE}`;
const OTHER = `modules-other-${SUITE}`;
const FIRM = `modules-firm-${SUITE}`;
const T = {
    a: `modules-a-${SUITE}`, // under ORG
    b: `modules-b-${SUITE}`, // under ORG
    c: `modules-c-${SUITE}`, // under OTHER
    alone: `modules-alone-${SUITE}`, // no organization
};
const orgIds: Record<string, string> = {};
let adminUserId = '';
const KEY = `platform-key-${SUITE}-0123456789abcdef`;
const savedKey = process.env.PLATFORM_ADMIN_API_KEY;
const savedFlags = {
    crm: process.env.MODULE_PREVIEW_CRM_TENANTS,
    erp: process.env.MODULE_PREVIEW_ERP_TENANTS,
    pm: process.env.MODULE_PREVIEW_PM_TENANTS,
};

const post = (slug: string, body: unknown, key: string | null = KEY) =>
    POST(
        new NextRequest(`http://localhost/api/admin/organizations/${slug}/modules`, {
            method: 'POST',
            headers: new Headers({
                'content-type': 'application/json',
                ...(key === null ? {} : { 'x-platform-admin-key': key }),
            }),
            body: JSON.stringify(body),
        }),
        { params: Promise.resolve({ slug }) },
    );
const auditRows = (slug: string, action: string) =>
    prisma.orgAuditLog.findMany({ where: { organizationId: orgIds[slug], action: action as never }, orderBy: { occurredAt: 'asc' } });
const workspace = (slug: string) =>
    prisma.tenant.findUniqueOrThrow({ where: { id: slug }, select: { id: true, slug: true, organizationId: true } });
const held = async (slug: string) => readHeldModules(await workspace(slug));
const orgCtx = (slug: string, orgRole: OrgRole): OrgContext => ({
    requestId: `req-${SUITE}`,
    userId: adminUserId,
    organizationId: orgIds[slug],
    orgSlug: slug,
    orgRole,
    permissions: getOrgPermissions(orgRole),
});

beforeAll(async () => {
    process.env.PLATFORM_ADMIN_API_KEY = KEY;
    const email = `modules-admin-${SUITE}@example.com`;
    adminUserId = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email) } })).id;
    // The release flag names every workspace here, so the grant decides.
    process.env.MODULE_PREVIEW_CRM_TENANTS = Object.values(T).join(',');
    process.env.MODULE_PREVIEW_ERP_TENANTS = Object.values(T).join(',');
    process.env.MODULE_PREVIEW_PM_TENANTS = Object.values(T).join(',');
    for (const slug of [ORG, OTHER, FIRM]) {
        orgIds[slug] = (
            await prisma.organization.create({
                data: { name: slug, slug, ...(slug === FIRM ? { productEdition: 'AUDIT' } : {}) },
            })
        ).id;
    }
    const parent: Record<string, string | null> = { [T.a]: orgIds[ORG], [T.b]: orgIds[ORG], [T.c]: orgIds[OTHER], [T.alone]: null };
    for (const t of Object.values(T)) {
        await prisma.tenant.create({ data: { id: t, name: t, slug: t, organizationId: parent[t] } });
    }
});

afterAll(async () => {
    if (savedKey === undefined) delete process.env.PLATFORM_ADMIN_API_KEY;
    else process.env.PLATFORM_ADMIN_API_KEY = savedKey;
    if (savedFlags.crm === undefined) delete process.env.MODULE_PREVIEW_CRM_TENANTS;
    else process.env.MODULE_PREVIEW_CRM_TENANTS = savedFlags.crm;
    if (savedFlags.erp === undefined) delete process.env.MODULE_PREVIEW_ERP_TENANTS;
    else process.env.MODULE_PREVIEW_ERP_TENANTS = savedFlags.erp;
    if (savedFlags.pm === undefined) delete process.env.MODULE_PREVIEW_PM_TENANTS;
    else process.env.MODULE_PREVIEW_PM_TENANTS = savedFlags.pm;
    await deleteAuditRowsForTenants(prisma, Object.values(T));
    await prisma.tenant.deleteMany({ where: { id: { in: Object.values(T) } } });
    await deleteOrgAuditRowsForOrganizations(prisma, Object.values(orgIds));
    await prisma.organization.deleteMany({ where: { id: { in: Object.values(orgIds) } } });
    await deleteAuditRowsForUsers(prisma, [adminUserId]);
    await prisma.user.deleteMany({ where: { id: adminUserId } });
    await prisma.$disconnect();
});

describe('before any grant, nothing is held', () => {
    it('a workspace the flag names holds nothing without its organization’s grant', async () => {
        expect(await held(T.a)).toEqual([]);
        expect(await held(T.alone)).toEqual([]);
    });
});

describe('the platform operator grants a module to an organization', () => {
    it('refuses a request without the platform key, and a module it does not know', async () => {
        expect((await post(ORG, { module: 'CRM', granted: true }, null)).status).toBe(401);
        expect((await post(ORG, { module: 'CRM', granted: true }, 'not-the-key')).status).toBe(401);
        expect((await post(ORG, { module: 'GRC', granted: true })).status).toBe(400);
        expect((await post(ORG, { module: 'CRM', granted: true, extra: 1 })).status).toBe(400);
        expect((await post(`missing-${SUITE}`, { module: 'CRM', granted: true })).status).toBe(404);
        expect(await auditRows(ORG, 'ORG_MODULE_GRANTED')).toHaveLength(0);
    });

    it('grants CRM: every workspace of the organization holds it, no other organization’s does', async () => {
        const res = await post(ORG, { module: 'CRM', granted: true });
        expect(res.status).toBe(200);
        expect(await res.json()).toMatchObject({ module: 'CRM', granted: true, changed: true, workspaceCount: 2 });
        expect(await held(T.a)).toEqual(['CRM']);
        expect(await held(T.b)).toEqual(['CRM']);
        expect(await held(T.c)).toEqual([]);
        const rows = await auditRows(ORG, 'ORG_MODULE_GRANTED');
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({ actorType: 'SYSTEM', actorUserId: null });
        expect(rows[0].detailsJson).toMatchObject({ module: 'CRM', by: 'platform-operator', workspaceCount: 2 });
    });

    it('a second grant changes nothing and writes nothing', async () => {
        const res = await setOrganizationModuleGrantAsPlatform({ organizationSlug: ORG, module: 'CRM', granted: true });
        expect(res.changed).toBe(false);
        expect(await auditRows(ORG, 'ORG_MODULE_GRANTED')).toHaveLength(1);
    });

    it('withdraws it, and grants it again in place', async () => {
        const revoked = await setOrganizationModuleGrantAsPlatform({ organizationSlug: ORG, module: 'CRM', granted: false });
        expect(revoked.changed).toBe(true);
        expect(await held(T.a)).toEqual([]);
        expect(
            (await setOrganizationModuleGrantAsPlatform({ organizationSlug: ORG, module: 'CRM', granted: false })).changed,
        ).toBe(false);
        expect(await auditRows(ORG, 'ORG_MODULE_REVOKED')).toHaveLength(1);

        const regranted = await setOrganizationModuleGrantAsPlatform({ organizationSlug: ORG, module: 'CRM', granted: true });
        expect(regranted.changed).toBe(true);
        expect(await held(T.a)).toEqual(['CRM']);
        expect(await prisma.organizationModuleGrant.count({ where: { organizationId: orgIds[ORG] } })).toBe(1);
        expect(await auditRows(ORG, 'ORG_MODULE_GRANTED')).toHaveLength(2);
    });

    it('refuses an audit-edition organization, writing nothing (U16, proposed answer)', async () => {
        await expect(
            setOrganizationModuleGrantAsPlatform({ organizationSlug: FIRM, module: 'ERP', granted: true }),
        ).rejects.toMatchObject({ status: 409, details: { reason: MODULE_NOT_OFFERED_TO_EDITION } });
        expect((await post(FIRM, { module: 'CRM', granted: true })).status).toBe(409);
        expect(await prisma.organizationModuleGrant.count({ where: { organizationId: orgIds[FIRM] } })).toBe(0);
        expect(await auditRows(FIRM, 'ORG_MODULE_GRANTED')).toHaveLength(0);
    });

    it('a revocation is never earlier than its grant, for any writer (CHECK)', async () => {
        await expect(
            prisma.organizationModuleGrant.updateMany({
                where: { organizationId: orgIds[ORG], module: 'CRM' },
                data: { revokedAt: new Date('2000-01-01T00:00:00Z') },
            }),
        ).rejects.toThrow();
    });
});

describe('an organization admin switches a module off for one workspace', () => {
    it('a reader of the organization may not', async () => {
        await expect(
            setWorkspaceModuleOptOut(orgCtx(ORG, 'ORG_READER'), { tenantSlug: T.a, module: 'CRM', optedOut: true }),
        ).rejects.toMatchObject({ status: 403 });
        expect(await held(T.a)).toEqual(['CRM']);
    });

    it('switches CRM off for one workspace only, audited, and idempotent', async () => {
        const res = await setWorkspaceModuleOptOut(orgCtx(ORG, 'ORG_ADMIN'), { tenantSlug: T.a, module: 'CRM', optedOut: true });
        expect(res).toMatchObject({ tenantSlug: T.a, optedOut: true, changed: true });
        expect(await held(T.a)).toEqual([]);
        expect(await held(T.b)).toEqual(['CRM']);
        expect(
            (await setWorkspaceModuleOptOut(orgCtx(ORG, 'ORG_OWNER'), { tenantSlug: T.a, module: 'CRM', optedOut: true })).changed,
        ).toBe(false);
        const rows = await auditRows(ORG, 'ORG_MODULE_WORKSPACE_OPTED_OUT');
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({ actorType: 'USER', actorUserId: adminUserId });
        expect(rows[0].detailsJson).toMatchObject({ module: 'CRM', tenantId: T.a, tenantSlug: T.a });
    });

    it('the settings read shows the grant and each workspace’s switches', async () => {
        const settings = await getOrgModuleSettings(orgCtx(ORG, 'ORG_READER'));
        expect(settings.granted).toEqual(['CRM']);
        expect(settings.canManage).toBe(false);
        expect(settings.workspaces).toEqual([
            { tenantSlug: T.a, name: T.a, optedOut: ['CRM'] },
            { tenantSlug: T.b, name: T.b, optedOut: [] },
        ]);
    });

    it('the API gate follows the switch, on the real database', async () => {
        const req = (slug: string) => new NextRequest(`http://localhost/api/t/${slug}/crm/accounts`);
        await expect(assertModuleAdmitsRequest(await workspace(T.a), req(T.a))).rejects.toMatchObject({ status: 404 });
        await expect(assertModuleAdmitsRequest(await workspace(T.b), req(T.b))).resolves.toBeUndefined();
    });

    it('refuses a workspace of another organization, as it refuses an unknown one', async () => {
        await expect(
            setWorkspaceModuleOptOut(orgCtx(ORG, 'ORG_ADMIN'), { tenantSlug: T.c, module: 'CRM', optedOut: true }),
        ).rejects.toMatchObject({ status: 404 });
        await expect(
            setWorkspaceModuleOptOut(orgCtx(ORG, 'ORG_ADMIN'), { tenantSlug: `missing-${SUITE}`, module: 'CRM', optedOut: true }),
        ).rejects.toMatchObject({ status: 404 });
        expect(await prisma.tenantModuleOptOut.count({ where: { tenantId: T.c } })).toBe(0);
    });

    it('switching a module on gives nothing the organization was not granted', async () => {
        const res = await setWorkspaceModuleOptOut(orgCtx(ORG, 'ORG_ADMIN'), { tenantSlug: T.b, module: 'ERP', optedOut: false });
        expect(res.changed).toBe(false);
        expect(await held(T.b)).toEqual(['CRM']);
    });

    it('switches it back on, audited', async () => {
        const res = await setWorkspaceModuleOptOut(orgCtx(ORG, 'ORG_ADMIN'), { tenantSlug: T.a, module: 'CRM', optedOut: false });
        expect(res.changed).toBe(true);
        expect(await held(T.a)).toEqual(['CRM']);
        expect(await auditRows(ORG, 'ORG_MODULE_WORKSPACE_OPTED_IN')).toHaveLength(1);
    });
});

describe('TenantModuleOptOut — tenant isolation with RLS live', () => {
    const ctxOf = (tenantId: string) => makeRequestContext('OWNER', { tenantId, role: 'OWNER' });

    beforeAll(async () => {
        await prisma.tenantModuleOptOut.create({ data: { tenantId: T.a, module: 'ERP' } });
    });

    it('A reads its own opt-out (positive control)', async () => {
        const rows = await runInTenantContext(ctxOf(T.a), (db) => db.tenantModuleOptOut.findMany({ where: {} }));
        expect(rows.map((r) => [r.tenantId, r.module])).toEqual([[T.a, 'ERP']]);
    });

    it('B reads none of A’s opt-outs', async () => {
        const rows = await runInTenantContext(ctxOf(T.b), (db) => db.tenantModuleOptOut.findMany({ where: {} }));
        expect(rows).toEqual([]);
    });

    it('B cannot write an opt-out into A, nor remove A’s', async () => {
        await expect(
            runInTenantContext(ctxOf(T.b), (db) => db.tenantModuleOptOut.create({ data: { tenantId: T.a, module: 'CRM' } })),
        ).rejects.toThrow();
        const removed = await runInTenantContext(ctxOf(T.b), (db) =>
            db.tenantModuleOptOut.deleteMany({ where: { tenantId: T.a } }),
        );
        expect(removed.count).toBe(0);
        expect(await prisma.tenantModuleOptOut.count({ where: { tenantId: T.a } })).toBe(1);
    });
});

describe('PM, Islestone’s module, is granted like any other (P3; decision 836)', () => {
    const reason = async (p: Promise<unknown>) => {
        try {
            await p;
            return 'no refusal';
        } catch (err) {
            return (err as { details?: { reason?: string } }).details?.reason ?? String(err);
        }
    };

    it('grants PM through the route and withdraws it, audited, the workspace holding it between', async () => {
        const res = await post(OTHER, { module: 'PM', granted: true });
        expect(res.status).toBe(200);
        expect(await res.json()).toMatchObject({ module: 'PM', granted: true, changed: true, workspaceCount: 1 });
        expect(await held(T.c)).toEqual(['PM']);
        expect((await auditRows(OTHER, 'ORG_MODULE_GRANTED')).map((r) => (r.detailsJson as { module: string }).module)).toEqual(['PM']);

        const again = await setOrganizationModuleGrantAsPlatform({ organizationSlug: OTHER, module: 'PM', granted: true });
        expect(again.changed).toBe(false);
        expect(await auditRows(OTHER, 'ORG_MODULE_GRANTED')).toHaveLength(1);
    });

    it('a workspace switches PM off and on again', async () => {
        const ctx = orgCtx(OTHER, 'ORG_ADMIN');
        expect((await setWorkspaceModuleOptOut(ctx, { tenantSlug: T.c, module: 'PM', optedOut: true })).changed).toBe(true);
        expect(await held(T.c)).toEqual([]);
        expect((await setWorkspaceModuleOptOut(ctx, { tenantSlug: T.c, module: 'PM', optedOut: false })).changed).toBe(true);
        expect(await held(T.c)).toEqual(['PM']);
    });

    it('refuses CRM or ERP beside PM, and PM beside CRM, writing nothing', async () => {
        expect(await reason(setOrganizationModuleGrantAsPlatform({ organizationSlug: OTHER, module: 'CRM', granted: true }))).toBe(
            MODULE_COMBINATION_NOT_OFFERED,
        );
        expect((await post(OTHER, { module: 'ERP', granted: true })).status).toBe(409);
        // ORG holds CRM from the suite above.
        expect(await held(T.a)).toContain('CRM');
        expect(await reason(setOrganizationModuleGrantAsPlatform({ organizationSlug: ORG, module: 'PM', granted: true }))).toBe(
            MODULE_COMBINATION_NOT_OFFERED,
        );
        expect(await prisma.organizationModuleGrant.count({ where: { organizationId: orgIds[ORG], module: 'PM' } })).toBe(0);
        expect(
            await prisma.organizationModuleGrant.count({ where: { organizationId: orgIds[OTHER], module: { in: ['CRM', 'ERP'] } } }),
        ).toBe(0);
    });

    it('a grant waits for another grant on the organization, then reads what it wrote', async () => {
        await setOrganizationModuleGrantAsPlatform({ organizationSlug: OTHER, module: 'PM', granted: false });
        let releaseHolder!: () => void;
        const holderReleased = new Promise<void>((r) => (releaseHolder = r));
        let holderLocked!: () => void;
        const locked = new Promise<void>((r) => (holderLocked = r));
        // Another grant in flight: it holds the organization's grant lock and
        // has written CRM, not yet committed.
        const holder = prisma.$transaction(
            async (tx) => {
                await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`org-module-grant:${orgIds[OTHER]}`}))`;
                await tx.organizationModuleGrant.create({ data: { organizationId: orgIds[OTHER], module: 'CRM', grantedAt: new Date() } });
                holderLocked();
                await holderReleased;
            },
            { timeout: 30_000 },
        );
        await locked;
        let settled = false;
        const pm = reason(setOrganizationModuleGrantAsPlatform({ organizationSlug: OTHER, module: 'PM', granted: true })).finally(() => {
            settled = true;
        });
        await new Promise((r) => setTimeout(r, 500));
        expect(settled).toBe(false);
        releaseHolder();
        await holder;
        expect(await pm).toBe(MODULE_COMBINATION_NOT_OFFERED);
        expect(await prisma.organizationModuleGrant.count({ where: { organizationId: orgIds[OTHER], module: 'PM', revokedAt: null } })).toBe(0);
        await setOrganizationModuleGrantAsPlatform({ organizationSlug: OTHER, module: 'CRM', granted: false });
    });

    it('withdrawing never asks the combination', async () => {
        expect(await reason(setOrganizationModuleGrantAsPlatform({ organizationSlug: ORG, module: 'PM', granted: false }))).toBe(
            'no refusal',
        );
    });

    it('refuses PM to an audit-edition organization (D14)', async () => {
        expect(await reason(setOrganizationModuleGrantAsPlatform({ organizationSlug: FIRM, module: 'PM', granted: true }))).toBe(
            MODULE_NOT_OFFERED_TO_EDITION,
        );
        expect(await prisma.organizationModuleGrant.count({ where: { organizationId: orgIds[FIRM] } })).toBe(0);
    });
});
