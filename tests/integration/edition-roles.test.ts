/**
 * Infleqt Audit 1c — an audit firm's workspace holds Partner, Manager and
 * Auditor only, against the real database.
 *
 * One workspace under an AUDIT organization, one under a COMPLIANCE one. In
 * the first, every writer of a membership role keeps to OWNER, ADMIN and
 * AUDITOR; in the second each writes what it always wrote:
 *
 *   - the members page's role change refuses Editor (409 ROLE_NOT_IN_EDITION)
 *     and writes Manager;
 *   - an invite for Editor is refused, one for Auditor is written;
 *   - an Editor invite written before the switch is left unclaimed at sign-in;
 *   - a custom role built on Reader is not assigned;
 *   - an Entra mapping to Editor decides nothing;
 *   - SCIM writes Auditor where it resolved its default Reader;
 *   - SSO JIT creates no membership.
 */
import { DB_AVAILABLE } from './db-helper';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { getPermissionsForRole } from '@/lib/permissions';
import type { PrismaClient, Role } from '@prisma/client';

import { updateTenantMemberRole } from '@/app-layer/usecases/tenant-admin';
import { createInviteToken, redeemPendingInvitesByEmail } from '@/app-layer/usecases/tenant-invites';
import { assignCustomRole, createCustomRole } from '@/app-layer/usecases/custom-roles';
import { createEntraGroupMapping } from '@/app-layer/usecases/entra-group-mappings';
import { createTenantWithOwner } from '@/app-layer/usecases/tenant-lifecycle';
import { scimCreateUser } from '@/app-layer/usecases/scim-users';
import { linkExternalIdentity } from '@/app-layer/usecases/sso';
import { syncEntraMembershipRole } from '@/lib/auth/entra-group-sync';
import { mintInviteToken } from '@/lib/auth/invite-token';
import { hashForLookup } from '@/lib/security/encryption';
import { ROLE_NOT_IN_EDITION } from '@/lib/edition/roles';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
jest.setTimeout(120_000);

const EDITOR_GROUP = '0a1b2c3d-0000-4000-8000-0000000e1c1c';

describeFn('roles in an audit firm’s workspace (real DB)', () => {
    let prisma: PrismaClient;
    const stamp = `${Date.now()}`;
    let audit: Awaited<ReturnType<typeof tenant>>;
    let compliance: Awaited<ReturnType<typeof tenant>>;

    beforeAll(async () => {
        prisma = prismaTestClient();
        await prisma.$connect();
        audit = await tenant('audit', 'AUDIT');
        compliance = await tenant('comp', 'COMPLIANCE');
    });

    // Every row is under a per-run slug, and the last-OWNER trigger refuses a
    // bare membership delete, so the workspaces stay, as in the sibling role
    // suites. The identity provider is not truncated between runs, so it goes.
    afterAll(async () => {
        await prisma.tenantIdentityProvider.deleteMany({ where: { tenantId: { in: [audit.tenantId, compliance.tenantId] } } });
        await prisma.$disconnect();
    });

    async function tenant(suffix: string, edition: 'AUDIT' | 'COMPLIANCE') {
        const slug = `ed-roles-${suffix}-${stamp}`;
        const result = await createTenantWithOwner({
            name: `Edition roles ${suffix}`,
            slug,
            ownerEmail: `ed-roles-owner-${suffix}-${stamp}@example.com`,
            requestId: `req-${suffix}`,
        });
        const org = await prisma.organization.create({
            data: { name: `Org ${suffix} ${stamp}`, slug: `ed-roles-org-${suffix}-${stamp}`, productEdition: edition },
        });
        await prisma.tenant.update({ where: { id: result.tenant.id }, data: { organizationId: org.id } });
        const ownerCtx = makeRequestContext('OWNER', {
            userId: result.ownerUserId,
            tenantId: result.tenant.id,
            tenantSlug: slug,
            appPermissions: getPermissionsForRole('OWNER'),
        });
        return { tenantId: result.tenant.id, slug, ownerCtx };
    }

    async function user(suffix: string) {
        const email = `ed-roles-${suffix}-${stamp}@example.com`;
        const row = await prisma.user.create({
            data: { email, emailHash: hashForLookup(email), name: suffix },
            select: { id: true },
        });
        return { ...row, email };
    }

    async function member(tenantId: string, userId: string, role: Role) {
        return prisma.tenantMembership.create({
            data: { tenantId, userId, role, status: 'ACTIVE' },
            select: { id: true },
        });
    }

    const roleOf = async (membershipId: string) =>
        (await prisma.tenantMembership.findUniqueOrThrow({ where: { id: membershipId }, select: { role: true } })).role;

    it('the role change refuses Editor and writes Manager; a Compliance workspace writes Editor', async () => {
        const inAudit = await member(audit.tenantId, (await user('rc-a')).id, 'AUDITOR');
        await expect(
            updateTenantMemberRole(audit.ownerCtx, { membershipId: inAudit.id, role: 'EDITOR' }),
        ).rejects.toMatchObject({ status: 409, details: { reason: ROLE_NOT_IN_EDITION } });
        expect(await roleOf(inAudit.id)).toBe('AUDITOR');
        await updateTenantMemberRole(audit.ownerCtx, { membershipId: inAudit.id, role: 'ADMIN' });
        expect(await roleOf(inAudit.id)).toBe('ADMIN');

        const inCompliance = await member(compliance.tenantId, (await user('rc-c')).id, 'READER');
        await updateTenantMemberRole(compliance.ownerCtx, { membershipId: inCompliance.id, role: 'EDITOR' });
        expect(await roleOf(inCompliance.id)).toBe('EDITOR');
    });

    it('an invite for Editor is refused and writes nothing; one for Auditor is written', async () => {
        const email = `ed-roles-inv-${stamp}@example.com`;
        await expect(createInviteToken(audit.ownerCtx, { email, role: 'EDITOR' })).rejects.toMatchObject({
            status: 409,
            details: { reason: ROLE_NOT_IN_EDITION },
        });
        expect(await prisma.tenantInvite.count({ where: { tenantId: audit.tenantId, email } })).toBe(0);
        await createInviteToken(audit.ownerCtx, { email, role: 'AUDITOR' });
        expect(await prisma.tenantInvite.count({ where: { tenantId: audit.tenantId, email, role: 'AUDITOR' } })).toBe(1);
        await createInviteToken(compliance.ownerCtx, { email, role: 'EDITOR' });
        expect(await prisma.tenantInvite.count({ where: { tenantId: compliance.tenantId, email, role: 'EDITOR' } })).toBe(1);
    });

    it('an Editor invite written before the switch is left unclaimed at sign-in, and makes no membership', async () => {
        const person = await user('legacy-inv');
        const invite = await prisma.tenantInvite.create({
            data: {
                tenantId: audit.tenantId,
                email: person.email,
                role: 'EDITOR',
                tokenHash: mintInviteToken().tokenHash,
                invitedById: audit.ownerCtx.userId,
                expiresAt: new Date(Date.now() + 86_400_000),
            },
            select: { id: true },
        });
        expect(await redeemPendingInvitesByEmail({ userId: person.id, userEmail: person.email })).toEqual([]);
        expect((await prisma.tenantInvite.findUniqueOrThrow({ where: { id: invite.id } })).acceptedAt).toBeNull();
        expect(await prisma.tenantMembership.count({ where: { tenantId: audit.tenantId, userId: person.id } })).toBe(0);
    });

    it('a custom role built on Reader is not assigned', async () => {
        const custom = await createCustomRole(audit.ownerCtx, {
            name: `Readers ${stamp}`,
            baseRole: 'READER',
            permissionsJson: getPermissionsForRole('READER'),
        });
        const carrier = await member(audit.tenantId, (await user('custom')).id, 'AUDITOR');
        await expect(assignCustomRole(audit.ownerCtx, carrier.id, custom.id)).rejects.toMatchObject({
            status: 409,
            details: { reason: ROLE_NOT_IN_EDITION },
        });
        expect(
            (await prisma.tenantMembership.findUniqueOrThrow({ where: { id: carrier.id }, select: { customRoleId: true } }))
                .customRoleId,
        ).toBeNull();
    });

    it('an Entra mapping to Editor decides nothing, and the member keeps their role', async () => {
        const person = await user('entra');
        const inAudit = await member(audit.tenantId, person.id, 'AUDITOR');
        await createEntraGroupMapping(audit.ownerCtx, { aadGroupId: EDITOR_GROUP, role: 'EDITOR' });
        const result = await syncEntraMembershipRole({
            userId: person.id,
            tenantId: audit.tenantId,
            aadGroups: [EDITOR_GROUP],
        });
        expect(result).toEqual({ effectiveRole: null, changed: false, gateDenied: false });
        expect(await roleOf(inAudit.id)).toBe('AUDITOR');
    });

    it('SCIM writes Auditor where it resolved its default Reader; a Compliance workspace keeps Reader', async () => {
        const scim = (tenantId: string) => ({ tenantId, tokenId: `tok-${stamp}`, tokenLabel: 'Test SCIM' });
        const auditEmail = `ed-roles-scim-a-${stamp}@example.com`;
        await scimCreateUser(scim(audit.tenantId), { userName: auditEmail, displayName: 'Scim A' }, 'https://x.test');
        const auditUser = await prisma.user.findFirstOrThrow({ where: { emailHash: hashForLookup(auditEmail) } });
        expect(
            (await prisma.tenantMembership.findFirstOrThrow({ where: { tenantId: audit.tenantId, userId: auditUser.id } })).role,
        ).toBe('AUDITOR');

        const compEmail = `ed-roles-scim-c-${stamp}@example.com`;
        await scimCreateUser(scim(compliance.tenantId), { userName: compEmail, displayName: 'Scim C' }, 'https://x.test');
        const compUser = await prisma.user.findFirstOrThrow({ where: { emailHash: hashForLookup(compEmail) } });
        expect(
            (await prisma.tenantMembership.findFirstOrThrow({ where: { tenantId: compliance.tenantId, userId: compUser.id } })).role,
        ).toBe('READER');
    });

    it('SSO JIT creates no membership in an audit workspace', async () => {
        const provider = await prisma.tenantIdentityProvider.create({
            data: {
                tenantId: audit.tenantId,
                type: 'OIDC',
                name: `JIT ${stamp}`,
                emailDomains: [],
                isEnabled: true,
                isEnforced: false,
                configJson: { _jit: { allowJitProvisioning: true, jitDefaultRole: 'READER' } },
            },
        });
        const email = `ed-roles-jit-${stamp}@client.test`;
        expect(await linkExternalIdentity(audit.tenantId, provider.id, `sub-${stamp}`, email)).toEqual({
            status: 'rejected',
            reason: 'jit_not_in_edition',
        });
        expect(await prisma.user.count({ where: { emailHash: hashForLookup(email) } })).toBe(0);
    });
});
