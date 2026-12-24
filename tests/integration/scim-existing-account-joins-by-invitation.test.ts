/**
 * SCIM `POST /Users` for a person who already has an account of their own.
 *
 * The rule: the workspace's identity provider may INVITE that person, and the
 * person joins by accepting. Until then there is no membership, the SCIM
 * resource says `active: false`, and nothing in any answer comes from the
 * account the address belongs to. The identity provider keeps one id for the
 * person throughout, before and after they join.
 *
 * A person already tied to the workspace is provisioned at once, as before:
 * a member of another workspace of the same organization, or somebody whose
 * earlier membership here still exists. So is an address with no account.
 *
 * RUN: npx jest tests/integration/scim-existing-account-joins-by-invitation.test.ts
 */
import { randomUUID } from 'crypto';
import type { PrismaClient } from '@prisma/client';
import { DB_AVAILABLE } from './db-helper';
import { prismaTestClient } from '../helpers/db';
import { inviteTokenOf } from '../helpers/invite-link';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';

const sendEmail = jest.fn(async (_message: { to: string; text: string }) => ({ delivered: true }));
jest.mock('@/lib/mailer', () => ({
    ...jest.requireActual('@/lib/mailer'),
    sendEmail: (message: { to: string; text: string }) => sendEmail(message),
}));

import {
    scimCreateUser,
    scimDeleteUser,
    scimGetUser,
    scimListUsers,
    scimPatchUser,
    scimPutUser,
} from '@/app-layer/usecases/scim-users';
import { scimCreateGroup } from '@/app-layer/usecases/scim-groups';
import {
    createInviteToken,
    redeemInvite,
    redeemPendingInvitesByEmail,
} from '@/app-layer/usecases/tenant-invites';
import { ScimForbiddenError, type ScimContext } from '@/lib/scim/auth';
import { hashForLookup } from '@/lib/security/encryption';

const prisma: PrismaClient = prismaTestClient();
const describeFn = DB_AVAILABLE ? describe : describe.skip;

const BASE = 'https://app.test';
const ACCOUNT_NAME = 'Privately Kept Name';

describeFn('SCIM: a person with an account joins by accepting an invitation', () => {
    const run = randomUUID().slice(0, 8);
    let orgId = '';
    let otherOrgId = '';
    let here = '';
    let sibling = '';
    let elsewhere = '';
    let adminId = '';
    let scim: ScimContext;
    let seq = 0;
    const addresses: string[] = [];

    function email(label: string): string {
        const address = `${label}-${++seq}-${run}@scim-join.test`;
        addresses.push(address);
        return address;
    }

    async function account(label: string, memberOf: string | null) {
        const address = email(label);
        const user = await prisma.user.create({
            data: { email: address, emailHash: hashForLookup(address), name: ACCOUNT_NAME },
        });
        if (memberOf) {
            await prisma.tenantMembership.create({
                data: { tenantId: memberOf, userId: user.id, role: 'EDITOR', status: 'ACTIVE' },
            });
        }
        return { id: user.id, email: address, createdAt: user.createdAt };
    }

    const membershipHere = (userId: string) =>
        prisma.tenantMembership.findUnique({
            where: { tenantId_userId: { tenantId: here, userId } },
            select: { status: true, role: true },
        });
    const inviteFor = (address: string) =>
        prisma.tenantInvite.findUnique({
            where: { tenantId_email: { tenantId: here, email: address } },
            select: { id: true, role: true, acceptedAt: true, revokedAt: true, expiresAt: true },
        });
    const mailTo = (address: string) => sendEmail.mock.calls.map(([m]) => m).filter((m) => m.to === address);
    /** The token in the last invitation e-mail to this address. */
    function mailedToken(address: string): string {
        const mail = mailTo(address).at(-1);
        const link = mail?.text.split('\n').find((line) => line.includes('/invite/'));
        if (!link) throw new Error(`no invitation was mailed to ${address}`);
        return inviteTokenOf(link.trim());
    }
    const accept = (person: { id: string; email: string }) =>
        redeemInvite({ token: mailedToken(person.email), userId: person.id, userEmail: person.email });
    const push = (address: string, extra: Record<string, unknown> = {}) =>
        scimCreateUser(scim, { userName: address, displayName: 'Sent By Directory', ...extra }, BASE);

    beforeAll(async () => {
        const org = await prisma.organization.create({ data: { name: `Org ${run}`, slug: `scim-join-${run}` } });
        const other = await prisma.organization.create({ data: { name: `Other ${run}`, slug: `scim-join-o-${run}` } });
        orgId = org.id;
        otherOrgId = other.id;
        const make = (name: string, organizationId: string) =>
            prisma.tenant.create({ data: { name, slug: `${name}-${run}`, organizationId } });
        here = (await make('scim-here', orgId)).id;
        sibling = (await make('scim-sibling', orgId)).id;
        elsewhere = (await make('scim-elsewhere', otherOrgId)).id;
        const address = email('admin');
        const admin = await prisma.user.create({
            data: { email: address, emailHash: hashForLookup(address), name: 'Admin' },
        });
        adminId = admin.id;
        await prisma.tenantMembership.create({
            data: { tenantId: here, userId: adminId, role: 'OWNER', status: 'ACTIVE' },
        });
        scim = { tenantId: here, tokenId: 'tok', tokenLabel: 'directory' };
    });

    afterAll(async () => {
        const tenants = [here, sibling, elsewhere];
        await prisma.userIdentityLink.deleteMany({ where: { tenantId: { in: tenants } } });
        await prisma.tenantInvite.deleteMany({ where: { tenantId: { in: tenants } } });
        await deleteAuditRowsForTenants(prisma, tenants);
        await prisma.$transaction(async (tx) => {
            await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
            for (const id of tenants) {
                await tx.$executeRawUnsafe(`DELETE FROM "TenantMembership" WHERE "tenantId" = $1`, id);
            }
        });
        await prisma.tenant.deleteMany({ where: { id: { in: tenants } } });
        await prisma.organization.deleteMany({ where: { id: { in: [orgId, otherOrgId] } } });
        await prisma.user.deleteMany({
            where: {
                OR: [
                    { id: { in: tenants.map((t) => `sys_${t}`) } },
                    { emailHash: { in: addresses.map((address) => hashForLookup(address)) } },
                ],
            },
        });
        await prisma.$disconnect();
    });

    beforeEach(() => sendEmail.mockClear());

    it('makes no membership, and invites the person at the SCIM default role', async () => {
        const person = await account('member-elsewhere', elsewhere);

        const { user } = await push(person.email);

        expect(await membershipHere(person.id)).toBeNull();
        expect(user.active).toBe(false);
        const invite = await inviteFor(person.email);
        expect(invite).toMatchObject({ role: 'READER', acceptedAt: null, revokedAt: null });
        expect(mailTo(person.email)).toHaveLength(1);
    });

    it('does the same for an account that belongs to no workspace', async () => {
        const person = await account('no-workspace', null);

        const { user } = await push(person.email);

        expect(await membershipHere(person.id)).toBeNull();
        expect(user.active).toBe(false);
    });

    it('answers with what the caller sent and nothing of the account', async () => {
        const person = await account('unrevealed', elsewhere);

        const { user } = await push(person.email);
        const got = await scimGetUser(scim, user.id, BASE);
        const listed = await scimListUsers(scim, BASE, { filter: `userName eq "${person.email}"` });

        expect(user).toMatchObject({ userName: person.email, displayName: 'Sent By Directory' });
        for (const answer of [user, got, listed]) {
            const text = JSON.stringify(answer);
            expect(text).not.toContain(ACCOUNT_NAME);
            expect(text).not.toContain(person.id);
            expect(text).not.toContain(person.createdAt.toISOString());
        }
    });

    it('keeps one resource: found by id, by userName and in the list, and pushed again', async () => {
        const person = await account('stable', elsewhere);
        const { user, created } = await push(person.email);
        expect(created).toBe(true);

        const byId = await scimGetUser(scim, user.id, BASE);
        const byName = await scimListUsers(scim, BASE, { filter: `userName eq "${person.email.toUpperCase()}"` });
        const all = await scimListUsers(scim, BASE, { count: 200 });
        const again = await push(person.email);

        expect(byId).toMatchObject({ id: user.id, userName: person.email, active: false });
        expect(byName).toMatchObject({ total: 1, resources: [{ id: user.id, active: false }] });
        expect(all.resources.filter((r) => r.userName === person.email)).toHaveLength(1);
        expect(all.total).toBe(all.resources.length);
        expect(again).toMatchObject({ created: false, user: { id: user.id, active: false } });
        // The invitation already sent stands; a directory that syncs every
        // few minutes does not mail the person every few minutes.
        expect(mailTo(person.email)).toHaveLength(1);
        expect(await membershipHere(person.id)).toBeNull();
    });

    it('is not activated, renamed or joined by PATCH, PUT or a group push', async () => {
        const person = await account('pushed-at', elsewhere);
        const { user } = await push(person.email);

        const patched = await scimPatchUser(scim, user.id, [
            { op: 'Replace', path: 'active', value: 'True' },
            { op: 'replace', path: 'displayName', value: 'Renamed' },
            { op: 'replace', path: 'roles', value: [{ value: 'editor' }] },
        ], BASE);
        const put = await scimPutUser(scim, user.id, { userName: person.email, displayName: 'Renamed', active: true }, BASE);
        await expect(
            scimCreateGroup(scim, { displayName: `G ${run}`, externalId: `g-${run}`, members: [{ value: user.id }] }),
        ).rejects.toThrow();

        expect(patched).toMatchObject({ id: user.id, active: false });
        expect(put).toMatchObject({ id: user.id, active: false });
        expect(await membershipHere(person.id)).toBeNull();
        expect((await prisma.user.findUnique({ where: { id: person.id } }))?.name).toBe(ACCOUNT_NAME);
        // The role waits on the invitation, within SCIM's own ceiling.
        expect((await inviteFor(person.email))?.role).toBe('EDITOR');
    });

    it.each([
        ['PATCH active:false', (id: string) => scimPatchUser(scim, id, [{ op: 'replace', path: 'active', value: false }], BASE)],
        ['DELETE', (id: string) => scimDeleteUser(scim, id)],
    ])('%s withdraws the invitation, and a later push sends a new one under the same id', async (_label, deprovision) => {
        const person = await account('withdrawn', elsewhere);
        const { user } = await push(person.email);
        const firstLink = mailedToken(person.email);

        await deprovision(user.id);

        await expect(
            redeemInvite({ token: firstLink, userId: person.id, userEmail: person.email }),
        ).rejects.toMatchObject({ details: { reason: 'INVITE_REVOKED' } });
        expect(await scimGetUser(scim, user.id, BASE)).toMatchObject({ id: user.id, active: false });

        const again = await push(person.email);
        expect(again.user).toMatchObject({ id: user.id, active: false });
        expect(mailTo(person.email)).toHaveLength(2);
        await accept(person);
        expect(await membershipHere(person.id)).toEqual({ status: 'ACTIVE', role: 'READER' });
    });

    it('goes create, pending, accept, active, deactivate, under one id', async () => {
        const person = await account('round-trip', elsewhere);
        const { user } = await push(person.email, { roles: [{ value: 'editor' }] });
        expect(await scimGetUser(scim, user.id, BASE)).toMatchObject({ active: false });

        await accept(person);

        expect(await membershipHere(person.id)).toEqual({ status: 'ACTIVE', role: 'EDITOR' });
        expect(await scimGetUser(scim, user.id, BASE)).toMatchObject({ id: user.id, active: true });
        const listed = await scimListUsers(scim, BASE, { filter: `userName eq "${person.email}"` });
        expect(listed).toMatchObject({ total: 1, resources: [{ id: user.id, active: true }] });
        const all = await scimListUsers(scim, BASE, { count: 200 });
        expect(all.resources.filter((r) => r.userName === person.email)).toHaveLength(1);
        expect(await push(person.email)).toMatchObject({ created: false, user: { id: user.id, active: true } });

        const off = await scimPatchUser(scim, user.id, [{ op: 'replace', path: 'active', value: false }], BASE);
        expect(off).toMatchObject({ id: user.id, active: false });
        expect(await membershipHere(person.id)).toEqual({ status: 'DEACTIVATED', role: 'EDITOR' });
    });

    it('is not joined by signing in: the person opens the link', async () => {
        const person = await account('signs-in', elsewhere);
        await push(person.email);

        expect(await redeemPendingInvitesByEmail({ userId: person.id, userEmail: person.email })).toEqual([]);

        expect(await membershipHere(person.id)).toBeNull();
        await accept(person);
        expect((await membershipHere(person.id))?.status).toBe('ACTIVE');
    });

    it('leaves an invitation an administrator already sent as it is', async () => {
        const person = await account('invited-by-admin', elsewhere);
        const ctx = makeRequestContext('OWNER', { userId: adminId, tenantId: here });
        const { url } = await createInviteToken(ctx, { email: person.email, role: 'EDITOR' });

        const { user } = await push(person.email);

        expect(user.active).toBe(false);
        expect(mailTo(person.email)).toHaveLength(0);
        expect((await inviteFor(person.email))?.role).toBe('EDITOR');
        await redeemInvite({ token: inviteTokenOf(url), userId: person.id, userEmail: person.email });
        expect(await scimGetUser(scim, user.id, BASE)).toMatchObject({ id: user.id, active: true });
    });

    it('does not withdraw an administrator’s invitation to a role SCIM does not manage', async () => {
        const person = await account('invited-as-admin', elsewhere);
        const ctx = makeRequestContext('OWNER', { userId: adminId, tenantId: here });
        await createInviteToken(ctx, { email: person.email, role: 'ADMIN' });
        const { user } = await push(person.email);

        await expect(scimDeleteUser(scim, user.id)).rejects.toBeInstanceOf(ScimForbiddenError);

        expect(await inviteFor(person.email)).toMatchObject({ role: 'ADMIN', revokedAt: null });
    });

    it('names the person nowhere in the audit trail, only their invitation', async () => {
        const person = await account('audited', elsewhere);
        const { user } = await push(person.email);
        await scimDeleteUser(scim, user.id);

        const rows = await prisma.auditLog.findMany({
            where: { tenantId: here, entityId: user.id },
            select: { action: true, actorType: true, entity: true, details: true, detailsJson: true },
        });

        expect(rows.map((r) => r.action)).toEqual(expect.arrayContaining(['SCIM_USER_INVITED', 'SCIM_USER_INVITE_WITHDRAWN']));
        expect(JSON.stringify(rows)).not.toContain(person.email);
        expect(JSON.stringify(rows)).not.toContain(person.id);
    });

    // ── Already tied to the workspace, or no account: as before ──────────

    it('adds a member of another workspace of the same organization at once', async () => {
        const person = await account('colleague', sibling);

        const { user, created } = await push(person.email);

        expect(created).toBe(true);
        expect(user).toMatchObject({ id: person.id, active: true });
        expect((await membershipHere(person.id))?.status).toBe('ACTIVE');
        expect(mailTo(person.email)).toHaveLength(0);
    });

    it('does not count somebody who has left the sibling workspace as tied', async () => {
        const person = await account('left-sibling', sibling);
        await prisma.tenantMembership.update({
            where: { tenantId_userId: { tenantId: sibling, userId: person.id } },
            data: { status: 'DEACTIVATED', deactivatedAt: new Date() },
        });

        const { user } = await push(person.email);

        expect(user.active).toBe(false);
        expect(await membershipHere(person.id)).toBeNull();
    });

    it('reactivates somebody whose earlier membership here it ended', async () => {
        const person = await account('returns', here);
        await scimDeleteUser(scim, person.id);
        expect((await membershipHere(person.id))?.status).toBe('DEACTIVATED');

        const { user } = await push(person.email);

        expect(user).toMatchObject({ id: person.id, active: true });
        expect((await membershipHere(person.id))?.status).toBe('ACTIVE');
    });

    it('stops mailing one address when a client withdraws and asks again in a loop', async () => {
        const person = await account('asked-in-a-loop', elsewhere);
        for (let i = 0; i < 5; i += 1) {
            const { user } = await push(person.email);
            await scimDeleteUser(scim, user.id);
        }

        await expect(push(person.email)).rejects.toMatchObject({ status: 429 });

        expect(mailTo(person.email)).toHaveLength(5);
        expect((await inviteFor(person.email))?.revokedAt).not.toBeNull();
    });

    it('creates an address with no account at once', async () => {
        const address = email('brand-new');

        const { user, created } = await push(address);

        expect(created).toBe(true);
        expect(user).toMatchObject({ userName: address, displayName: 'Sent By Directory', active: true });
        expect((await membershipHere(user.id))?.status).toBe('ACTIVE');
        expect(await inviteFor(address)).toBeNull();
    });
});
