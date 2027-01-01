/**
 * An administrator's act that reaches a person everywhere needs that person's
 * agreement to belong to the administrator's workspace.
 *
 * Signing somebody out of every workspace, writing their global display name
 * and reading or moving their data-subject requests all land outside the
 * workspace that asked. They are allowed for a member who joined of their own
 * accord, and for a person who belongs to no other customer. For anybody else
 * the workspace keeps what is its own: it can still end the sessions opened
 * for it, and it is told that is all it did.
 *
 * RUN: npx jest tests/integration/admin-reach-follows-membership-agreement.test.ts
 */
import { randomUUID } from 'crypto';
import { readFileSync } from 'fs';
import * as path from 'path';
import type { PrismaClient } from '@prisma/client';
import { DB_AVAILABLE } from './db-helper';
import { prismaTestClient } from '../helpers/db';
import { inviteTokenOf } from '../helpers/invite-link';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import type { OrgContext, RequestContext } from '@/app-layer/types';
import { getOrgPermissions } from '@/lib/permissions';
import { revokeAllTenantSessions, revokeUserSessions } from '@/app-layer/usecases/session-security';
import { scimCreateUser, scimPatchUser, scimPutUser } from '@/app-layer/usecases/scim-users';
import { listDsarRequests, recordDsarRequest, transitionDsarRequest } from '@/app-layer/usecases/dsar-register';
import { deleteTenantUnderOrg } from '@/app-layer/usecases/org-tenants';
import { createInviteToken, redeemInvite } from '@/app-layer/usecases/tenant-invites';
import { createOrgInviteToken, redeemOrgInvite } from '@/app-layer/usecases/org-invites';
import { addOrgMember } from '@/app-layer/usecases/org-members';
import { createTenantWithOwner } from '@/app-layer/usecases/tenant-lifecycle';
import { claimAccountForVerifiedEmail } from '@/lib/auth/oauth-email-trust';
import { readPersonReach } from '@/lib/auth/membership-agreement';
import { hashForLookup } from '@/lib/security/encryption';
import type { ScimContext } from '@/lib/scim/auth';

const prisma: PrismaClient = prismaTestClient();
const describeFn = DB_AVAILABLE ? describe : describe.skip;
const BASE = 'https://app.test';

/** How the person came to be a member of the acting workspace. */
type Joined = 'ACCEPTED_AN_INVITATION' | 'ADDED_WITHOUT_THEIR_ACT';

describeFn('an administrator’s platform-wide acts follow the person’s agreement', () => {
    const run = randomUUID().slice(0, 8);
    const orgs: string[] = [];
    const tenants: string[] = [];
    const users: string[] = [];
    let elsewhere = '';
    let seq = 0;

    async function makeTenant(label: string) {
        const n = ++seq;
        const org = await prisma.organization.create({ data: { name: `${label} ${n}`, slug: `reach-o${n}-${run}` } });
        orgs.push(org.id);
        const tenant = await prisma.tenant.create({
            data: { name: label, slug: `reach-${n}-${run}`, organizationId: org.id },
        });
        tenants.push(tenant.id);
        return { orgId: org.id, tenantId: tenant.id, slug: tenant.slug };
    }

    async function makeUser(label: string) {
        const address = `${label}-${++seq}-${run}@reach.test`;
        const user = await prisma.user.create({
            data: { email: address, emailHash: hashForLookup(address), name: 'Own Name' },
        });
        users.push(user.id);
        return { id: user.id, email: address };
    }

    /** A workspace, its owner, and one member who also works at another customer. */
    async function workplace(joined: Joined, alsoElsewhere = true) {
        const t = await makeTenant('acting');
        const owner = await makeUser('owner');
        await prisma.tenantMembership.create({
            data: { tenantId: t.tenantId, userId: owner.id, role: 'OWNER', status: 'ACTIVE' },
        });
        const ctx: RequestContext = makeRequestContext('OWNER', {
            userId: owner.id, tenantId: t.tenantId, tenantSlug: t.slug,
        });
        const person = await makeUser('person');
        if (alsoElsewhere) {
            await prisma.tenantMembership.create({
                data: { tenantId: elsewhere, userId: person.id, role: 'EDITOR', status: 'ACTIVE' },
            });
        }
        if (joined === 'ACCEPTED_AN_INVITATION') {
            const { url } = await createInviteToken(ctx, { email: person.email, role: 'READER' });
            await redeemInvite({ token: inviteTokenOf(url), userId: person.id, userEmail: person.email });
        } else {
            await prisma.tenantMembership.create({
                data: { tenantId: t.tenantId, userId: person.id, role: 'READER', status: 'ACTIVE' },
            });
        }
        const session = (tenantId: string) =>
            prisma.userSession.create({
                data: {
                    sessionId: randomUUID(), userId: person.id, tenantId,
                    expiresAt: new Date(Date.now() + 3_600_000),
                },
                select: { id: true },
            });
        const openedHere = (await session(t.tenantId)).id;
        const openedElsewhere = (await session(elsewhere)).id;
        const scim: ScimContext = { tenantId: t.tenantId, tokenId: 'tok', tokenLabel: 'directory' };
        return { ...t, ctx, person, openedHere, openedElsewhere, scim };
    }

    const live = async (id: string) =>
        (await prisma.userSession.findUniqueOrThrow({ where: { id } })).revokedAt === null;
    const versionOf = async (id: string) =>
        (await prisma.user.findUniqueOrThrow({ where: { id } })).sessionVersion;
    const nameOf = async (id: string) => (await prisma.user.findUniqueOrThrow({ where: { id } })).name;

    beforeAll(async () => {
        elsewhere = (await makeTenant('elsewhere')).tenantId;
    });

    afterAll(async () => {
        await prisma.dataSubjectRequest.deleteMany({ where: { userId: { in: users } } });
        await prisma.tenantInvite.deleteMany({ where: { tenantId: { in: tenants } } });
        await prisma.tenantOnboarding.deleteMany({ where: { tenantId: { in: tenants } } });
        await deleteAuditRowsForTenants(prisma, tenants);
        await deleteOrgAuditRowsForOrganizations(prisma, orgs);
        await prisma.$transaction(async (tx) => {
            await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
            for (const id of tenants) {
                await tx.$executeRawUnsafe(`DELETE FROM "TenantMembership" WHERE "tenantId" = $1`, id);
            }
        });
        await prisma.tenant.deleteMany({ where: { id: { in: tenants } } });
        await prisma.organization.deleteMany({ where: { id: { in: orgs } } });
        await prisma.user.deleteMany({ where: { id: { in: users } } });
        await prisma.$disconnect();
    });

    // ── Not agreed, and belongs to another customer ──────────────────────

    describe('a member who never agreed and also works at another customer', () => {
        it('is signed out of this workspace only, and the answer says so', async () => {
            const w = await workplace('ADDED_WITHOUT_THEIR_ACT');
            const before = await versionOf(w.person.id);

            const result = await revokeUserSessions(w.ctx, w.person.id);

            expect(await live(w.openedElsewhere)).toBe(true);
            expect(await versionOf(w.person.id)).toBe(before);
            expect(await live(w.openedHere)).toBe(false);
            expect(result).toEqual({ userId: w.person.id, newSessionVersion: null, reach: 'THIS_WORKSPACE' });
        });

        it('is signed out of this workspace only when everybody is, and is counted', async () => {
            const w = await workplace('ADDED_WITHOUT_THEIR_ACT');
            const before = await versionOf(w.person.id);

            const result = await revokeAllTenantSessions(w.ctx, null);

            expect(await live(w.openedElsewhere)).toBe(true);
            expect(await versionOf(w.person.id)).toBe(before);
            expect(await live(w.openedHere)).toBe(false);
            // The owner is signed out everywhere, the person only here.
            expect(result).toMatchObject({ usersAffected: 2, usersLimitedToThisWorkspace: 1 });
        });

        it('stays signed in elsewhere when the workspace is removed', async () => {
            const w = await workplace('ADDED_WITHOUT_THEIR_ACT');
            const before = await versionOf(w.person.id);

            await deleteTenantUnderOrg(orgCtx(w), w.tenantId);

            expect(await live(w.openedElsewhere)).toBe(true);
            expect(await versionOf(w.person.id)).toBe(before);
            expect(await live(w.openedHere)).toBe(false);
        });

        it('keeps the name they gave themselves', async () => {
            const w = await workplace('ADDED_WITHOUT_THEIR_ACT');

            await scimPatchUser(w.scim, w.person.id, [{ op: 'replace', path: 'displayName', value: 'Renamed' }], BASE);
            await scimPutUser(w.scim, w.person.id, { userName: w.person.email, displayName: 'Renamed' }, BASE);

            expect(await nameOf(w.person.id)).toBe('Own Name');
        });

        it('keeps a data-subject request made elsewhere to where it was made', async () => {
            const w = await workplace('ADDED_WITHOUT_THEIR_ACT');
            const madeElsewhere = await prisma.dataSubjectRequest.create({
                data: { userId: w.person.id, type: 'EXPORT', status: 'RECEIVED' },
            });

            const seen = await listDsarRequests(w.ctx);

            expect(seen.map((r) => r.id)).not.toContain(madeElsewhere.id);
            await expect(transitionDsarRequest(w.ctx, madeElsewhere.id, { to: 'VERIFIED' })).rejects.toThrow(/not found/i);
            expect((await prisma.dataSubjectRequest.findUniqueOrThrow({ where: { id: madeElsewhere.id } })).status)
                .toBe('RECEIVED');
        });

        it('may still have a request recorded and handled here', async () => {
            const w = await workplace('ADDED_WITHOUT_THEIR_ACT');

            const recorded = await recordDsarRequest(w.ctx, { subject: { kind: 'ACCOUNT', userId: w.person.id }, type: 'EXPORT' });

            expect((await listDsarRequests(w.ctx)).map((r) => r.id)).toContain(recorded.id);
            expect((await transitionDsarRequest(w.ctx, recorded.id, { to: 'VERIFIED' })).status).toBe('VERIFIED');
        });
    });

    // ── Agreed, or belongs to nobody else: as before ─────────────────────

    describe.each([
        ['a member who accepted an invitation', 'ACCEPTED_AN_INVITATION', true],
        ['a member who belongs to no other customer', 'ADDED_WITHOUT_THEIR_ACT', false],
    ] as const)('%s', (_label, joined, alsoElsewhere) => {
        it('is signed out everywhere', async () => {
            const w = await workplace(joined, alsoElsewhere);
            const before = await versionOf(w.person.id);

            const result = await revokeUserSessions(w.ctx, w.person.id);

            expect(await versionOf(w.person.id)).toBe(before + 1);
            expect(await live(w.openedHere)).toBe(false);
            expect(await live(w.openedElsewhere)).toBe(false);
            expect(result).toMatchObject({ newSessionVersion: before + 1 });
        });

        it('is signed out everywhere when everybody is', async () => {
            const w = await workplace(joined, alsoElsewhere);
            const before = await versionOf(w.person.id);

            const result = await revokeAllTenantSessions(w.ctx, null);

            expect(await versionOf(w.person.id)).toBe(before + 1);
            expect(await live(w.openedElsewhere)).toBe(false);
            expect(result).toMatchObject({ usersAffected: 2 });
        });

        it('has every sign-in ended when the workspace is removed', async () => {
            const w = await workplace(joined, alsoElsewhere);
            const before = await versionOf(w.person.id);

            await deleteTenantUnderOrg(orgCtx(w), w.tenantId);

            expect(await versionOf(w.person.id)).toBe(before + 1);
        });

        it('is renamed by the directory', async () => {
            const w = await workplace(joined, alsoElsewhere);

            await scimPatchUser(w.scim, w.person.id, [{ op: 'replace', path: 'displayName', value: 'From PATCH' }], BASE);
            expect(await nameOf(w.person.id)).toBe('From PATCH');
            await scimPutUser(w.scim, w.person.id, { userName: w.person.email, displayName: 'From PUT' }, BASE);
            expect(await nameOf(w.person.id)).toBe('From PUT');
        });
    });

    it('shows a member who accepted an invitation’s requests, wherever they were made', async () => {
        const w = await workplace('ACCEPTED_AN_INVITATION');
        const made = await prisma.dataSubjectRequest.create({
            data: { userId: w.person.id, type: 'EXPORT', status: 'RECEIVED' },
        });

        expect((await listDsarRequests(w.ctx)).map((r) => r.id)).toContain(made.id);
        expect((await transitionDsarRequest(w.ctx, made.id, { to: 'VERIFIED' })).status).toBe('VERIFIED');
    });

    it('lets anybody sign themselves out everywhere', async () => {
        const w = await workplace('ADDED_WITHOUT_THEIR_ACT');
        const own = makeRequestContext('READER', { userId: w.person.id, tenantId: w.tenantId, tenantSlug: w.slug });

        await revokeUserSessions(own);

        expect(await live(w.openedElsewhere)).toBe(false);
    });

    describe('what records that a person joined', () => {
        const acceptedAt = async (tenantId: string, userId: string) =>
            (await prisma.tenantMembership.findUniqueOrThrow({
                where: { tenantId_userId: { tenantId, userId } },
            })).acceptedAt;

        it('is their own act for the organization, carried to its workspaces', async () => {
            const w = await workplace('ADDED_WITHOUT_THEIR_ACT');
            const ctx = orgCtx(w);
            // Whoever invites administers the organization.
            await prisma.orgMembership.create({ data: { organizationId: w.orgId, userId: ctx.userId, role: 'ORG_ADMIN' } });
            const added = await makeUser('org-added');
            const invited = await makeUser('org-invited');

            const forInvited = await createOrgInviteToken(ctx, { email: invited.email, role: 'ORG_ADMIN' });
            const forAdded = await createOrgInviteToken(ctx, { email: added.email, role: 'ORG_ADMIN' });
            const redeem = (url: string, person: { id: string; email: string }) =>
                redeemOrgInvite({ token: inviteTokenOf(url), userId: person.id, userEmail: person.email });

            await redeem(forInvited.url, invited);
            await addOrgMember(ctx, { userEmail: added.email, role: 'ORG_ADMIN' });

            expect(await acceptedAt(w.tenantId, invited.id)).not.toBeNull();
            expect(await acceptedAt(w.tenantId, added.id)).toBeNull();

            // Added by an administrator first, and then their own answer.
            await redeem(forAdded.url, added);

            expect(await acceptedAt(w.tenantId, added.id)).not.toBeNull();
        });

        it('is making the workspace', async () => {
            const owner = await makeUser('maker');
            const { tenant } = await createTenantWithOwner({
                name: 'Made', slug: `reach-made-${run}`, ownerEmail: owner.email, requestId: 'req-reach',
            });
            tenants.push(tenant.id);

            expect(await acceptedAt(tenant.id, owner.id)).not.toBeNull();
        });

        it('is not a directory making the account', async () => {
            const w = await workplace('ADDED_WITHOUT_THEIR_ACT');
            const address = `directory-made-${run}@reach.test`;
            const { user } = await scimCreateUser(w.scim, { userName: address }, BASE);
            users.push(user.id);

            expect(await acceptedAt(w.tenantId, user.id)).toBeNull();
            expect(await readPersonReach(w.tenantId, user.id)).toBe('EVERYWHERE');
        });

        it('is withdrawn when the owner of the address takes the account over', async () => {
            const w = await workplace('ACCEPTED_AN_INVITATION');
            await prisma.user.update({ where: { id: w.person.id }, data: { passwordHash: 'x' } });
            expect(await readPersonReach(w.tenantId, w.person.id)).toBe('EVERYWHERE');

            await claimAccountForVerifiedEmail({
                userId: w.person.id, email: w.person.email, method: 'google',
                keep: { provider: 'google', providerAccountId: 'g' },
            });

            expect(await readPersonReach(w.tenantId, w.person.id)).toBe('THIS_WORKSPACE');
        });
    });

    // A request recorded before the column existed names no workspace. The
    // migration reads it off the audit row, so the claim above does not take
    // an open request out of the register that has to answer it.
    it('keeps a request recorded before the migration in the register that took it', async () => {
        const w = await workplace('ACCEPTED_AN_INVITATION');
        const old = await recordDsarRequest(w.ctx, { subject: { kind: 'ACCOUNT', userId: w.person.id }, type: 'EXPORT' });
        await prisma.dataSubjectRequest.update({ where: { id: old.id }, data: { recordedInTenantId: null } });

        const sql = readFileSync(
            path.join(process.cwd(), 'prisma/migrations/20261222110000_membership_records_agreement/migration.sql'),
            'utf8',
        );
        const backfill = /^UPDATE "DataSubjectRequest"[^;]*;/m.exec(sql);
        expect(backfill).not.toBeNull();
        await prisma.$executeRawUnsafe(`${backfill![0].slice(0, -1)} AND r."id" = $1`, old.id);

        await prisma.user.update({ where: { id: w.person.id }, data: { passwordHash: 'x' } });
        await claimAccountForVerifiedEmail({
            userId: w.person.id, email: w.person.email, method: 'google',
            keep: { provider: 'google', providerAccountId: 'g' },
        });

        expect((await listDsarRequests(w.ctx)).map((r) => r.id)).toContain(old.id);
    });

    function orgCtx(w: { orgId: string; ctx: RequestContext }): OrgContext {
        return {
            requestId: 'req-reach',
            userId: w.ctx.userId,
            organizationId: w.orgId,
            orgSlug: 'reach',
            orgRole: 'ORG_OWNER',
            permissions: getOrgPermissions('ORG_OWNER'),
        };
    }
});
