/**
 * The organization's module policy (Inflect Business P02.1b, decision D2),
 * against the real database: the platform operator's command and its
 * refusals, the one-way trigger, the server gates that read the mode (API and
 * page), the sign-in claim the edge reads, and the rule that revoking the last
 * grant leaves the organization explicit.
 */
import { PrismaClient } from '@prisma/client';
import type { JWT } from 'next-auth/jwt';
import { NextRequest } from 'next/server';
import { randomUUID } from 'crypto';

import { prismaTestClient } from '../helpers/db';
import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import { POST } from '@/app/api/admin/organizations/[slug]/module-policy/route';
import {
    MODULE_NOT_OFFERED_TO_EDITION,
    MODULE_POLICY_ONE_WAY,
    MODULE_POLICY_ORG_HAS_WORKSPACES,
    setOrganizationModuleGrantAsPlatform,
    setOrganizationModulePolicyAsPlatform,
} from '@/app-layer/usecases/org-module-grants';
import {
    assertModuleAdmitsRequest,
    explicitPolicyRefusesPage,
    readTenantModulePolicy,
} from '@/lib/server/module-grants.server';
import { applyMembershipClaims } from '@/auth';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const SUITE = randomUUID().slice(0, 8);
const ORG = {
    explicit: `policy-explicit-${SUITE}`, // made explicit while empty, then given a workspace
    legacy: `policy-legacy-${SUITE}`, // keeps a workspace, stays legacy
    deleted: `policy-deleted-${SUITE}`, // its only workspace is soft-deleted
    firm: `policy-firm-${SUITE}`, // audit edition
};
const T = {
    crm: `policy-crm-${SUITE}`, // created under ORG.explicit after the switch
    grc: `policy-grc-${SUITE}`, // under ORG.legacy
    gone: `policy-gone-${SUITE}`, // soft-deleted, under ORG.deleted
    alone: `policy-alone-${SUITE}`, // no organization
};
const orgIds: Record<string, string> = {};
let userId = '';
const email = `policy-user-${SUITE}@example.com`;
const KEY = `platform-key-${SUITE}-0123456789abcdef`;
const savedKey = process.env.PLATFORM_ADMIN_API_KEY;
const savedFlag = process.env.MODULE_PREVIEW_CRM_TENANTS;

const post = (slug: string, body: unknown, key: string | null = KEY) =>
    POST(
        new NextRequest(`http://localhost/api/admin/organizations/${slug}/module-policy`, {
            method: 'POST',
            headers: new Headers({
                'content-type': 'application/json',
                ...(key === null ? {} : { 'x-platform-admin-key': key }),
            }),
            body: JSON.stringify(body),
        }),
        { params: Promise.resolve({ slug }) },
    );
const auditRows = (slug: string) =>
    prisma.orgAuditLog.findMany({ where: { organizationId: orgIds[slug], action: 'ORG_MODULE_POLICY_EXPLICIT' } });
const modeOf = async (slug: string) =>
    (await prisma.organization.findUniqueOrThrow({ where: { id: orgIds[slug] }, select: { modulePolicy: true } })).modulePolicy;
const workspace = (slug: string) =>
    prisma.tenant.findUniqueOrThrow({ where: { id: slug }, select: { id: true, slug: true, organizationId: true } });
const gate = async (slug: string, pathname: string) =>
    assertModuleAdmitsRequest(await workspace(slug), new NextRequest(`http://localhost${pathname}`));

beforeAll(async () => {
    process.env.PLATFORM_ADMIN_API_KEY = KEY;
    process.env.MODULE_PREVIEW_CRM_TENANTS = Object.values(T).join(',');
    userId = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email) } })).id;
    for (const slug of Object.values(ORG)) {
        orgIds[slug] = (
            await prisma.organization.create({
                data: { name: slug, slug, ...(slug === ORG.firm ? { productEdition: 'AUDIT' } : {}) },
            })
        ).id;
    }
    await prisma.tenant.create({ data: { id: T.grc, name: T.grc, slug: T.grc, organizationId: orgIds[ORG.legacy] } });
    await prisma.tenant.create({
        data: { id: T.gone, name: T.gone, slug: T.gone, organizationId: orgIds[ORG.deleted], deletedAt: new Date() },
    });
    await prisma.tenant.create({ data: { id: T.alone, name: T.alone, slug: T.alone } });
});

afterAll(async () => {
    if (savedKey === undefined) delete process.env.PLATFORM_ADMIN_API_KEY;
    else process.env.PLATFORM_ADMIN_API_KEY = savedKey;
    if (savedFlag === undefined) delete process.env.MODULE_PREVIEW_CRM_TENANTS;
    else process.env.MODULE_PREVIEW_CRM_TENANTS = savedFlag;
    await prisma.tenantMembership.deleteMany({ where: { userId } });
    await deleteAuditRowsForTenants(prisma, Object.values(T));
    await prisma.tenant.deleteMany({ where: { id: { in: Object.values(T) } } });
    await deleteOrgAuditRowsForOrganizations(prisma, Object.values(orgIds));
    await prisma.organization.deleteMany({ where: { id: { in: Object.values(orgIds) } } });
    await deleteAuditRowsForUsers(prisma, [userId]);
    await prisma.user.deleteMany({ where: { id: userId } });
    await prisma.$disconnect();
});

describe('the platform operator sets an organization explicit', () => {
    it('every organization starts legacy', async () => {
        for (const slug of Object.values(ORG)) expect(await modeOf(slug)).toBe('LEGACY');
    });

    it('refuses a request without the platform key, and a mode it does not know', async () => {
        expect((await post(ORG.explicit, { mode: 'EXPLICIT' }, null)).status).toBe(401);
        expect((await post(ORG.explicit, { mode: 'GRC_ONLY' })).status).toBe(400);
        expect((await post(ORG.explicit, { mode: 'EXPLICIT', extra: true })).status).toBe(400);
        expect(await modeOf(ORG.explicit)).toBe('LEGACY');
    });

    it('refuses an organization with a workspace, live or awaiting purge, writing nothing', async () => {
        for (const slug of [ORG.legacy, ORG.deleted]) {
            await expect(setOrganizationModulePolicyAsPlatform({ organizationSlug: slug, mode: 'EXPLICIT' })).rejects.toMatchObject({
                status: 409,
                details: { reason: MODULE_POLICY_ORG_HAS_WORKSPACES },
            });
            expect(await modeOf(slug)).toBe('LEGACY');
            expect(await auditRows(slug)).toHaveLength(0);
        }
    });

    it('refuses an audit-edition organization (U16, proposed answer)', async () => {
        await expect(setOrganizationModulePolicyAsPlatform({ organizationSlug: ORG.firm, mode: 'EXPLICIT' })).rejects.toMatchObject({
            status: 409,
            details: { reason: MODULE_NOT_OFFERED_TO_EDITION },
        });
        expect(await modeOf(ORG.firm)).toBe('LEGACY');
    });

    it('sets an empty organization explicit, audited once, and a second call changes nothing', async () => {
        const res = await post(ORG.explicit, { mode: 'EXPLICIT' });
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ organizationSlug: ORG.explicit, mode: 'EXPLICIT', changed: true });
        expect(await modeOf(ORG.explicit)).toBe('EXPLICIT');
        const again = await setOrganizationModulePolicyAsPlatform({ organizationSlug: ORG.explicit, mode: 'EXPLICIT' });
        expect(again.changed).toBe(false);
        const rows = await auditRows(ORG.explicit);
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({ actorType: 'SYSTEM', actorUserId: null });
        expect(rows[0].detailsJson).toMatchObject({ from: 'LEGACY', to: 'EXPLICIT', by: 'platform-operator' });
    });

    it('is one-way: the command refuses LEGACY, and the trigger refuses it for any writer', async () => {
        await expect(setOrganizationModulePolicyAsPlatform({ organizationSlug: ORG.explicit, mode: 'LEGACY' })).rejects.toMatchObject({
            status: 409,
            details: { reason: MODULE_POLICY_ONE_WAY },
        });
        await expect(
            prisma.organization.update({ where: { id: orgIds[ORG.explicit] }, data: { modulePolicy: 'LEGACY' } }),
        ).rejects.toThrow(/MODULE_POLICY_ONE_WAY/);
        expect(await modeOf(ORG.explicit)).toBe('EXPLICIT');
        // LEGACY on a legacy organization is a no-op.
        const noop = await setOrganizationModulePolicyAsPlatform({ organizationSlug: ORG.legacy, mode: 'LEGACY' });
        expect(noop).toEqual({ organizationSlug: ORG.legacy, mode: 'LEGACY', changed: false });
    });
});

describe('the gates read the mode', () => {
    beforeAll(async () => {
        // A workspace made for CRM, after the switch.
        await prisma.tenant.create({ data: { id: T.crm, name: T.crm, slug: T.crm, organizationId: orgIds[ORG.explicit] } });
        await setOrganizationModuleGrantAsPlatform({ organizationSlug: ORG.explicit, module: 'CRM', granted: true });
    });

    it('reads explicit for the workspace, legacy for the others, with no organization read for an ungrouped one', async () => {
        expect(await readTenantModulePolicy({ organizationId: orgIds[ORG.explicit] })).toBe('EXPLICIT');
        expect(await readTenantModulePolicy({ tenantSlug: T.crm })).toBe('EXPLICIT');
        expect(await readTenantModulePolicy({ tenantSlug: T.grc })).toBe('LEGACY');
        expect(await readTenantModulePolicy({ tenantSlug: T.alone })).toBe('LEGACY');
        expect(await readTenantModulePolicy({ organizationId: null })).toBe('LEGACY');
        // A named organization that is not there is the narrower mode.
        expect(await readTenantModulePolicy({ organizationId: `missing-${SUITE}` })).toBe('EXPLICIT');
    });

    it('the API gate refuses GRC in an explicit workspace, admits the Platform and the granted module', async () => {
        await expect(gate(T.crm, `/api/t/${T.crm}/controls`)).rejects.toMatchObject({ status: 404 });
        await expect(gate(T.crm, `/api/t/${T.crm}/audits/cycles`)).rejects.toMatchObject({ status: 404 });
        await expect(gate(T.crm, `/api/controls`)).rejects.toMatchObject({ status: 404 });
        await expect(gate(T.crm, `/api/t/${T.crm}/tasks`)).resolves.toBeUndefined();
        await expect(gate(T.crm, `/api/tasks`)).resolves.toBeUndefined();
        await expect(gate(T.crm, `/api/t/${T.crm}/admin/members`)).resolves.toBeUndefined();
        await expect(gate(T.crm, `/api/t/${T.crm}/crm/accounts`)).resolves.toBeUndefined();
    });

    it('the API gate leaves a legacy workspace and an ungrouped one as they are', async () => {
        await expect(gate(T.grc, `/api/t/${T.grc}/controls`)).resolves.toBeUndefined();
        await expect(gate(T.alone, `/api/t/${T.alone}/controls`)).resolves.toBeUndefined();
        await expect(gate(T.grc, `/api/controls`)).resolves.toBeUndefined();
    });

    it('the page gate refuses a GRC page in an explicit workspace and nothing else', async () => {
        expect(await explicitPolicyRefusesPage(T.crm, `/t/${T.crm}/controls`)).toBe(true);
        expect(await explicitPolicyRefusesPage(T.crm, `/t/${T.crm}/dashboard`)).toBe(true);
        expect(await explicitPolicyRefusesPage(T.crm, null)).toBe(true);
        expect(await explicitPolicyRefusesPage(T.crm, `/t/${T.crm}/tasks`)).toBe(false);
        expect(await explicitPolicyRefusesPage(T.crm, `/t/${T.crm}/crm/accounts`)).toBe(false);
        expect(await explicitPolicyRefusesPage(T.grc, `/t/${T.grc}/controls`)).toBe(false);
        expect(await explicitPolicyRefusesPage(T.alone, null)).toBe(false);
    });

    it('the sign-in claim marks the explicit workspace, and only it', async () => {
        for (const t of [T.crm, T.grc, T.alone]) {
            await prisma.tenantMembership.create({ data: { userId, tenantId: t, role: 'ADMIN', status: 'ACTIVE' } });
        }
        const token = { email } as unknown as JWT;
        await applyMembershipClaims(token);
        const bySlug = new Map((token.memberships ?? []).map((m) => [m.slug, m]));
        expect(bySlug.get(T.crm)?.modules).toBe('EXPLICIT');
        expect(bySlug.get(T.grc)).not.toHaveProperty('modules');
        expect(bySlug.get(T.alone)).not.toHaveProperty('modules');
    });

    it('revoking the last grant leaves the organization explicit: the Platform alone, never GRC', async () => {
        await setOrganizationModuleGrantAsPlatform({ organizationSlug: ORG.explicit, module: 'CRM', granted: false });
        expect(await modeOf(ORG.explicit)).toBe('EXPLICIT');
        await expect(gate(T.crm, `/api/t/${T.crm}/crm/accounts`)).rejects.toMatchObject({ status: 404 });
        await expect(gate(T.crm, `/api/t/${T.crm}/controls`)).rejects.toMatchObject({ status: 404 });
        await expect(gate(T.crm, `/api/t/${T.crm}/tasks`)).resolves.toBeUndefined();
    });
});
