/**
 * A MEMBERSHIP'S RESTRICTED ACCESS (Inflect Business P02.1c; U20) — payroll,
 * bank and treasury keys no role carries, OWNER and ADMIN included, that an
 * OWNER grants to a membership. Proved on real rows, with every context
 * resolved by the real `resolveTenantContext`.
 *
 * The route's literal `requirePermission('admin.owner_management')` is the
 * first gate. This file is the usecase's own gate, which a second caller of
 * the function meets (the key, the BUILT-IN role, a person), what adding needs
 * (an active, non-confined member of a workspace holding ERP), the audit row,
 * the conditional write, the two CHECKs, and that the grant reaches the
 * request context and nothing else does.
 */
import { MembershipStatus, PrismaClient, Role } from '@prisma/client';

import { prismaTestClient, resetDatabase } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import { resolveTenantContext } from '@/lib/tenant-context';
import { getPermissionsForRole, permissionsForMembership, withHeldModules } from '@/lib/permissions';
import {
    RESTRICTED_ACCESS_CONFINED_ROLE,
    RESTRICTED_ACCESS_MEMBER_NOT_ACTIVE,
    RESTRICTED_ACCESS_MODULE_NOT_HELD,
    setMembershipRestrictedAccess,
} from '@/app-layer/usecases/membership-restricted-access';
import { AppError, ForbiddenError, NotFoundError } from '@/lib/errors/types';
import type { RequestContext } from '@/app-layer/types';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(60_000);

const SUITE = 'restricted-access';
const ORG = `${SUITE}-org`;
const T1 = `${SUITE}-one`;
const T2 = `${SUITE}-two`;
/** A workspace of the same organization that the flag does not name: it holds no ERP. */
const NO_ERP = `${SUITE}-no-erp`;
const TENANTS = [T1, T2, NO_ERP];

type Person = 'ownerA' | 'ownerB' | 'admin' | 'adminWithKey' | 'editor' | 'deactivated' | 'auditor' | 'client';
const PEOPLE: Person[] = ['ownerA', 'ownerB', 'admin', 'adminWithKey', 'editor', 'deactivated', 'auditor', 'client'];
const ROLE: Record<Person, Role> = {
    ownerA: Role.OWNER,
    ownerB: Role.OWNER,
    admin: Role.ADMIN,
    adminWithKey: Role.ADMIN,
    editor: Role.EDITOR,
    deactivated: Role.EDITOR,
    auditor: 'EXTERNAL_AUDITOR' as Role,
    client: 'CLIENT' as Role,
};

const users: Record<string, Record<Person, string>> = {};
const memberships: Record<string, Record<Person, string>> = {};
const contexts: Record<string, Record<Person, RequestContext>> = {};
const emailOf = (tenantId: string, who: Person) => `${who}@${tenantId}.test`;
const ctxAs = (tenantId: string, who: Person) => contexts[tenantId][who];
const accessOf = async (tenantId: string, who: Person) =>
    (await prisma.tenantMembership.findUniqueOrThrow({ where: { id: memberships[tenantId][who] } })).restrictedAccess;
const auditRows = (tenantId: string, membershipId: string) =>
    prisma.auditLog.findMany({
        where: { tenantId, entityId: membershipId, action: 'MEMBER_RESTRICTED_ACCESS_CHANGED' },
        orderBy: { createdAt: 'asc' },
    });
const reasonOf = async (p: Promise<unknown>) => {
    try {
        await p;
        return 'RESOLVED';
    } catch (e) {
        const details = (e as AppError).details as { reason?: string } | undefined;
        return details?.reason ?? (e as Error).name;
    }
};

const savedFlag = process.env.MODULE_PREVIEW_ERP_TENANTS;

async function clearOwnRows(): Promise<void> {
    await deleteAuditRowsForTenants(prisma, TENANTS);
    await prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
        await tx.$executeRawUnsafe(`DELETE FROM "TenantMembership" WHERE "tenantId" = ANY($1::text[])`, TENANTS);
    });
    await prisma.tenantCustomRole.deleteMany({ where: { tenantId: { in: TENANTS } } });
    await prisma.user.deleteMany({
        where: { emailHash: { in: TENANTS.flatMap((tn) => PEOPLE.map((p) => hashForLookup(emailOf(tn, p)))) } },
    });
    await prisma.tenant.deleteMany({ where: { id: { in: TENANTS } } });
    await prisma.organization.deleteMany({ where: { slug: ORG } });
}

beforeAll(async () => {
    await resetDatabase(prisma);
    await clearOwnRows();
    process.env.MODULE_PREVIEW_ERP_TENANTS = [T1, T2].join(',');
    const org = await prisma.organization.create({ data: { name: ORG, slug: ORG } });
    await prisma.organizationModuleGrant.create({ data: { organizationId: org.id, module: 'ERP' } });
    for (const tenantId of TENANTS) {
        await prisma.tenant.create({ data: { id: tenantId, name: tenantId, slug: tenantId, organizationId: org.id } });
        const ownerKeyRole = await prisma.tenantCustomRole.create({
            data: {
                tenantId,
                name: 'Owner-key delegate',
                baseRole: Role.ADMIN,
                // A stored role stating the restricted keys true, as a hand-written
                // row could: it must grant none of them.
                permissionsJson: {
                    admin: { owner_management: true },
                    erp: { payroll_view: true, bank_view: true, treasury_view: true, medical_view: true },
                },
            },
        });
        users[tenantId] = {} as Record<Person, string>;
        memberships[tenantId] = {} as Record<Person, string>;
        for (const who of PEOPLE) {
            const email = emailOf(tenantId, who);
            const user = await prisma.user.create({ data: { email, emailHash: hashForLookup(email) } });
            users[tenantId][who] = user.id;
            const m = await prisma.tenantMembership.create({
                data: {
                    tenantId,
                    userId: user.id,
                    role: ROLE[who],
                    status: who === 'deactivated' ? MembershipStatus.DEACTIVATED : MembershipStatus.ACTIVE,
                    customRoleId: who === 'adminWithKey' ? ownerKeyRole.id : null,
                    clientLevel: who === 'client' ? 'MANAGER' : null,
                },
            });
            memberships[tenantId][who] = m.id;
        }
        contexts[tenantId] = {} as Record<Person, RequestContext>;
        for (const who of PEOPLE) {
            if (who === 'deactivated' || who === 'auditor' || who === 'client') continue;
            const resolved = await resolveTenantContext({ tenantId }, users[tenantId][who]);
            contexts[tenantId][who] = makeRequestContext(resolved.role, {
                tenantId,
                tenantSlug: tenantId,
                userId: users[tenantId][who],
                permissions: resolved.permissions,
                appPermissions: resolved.appPermissions,
            });
        }
    }
});

beforeEach(async () => {
    await deleteAuditRowsForTenants(prisma, TENANTS);
    await prisma.tenantMembership.updateMany({ where: { tenantId: { in: TENANTS } }, data: { restrictedAccess: [] } });
});

afterAll(async () => {
    await clearOwnRows();
    if (savedFlag === undefined) delete process.env.MODULE_PREVIEW_ERP_TENANTS;
    else process.env.MODULE_PREVIEW_ERP_TENANTS = savedFlag;
    await prisma.$disconnect();
});

describe('no role reaches a restricted key', () => {
    it.each(['ownerA', 'admin', 'adminWithKey', 'editor'] as Person[])('%s resolves every restricted key false', async (who) => {
        const resolved = await resolveTenantContext({ tenantId: T1 }, users[T1][who]);
        expect(resolved.appPermissions.erp).toEqual({ payroll_view: false, bank_view: false, treasury_view: false, medical_view: false });
    });
});

describe('the gate', () => {
    it('refuses an ADMIN, and an ADMIN whose custom role carries the owner key', async () => {
        for (const who of ['admin', 'adminWithKey'] as Person[]) {
            await expect(
                setMembershipRestrictedAccess(ctxAs(T1, who), memberships[T1].editor, { keys: ['erp.payroll_view'] }),
            ).rejects.toBeInstanceOf(ForbiddenError);
        }
        expect(await accessOf(T1, 'editor')).toEqual([]);
    });

    it('refuses an OWNER speaking through an API key, an agent or a job', async () => {
        const base = ctxAs(T1, 'ownerA');
        for (const ctx of [
            { ...base, apiKeyId: 'key-1' },
            { ...base, agentId: 'agent-1' },
            { ...base, actorType: 'JOB' as const },
        ]) {
            await expect(
                setMembershipRestrictedAccess(ctx, memberships[T1].editor, { keys: ['erp.payroll_view'] }),
            ).rejects.toBeInstanceOf(ForbiddenError);
        }
    });

    it('refuses an unknown key and an undeclared member of the body', async () => {
        for (const body of [{ keys: ['erp.salary'] }, { keys: ['admin.manage'] }, { keys: [], extra: 1 }, {}]) {
            expect(await reasonOf(setMembershipRestrictedAccess(ctxAs(T1, 'ownerA'), memberships[T1].editor, body))).toBe(
                'ValidationError',
            );
        }
    });

    it("never reaches another workspace's membership", async () => {
        await expect(
            setMembershipRestrictedAccess(ctxAs(T1, 'ownerA'), memberships[T2].editor, { keys: ['erp.payroll_view'] }),
        ).rejects.toBeInstanceOf(NotFoundError);
        expect(await accessOf(T2, 'editor')).toEqual([]);
    });
});

describe('an OWNER grants and takes away', () => {
    it('grants, writes one audit row naming the member by id, and the request context carries it', async () => {
        const result = await setMembershipRestrictedAccess(ctxAs(T1, 'ownerA'), memberships[T1].editor, {
            keys: ['erp.bank_view', 'erp.payroll_view', 'erp.payroll_view'],
        });
        expect(result).toMatchObject({
            changed: true,
            restrictedAccess: ['erp.payroll_view', 'erp.bank_view'],
            added: ['erp.payroll_view', 'erp.bank_view'],
            removed: [],
        });
        expect(await accessOf(T1, 'editor')).toEqual(['erp.payroll_view', 'erp.bank_view']);

        const rows = await auditRows(T1, memberships[T1].editor);
        expect(rows).toHaveLength(1);
        const details = rows[0].detailsJson as Record<string, unknown>;
        expect(details).toMatchObject({
            targetUserId: users[T1].editor,
            added: ['erp.payroll_view', 'erp.bank_view'],
            removed: [],
            ownMembership: false,
        });
        expect(JSON.stringify(rows[0])).not.toContain(emailOf(T1, 'editor'));

        const resolved = await resolveTenantContext({ tenantId: T1 }, users[T1].editor);
        expect(resolved.appPermissions.erp).toEqual({ payroll_view: true, bank_view: true, treasury_view: false, medical_view: false });
        // The grant adds the restricted keys and nothing else of the role moves.
        // The workspace holds ERP alone, so the role's CRM keys read off here.
        expect({ ...resolved.appPermissions, erp: null }).toEqual({
            ...withHeldModules(getPermissionsForRole(Role.EDITOR), ['ERP']),
            erp: null,
        });
        const row = await prisma.tenantMembership.findUniqueOrThrow({
            where: { id: memberships[T1].editor },
            include: { customRole: true },
        });
        expect(permissionsForMembership(row).erp.payroll_view).toBe(true);
    });

    it('takes away, and setting the same set again writes nothing', async () => {
        await setMembershipRestrictedAccess(ctxAs(T1, 'ownerA'), memberships[T1].editor, { keys: ['erp.treasury_view'] });
        const again = await setMembershipRestrictedAccess(ctxAs(T1, 'ownerA'), memberships[T1].editor, {
            keys: ['erp.treasury_view'],
        });
        expect(again.changed).toBe(false);
        const removed = await setMembershipRestrictedAccess(ctxAs(T1, 'ownerB'), memberships[T1].editor, { keys: [] });
        expect(removed).toMatchObject({ changed: true, added: [], removed: ['erp.treasury_view'] });
        expect(await accessOf(T1, 'editor')).toEqual([]);
        expect(await auditRows(T1, memberships[T1].editor)).toHaveLength(2);
    });

    it('lets an OWNER grant their own membership, and the audit row says so', async () => {
        const result = await setMembershipRestrictedAccess(ctxAs(T1, 'ownerA'), memberships[T1].ownerA, {
            keys: ['erp.payroll_view'],
        });
        expect(result.changed).toBe(true);
        const [row] = await auditRows(T1, memberships[T1].ownerA);
        expect((row.detailsJson as Record<string, unknown>).ownMembership).toBe(true);
        const resolved = await resolveTenantContext({ tenantId: T1 }, users[T1].ownerA);
        expect(resolved.appPermissions.erp.payroll_view).toBe(true);
    });

    it('grants an ADMIN, and a custom role stating the keys still grants nothing by itself', async () => {
        expect((await resolveTenantContext({ tenantId: T1 }, users[T1].adminWithKey)).appPermissions.erp).toEqual({
            payroll_view: false,
            bank_view: false,
            treasury_view: false,
            medical_view: false,
        });
        await setMembershipRestrictedAccess(ctxAs(T1, 'ownerA'), memberships[T1].adminWithKey, { keys: ['erp.bank_view'] });
        expect((await resolveTenantContext({ tenantId: T1 }, users[T1].adminWithKey)).appPermissions.erp).toEqual({
            payroll_view: false,
            bank_view: true,
            medical_view: false,
            treasury_view: false,
        });
    });
});

describe('what adding needs', () => {
    it('an active member', async () => {
        expect(
            await reasonOf(
                setMembershipRestrictedAccess(ctxAs(T1, 'ownerA'), memberships[T1].deactivated, { keys: ['erp.payroll_view'] }),
            ),
        ).toBe(RESTRICTED_ACCESS_MEMBER_NOT_ACTIVE);
    });

    it('a member who is not an External auditor or a Client', async () => {
        for (const who of ['auditor', 'client'] as Person[]) {
            expect(
                await reasonOf(
                    setMembershipRestrictedAccess(ctxAs(T1, 'ownerA'), memberships[T1][who], { keys: ['erp.payroll_view'] }),
                ),
            ).toBe(RESTRICTED_ACCESS_CONFINED_ROLE);
        }
    });

    it('a workspace that holds ERP', async () => {
        expect(
            await reasonOf(
                setMembershipRestrictedAccess(ctxAs(NO_ERP, 'ownerA'), memberships[NO_ERP].editor, {
                    keys: ['erp.payroll_view'],
                }),
            ),
        ).toBe(RESTRICTED_ACCESS_MODULE_NOT_HELD);
    });

    it('taking away needs none of them', async () => {
        await prisma.tenantMembership.update({
            where: { id: memberships[NO_ERP].deactivated },
            data: { restrictedAccess: ['erp.payroll_view'] },
        });
        const result = await setMembershipRestrictedAccess(ctxAs(NO_ERP, 'ownerA'), memberships[NO_ERP].deactivated, {
            keys: [],
        });
        expect(result).toMatchObject({ changed: true, removed: ['erp.payroll_view'] });
    });
});

describe('a workspace that does not hold ERP (P02.2b)', () => {
    const ALL_ON = { payroll_view: true, bank_view: true, treasury_view: true, medical_view: true };
    const ALL_OFF = { payroll_view: false, bank_view: false, treasury_view: false, medical_view: false };
    const grant = (tenantId: string) =>
        prisma.tenantMembership.update({
            where: { id: memberships[tenantId].editor },
            data: { restrictedAccess: ['erp.payroll_view', 'erp.bank_view', 'erp.treasury_view', 'erp.medical_view'] },
        });

    it('reads every restricted key false, a stored grant included, and holds no module', async () => {
        await grant(NO_ERP);
        const resolved = await resolveTenantContext({ tenantId: NO_ERP }, users[NO_ERP].editor);
        expect(resolved.appPermissions.erp).toEqual(ALL_OFF);
        expect(resolved.heldModules).toEqual([]);

        await grant(T1);
        const held = await resolveTenantContext({ tenantId: T1 }, users[T1].editor);
        expect(held.appPermissions.erp).toEqual(ALL_ON);
        expect(held.heldModules).toEqual(['ERP']);
    });

    it('a workspace that opts out loses the grant’s reach, and gets it back on opting in', async () => {
        await grant(T2);
        await prisma.tenantModuleOptOut.create({ data: { tenantId: T2, module: 'ERP' } });
        try {
            const out = await resolveTenantContext({ tenantId: T2 }, users[T2].editor);
            expect(out.appPermissions.erp).toEqual(ALL_OFF);
            expect(out.heldModules).toEqual([]);
        } finally {
            await prisma.tenantModuleOptOut.deleteMany({ where: { tenantId: T2 } });
        }
        const back = await resolveTenantContext({ tenantId: T2 }, users[T2].editor);
        expect(back.appPermissions.erp).toEqual(ALL_ON);
    });
});

describe('the database', () => {
    it('admits only the known keys', async () => {
        await expect(
            prisma.tenantMembership.update({ where: { id: memberships[T1].editor }, data: { restrictedAccess: ['erp.salary'] } }),
        ).rejects.toThrow(/TenantMembership_restricted_access_known/);
    });

    it('admits none on an External auditor or a Client', async () => {
        for (const who of ['auditor', 'client'] as Person[]) {
            await expect(
                prisma.tenantMembership.update({
                    where: { id: memberships[T1][who] },
                    data: { restrictedAccess: ['erp.payroll_view'] },
                }),
            ).rejects.toThrow(/TenantMembership_restricted_access_not_confined/);
        }
    });

    it('a new membership starts with none', async () => {
        const row = await prisma.tenantMembership.findUniqueOrThrow({ where: { id: memberships[T2].ownerB } });
        expect(row.restrictedAccess).toEqual([]);
    });
});
