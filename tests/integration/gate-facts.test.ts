/**
 * What every request's gates ask, in one statement (`src/lib/server/gate-facts.server.ts`),
 * against the real database: each fact is of this workspace, this organization and this
 * person and of nobody else's, and is what the read it stands for would have found.
 */
import { randomUUID } from 'node:crypto';

import type { PrismaClient } from '@prisma/client';

import { gateFactsOnce } from '@/lib/server/gate-facts.server';
import { readModuleAccess } from '@/lib/server/module-grants.server';

import { prismaTestClient } from '../helpers/db';
import { DB_AVAILABLE } from './db-helper';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
jest.setTimeout(60_000);

describeFn('the facts of a request’s gates', () => {
    const prisma: PrismaClient = prismaTestClient();
    const S = `gate-${randomUUID().slice(0, 8)}`;
    const id = (name: string) => `${S}-${name}`;
    const org = { ours: id('org'), other: id('org-other') };
    const tenant = { ours: id('ours'), sister: id('sister'), other: id('other') };
    const user = { ada: id('ada'), bo: id('bo') };

    beforeAll(async () => {
        await prisma.organization.createMany({ data: [
            { id: org.ours, name: 'Ours', slug: org.ours, productEdition: 'AUDIT' },
            { id: org.other, name: 'Other', slug: org.other },
        ] });
        await prisma.tenant.createMany({ data: [
            { id: tenant.ours, name: 'Ours', slug: tenant.ours, organizationId: org.ours },
            { id: tenant.sister, name: 'Sister', slug: tenant.sister, organizationId: org.ours },
            { id: tenant.other, name: 'Other', slug: tenant.other, organizationId: org.other },
        ] });
        await prisma.user.createMany({ data: Object.values(user).map((u) => ({ id: u, email: `${u}@example.test` })) });
        await prisma.tenantMembership.createMany({ data: Object.values(tenant).flatMap((tenantId) => Object.values(user).map((userId) => ({ tenantId, userId, role: 'READER' as const }))) });
    });
    afterEach(async () => {
        const ours = { tenantId: { in: Object.values(tenant) } };
        await prisma.tenantModuleRole.deleteMany({ where: ours });
        await prisma.tenantModuleOptOut.deleteMany({ where: ours });
        await prisma.tenantIdentityProvider.deleteMany({ where: ours });
        for (const organizationId of Object.values(org)) {
            await prisma.organizationModuleGrant.deleteMany({ where: { organizationId } });
            await prisma.organizationModuleSubscription.deleteMany({ where: { organizationId } });
        }
    });
    afterAll(async () => {
        await prisma.tenantMembership.deleteMany({ where: { tenantId: { in: Object.values(tenant) } } });
        await prisma.tenant.deleteMany({ where: { id: { in: Object.values(tenant) } } });
        await prisma.user.deleteMany({ where: { id: { in: Object.values(user) } } });
        await prisma.organization.deleteMany({ where: { id: { in: Object.values(org) } } });
        await prisma.$disconnect();
    });

    const facts = () => gateFactsOnce(tenant.ours, org.ours, user.ada);

    it('a workspace with nothing has nothing', async () => {
        expect(await facts()).toEqual({ moduleRoles: [], granted: [], optedOut: [], subscriptions: [], enforcesSso: false, edition: 'AUDIT' });
        expect(await gateFactsOnce(tenant.ours, null, user.ada)).toEqual({ moduleRoles: [], granted: [], optedOut: [], subscriptions: [], enforcesSso: false, edition: null });
    });

    it('the person’s role rows, in this workspace alone', async () => {
        await prisma.tenantModuleRole.createMany({ data: [
            { tenantId: tenant.ours, userId: user.ada, module: 'PM', role: 'MEMBER' },
            { tenantId: tenant.ours, userId: user.bo, module: 'PM', role: 'OWNER' },
            { tenantId: tenant.sister, userId: user.ada, module: 'PM', role: 'ADMIN' },
        ] });
        expect((await facts()).moduleRoles).toEqual([{ module: 'PM', role: 'MEMBER' }]);
    });

    it('live grants of the organization, and what this workspace switched off', async () => {
        await prisma.organizationModuleGrant.createMany({ data: [
            { organizationId: org.ours, module: 'PM' },
            { organizationId: org.ours, module: 'CRM', grantedAt: new Date(0), revokedAt: new Date() },
            { organizationId: org.other, module: 'ERP' },
        ] });
        await prisma.tenantModuleOptOut.createMany({ data: [
            { tenantId: tenant.ours, module: 'PM' },
            { tenantId: tenant.sister, module: 'ERP' },
        ] });
        expect(await facts()).toMatchObject({ granted: ['PM'], optedOut: ['PM'] });
    });

    it('how the modules are paid for, each date to the millisecond', async () => {
        const at = new Date('2027-03-28T01:30:00.123Z');
        const sub = { provider: 'OPERATOR' as const, lastEventAt: at };
        await prisma.organizationModuleSubscription.createMany({ data: [
            { organizationId: org.ours, offer: 'PM', status: 'TRIALING', seats: 7, trialEndsAt: at, graceEndsAt: new Date('2027-04-28T00:00:00Z'), ...sub },
            { organizationId: org.other, offer: 'PM', status: 'ACTIVE', ...sub },
        ] });
        const same = await prisma.organizationModuleSubscription.findMany({
            where: { organizationId: org.ours },
            select: { offer: true, status: true, seats: true, trialEndsAt: true, graceEndsAt: true, endedAt: true, exportUntil: true },
        });
        expect(same[0]!.trialEndsAt).toEqual(at);
        expect((await facts()).subscriptions).toEqual(same);
    });

    it('an offer that this build does not know fails the read, as the client’s own read does', async () => {
        const known = await facts();
        const saved = process.env.MODULE_PREVIEW_CRM_TENANTS;
        process.env.MODULE_PREVIEW_CRM_TENANTS = tenant.ours;
        const access = (offer: string) => readModuleAccess(
            { id: tenant.ours, slug: tenant.ours, organizationId: org.ours },
            { userId: user.ada },
            { ...known, granted: ['CRM'], subscriptions: [{ offer, status: 'SUSPENDED', seats: null, trialEndsAt: null, graceEndsAt: null, endedAt: null, exportUntil: null }] as never },
        );
        await expect(access('CRM')).resolves.toBeDefined();
        await expect(access('OF_A_LATER_RELEASE')).rejects.toThrow('does not know the offer OF_A_LATER_RELEASE');
        if (saved === undefined) delete process.env.MODULE_PREVIEW_CRM_TENANTS;
        else process.env.MODULE_PREVIEW_CRM_TENANTS = saved;
    });

    it.each([
        [true, true, true],
        [true, false, false],
        [false, true, false],
    ])('single sign-on: enabled %s and enforced %s is %s', async (isEnabled, isEnforced, expected) => {
        const provider = { type: 'OIDC' as const, name: 'IdP' };
        await prisma.tenantIdentityProvider.createMany({ data: [
            { tenantId: tenant.ours, isEnabled, isEnforced, ...provider },
            { tenantId: tenant.sister, isEnabled: true, isEnforced: true, ...provider },
        ] });
        expect((await facts()).enforcesSso).toBe(expected);
    });
});
