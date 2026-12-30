/**
 * AN INVITATION'S LINK IS SHOWN ONCE, TO WHOEVER CREATED IT, AND KEPT NOWHERE.
 *
 * The token in `/invite/<token>` and `/invite/org/<token>` is a credential, so
 * the database holds its SHA-256 only and no later read returns the token or
 * its hash. Proved on real rows, for both kinds of invitation:
 *
 *   - THE COLUMN holds the hash of the token in the link, never the token;
 *   - EVERY LISTING (both tenant routes, the organization's route, the
 *     organization's members page) carries neither;
 *   - THE CREATE RESPONSE carries the link, and the token only inside it;
 *   - THE LINK WORKS, and inviting the same address again makes a new link
 *     and ends the earlier one;
 *   - THE STORED VALUE IS NOT A LINK: presenting it opens and redeems nothing.
 *
 * Stored values are read with SQL on the physical column, so the assertion is
 * about the database and not about what the client selects.
 */
const getTenantCtxMock = jest.fn();
const getOrgCtxMock = jest.fn();
jest.mock('@/app-layer/context', () => ({
    getTenantCtx: (...a: unknown[]) => getTenantCtxMock(...a),
    getOrgCtx: (...a: unknown[]) => getOrgCtxMock(...a),
}));

// The page is called as a function and its element's props are read: they are
// what the server sends to the browser. The table itself is not under test.
jest.mock('@/app/org/[orgSlug]/(app)/members/MembersTable', () => ({ MembersTable: () => null }));
jest.mock('@/app/org/[orgSlug]/(app)/_components/OrgForbiddenPage', () => ({ OrgForbiddenPage: () => null }));
jest.mock('next-intl/server', () => ({ getTranslations: async () => (key: string) => key }));

import { createHash, randomUUID } from 'crypto';
import type { PrismaClient } from '@prisma/client';
import { NextRequest } from 'next/server';
import type { ReactElement } from 'react';

import { DB_AVAILABLE } from './db-helper';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import { getOrgPermissions, getPermissionsForRole } from '@/lib/permissions';
import type { OrgContext, RequestContext } from '@/app-layer/types';
import { createTenantWithOwner } from '@/app-layer/usecases/tenant-lifecycle';
import { previewInviteByToken, redeemInvite } from '@/app-layer/usecases/tenant-invites';
import { previewOrgInviteByToken, redeemOrgInvite } from '@/app-layer/usecases/org-invites';
import { GET as invitesGET, POST as invitesPOST } from '@/app/api/t/[tenantSlug]/admin/invites/route';
import { GET as membersGET, POST as membersPOST } from '@/app/api/t/[tenantSlug]/admin/members/route';
import { GET as orgInvitesGET, POST as orgInvitesPOST } from '@/app/api/org/[orgSlug]/invites/route';
import OrgMembersPage from '@/app/org/[orgSlug]/(app)/members/page';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
jest.setTimeout(60_000);

type Handler = (req: NextRequest, args: { params: Promise<never> }) => Promise<Response>;

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
/** The token in the link an invitation was created with. */
const tokenOf = (url: string) => url.slice(url.lastIndexOf('/') + 1);

describeFn('an invitation link is shown once and stored only as its hash', () => {
    const tag = `invlink-${randomUUID().slice(0, 8)}`;
    const emails: string[] = [];
    let prisma: PrismaClient;
    let tenantId = '';
    let organizationId = '';
    let adminCtx: RequestContext;
    let orgCtx: OrgContext;

    const person = async (name: string) => {
        const email = `${tag}-${name}@example.com`;
        emails.push(email);
        return prisma.user.create({ data: { email, emailHash: hashForLookup(email), name } });
    };
    const emailOf = (name: string) => `${tag}-${name}@example.com`;

    async function call(handler: unknown, path: string, body?: unknown): Promise<{ status: number; json: unknown }> {
        const req = new NextRequest(`https://app.example.io${path}`, {
            ...(body === undefined
                ? {}
                : { method: 'POST', headers: new Headers({ 'content-type': 'application/json' }), body: JSON.stringify(body) }),
        });
        const res = await (handler as Handler)(req, { params: Promise.resolve({ tenantSlug: tag, orgSlug: tag } as never) });
        return { status: res.status, json: await res.json() };
    }

    type Created = { invite: { id: string }; url: string };
    async function invite(handler: unknown, path: string, email: string, role: string): Promise<Created> {
        const { status, json } = await call(handler, path, { email, role });
        expect(status).toBe(201);
        return json as Created;
    }
    const inviteToTenant = (name: string, role = 'EDITOR') =>
        invite(invitesPOST, `/api/t/${tag}/admin/invites`, emailOf(name), role);
    const inviteToOrg = (name: string, role = 'ORG_READER') =>
        invite(orgInvitesPOST, `/api/org/${tag}/invites`, emailOf(name), role);

    async function storedToken(table: 'TenantInvite' | 'OrgInvite', id: string): Promise<string> {
        const rows = await prisma.$queryRawUnsafe<Array<{ token: string }>>(
            `SELECT "token" FROM "${table}" WHERE id = $1`,
            id,
        );
        expect(rows).toHaveLength(1);
        return rows[0].token;
    }

    /** A listing holds the invitation, and nothing its link could be made from. */
    function expectListedWithoutLink(listing: unknown, id: string, token: string): void {
        const rows = listing as Array<Record<string, unknown>>;
        expect(rows.map((r) => r.id)).toContain(id);
        const text = JSON.stringify(rows);
        expect(text).not.toContain(token);
        expect(text).not.toContain(sha256(token));
        for (const row of rows) {
            expect(Object.keys(row).filter((k) => /token|hash|url/i.test(k))).toEqual([]);
        }
    }

    beforeAll(async () => {
        prisma = prismaTestClient();
        await prisma.$connect();

        emails.push(emailOf('owner'));
        const made = await createTenantWithOwner({
            name: tag,
            slug: tag,
            ownerEmail: emailOf('owner'),
            requestId: `${tag}-req`,
        });
        tenantId = made.tenant.id;
        const admin = await person('admin');
        await prisma.tenantMembership.create({
            data: { tenantId, userId: admin.id, role: 'ADMIN', status: 'ACTIVE' },
        });
        adminCtx = makeRequestContext('ADMIN', {
            userId: admin.id,
            tenantId,
            tenantSlug: tag,
            appPermissions: getPermissionsForRole('ADMIN'),
        });

        const org = await prisma.organization.create({ data: { name: tag, slug: tag } });
        organizationId = org.id;
        await prisma.orgMembership.create({ data: { organizationId, userId: admin.id, role: 'ORG_ADMIN' } });
        orgCtx = {
            requestId: `${tag}-req`,
            userId: admin.id,
            organizationId,
            orgSlug: tag,
            orgRole: 'ORG_ADMIN',
            permissions: getOrgPermissions('ORG_ADMIN'),
        };

        getTenantCtxMock.mockImplementation(async () => adminCtx);
        getOrgCtxMock.mockImplementation(async () => orgCtx);
    });

    afterAll(async () => {
        await deleteAuditRowsForTenants(prisma, [tenantId]);
        await prisma.tenantInvite.deleteMany({ where: { tenantId } });
        await prisma.$transaction(async (tx) => {
            await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
            await tx.$executeRawUnsafe(`DELETE FROM "TenantMembership" WHERE "tenantId" = $1`, tenantId);
        });
        await prisma.tenantOnboarding.deleteMany({ where: { tenantId } });
        await prisma.tenant.deleteMany({ where: { id: tenantId } });
        await deleteOrgAuditRowsForOrganizations(prisma, organizationId);
        await prisma.organization.deleteMany({ where: { id: organizationId } });
        await prisma.user.deleteMany({ where: { emailHash: { in: emails.map((e) => hashForLookup(e)) } } });
        await prisma.$disconnect();
    });

    // ── A workspace invitation ────────────────────────────────────────

    it('stores a workspace link only as the hash of its token', async () => {
        const made = await inviteToTenant('stored');
        const stored = await storedToken('TenantInvite', made.invite.id);
        expect(stored).not.toBe(tokenOf(made.url));
        expect(stored).toBe(sha256(tokenOf(made.url)));
    });

    it.each([
        ['GET /admin/invites', invitesGET, 'invites'],
        ['GET /admin/members?view=invites', membersGET, 'members?view=invites'],
    ])('%s lists a pending invitation without its link', async (_label, handler, path) => {
        const made = await inviteToTenant('listed');
        const listing = await call(handler, `/api/t/${tag}/admin/${path}`);
        expect(listing.status).toBe(200);
        expectListedWithoutLink(listing.json, made.invite.id, tokenOf(made.url));
    });

    it.each([
        ['POST /admin/invites', invitesPOST, 'invites'],
        ['POST /admin/members', membersPOST, 'members'],
    ])('%s answers with the link, and the token nowhere but in it', async (_label, handler, path) => {
        const made = await invite(handler, `/api/t/${tag}/admin/${path}`, emailOf(`created-${path}`), 'READER');
        const token = tokenOf(made.url);
        expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);

        const { url: _url, ...rest } = made;
        expect(JSON.stringify(rest)).not.toContain(token);
        expect(JSON.stringify(rest)).not.toContain(sha256(token));
        expect(made.invite).toMatchObject({ email: emailOf(`created-${path}`), role: 'READER', tenantId });
    });

    it('a workspace link redeems; its stored value neither opens nor redeems anything', async () => {
        const joiner = await person('joiner');
        const made = await inviteToTenant('joiner');
        const stored = await storedToken('TenantInvite', made.invite.id);

        expect(await previewInviteByToken(stored, joiner.email)).toBeNull();
        await expect(
            redeemInvite({ token: stored, userId: joiner.id, userEmail: emailOf('joiner') }),
        ).rejects.toMatchObject({ status: 404 });
        expect(await prisma.tenantMembership.count({ where: { tenantId, userId: joiner.id } })).toBe(0);

        const token = tokenOf(made.url);
        expect(await previewInviteByToken(token, emailOf('joiner'))).toMatchObject({ matchesSession: true });
        await expect(
            redeemInvite({ token, userId: joiner.id, userEmail: emailOf('joiner') }),
        ).resolves.toMatchObject({ tenantId, role: 'EDITOR' });
    });

    it('inviting the same address again makes a new workspace link and ends the earlier one', async () => {
        const again = await person('again');
        const first = await inviteToTenant('again', 'READER');
        const second = await inviteToTenant('again', 'EDITOR');
        expect(second.invite.id).toBe(first.invite.id);
        expect(tokenOf(second.url)).not.toBe(tokenOf(first.url));

        await expect(
            redeemInvite({ token: tokenOf(first.url), userId: again.id, userEmail: emailOf('again') }),
        ).rejects.toMatchObject({ status: 404 });
        await expect(
            redeemInvite({ token: tokenOf(second.url), userId: again.id, userEmail: emailOf('again') }),
        ).resolves.toMatchObject({ tenantId, role: 'EDITOR' });
    });

    // ── An organization invitation ────────────────────────────────────

    it('stores an organization link only as the hash of its token', async () => {
        const made = await inviteToOrg('org-stored');
        expect(tokenOf(made.url)).toMatch(/^[A-Za-z0-9_-]{43}$/);
        const stored = await storedToken('OrgInvite', made.invite.id);
        expect(stored).not.toBe(tokenOf(made.url));
        expect(stored).toBe(sha256(tokenOf(made.url)));
    });

    it('the organization route lists a pending invitation without its link', async () => {
        const made = await inviteToOrg('org-listed');
        const listing = await call(orgInvitesGET, `/api/org/${tag}/invites`);
        expect(listing.status).toBe(200);
        expectListedWithoutLink((listing.json as { invites: unknown }).invites, made.invite.id, tokenOf(made.url));
    });

    it('the organization members page sends the browser a pending invitation without its link', async () => {
        const made = await inviteToOrg('org-page');
        const page = (await OrgMembersPage({ params: Promise.resolve({ orgSlug: tag }) })) as ReactElement<{
            invites: unknown;
        }>;
        expectListedWithoutLink(page.props.invites, made.invite.id, tokenOf(made.url));
    });

    it('an organization link redeems; its stored value neither opens nor redeems anything', async () => {
        const joiner = await person('org-joiner');
        const made = await inviteToOrg('org-joiner');
        const stored = await storedToken('OrgInvite', made.invite.id);

        expect(await previewOrgInviteByToken(stored, joiner.email)).toBeNull();
        await expect(
            redeemOrgInvite({ token: stored, userId: joiner.id, userEmail: emailOf('org-joiner') }),
        ).rejects.toMatchObject({ status: 404 });
        expect(await prisma.orgMembership.count({ where: { organizationId, userId: joiner.id } })).toBe(0);

        const token = tokenOf(made.url);
        expect(await previewOrgInviteByToken(token, emailOf('org-joiner'))).not.toBeNull();
        await expect(
            redeemOrgInvite({ token, userId: joiner.id, userEmail: emailOf('org-joiner') }),
        ).resolves.toMatchObject({ role: 'ORG_READER' });
    });

    it('inviting the same address again makes a new organization link and ends the earlier one', async () => {
        const again = await person('org-again');
        const first = await inviteToOrg('org-again');
        const second = await inviteToOrg('org-again');
        expect(tokenOf(second.url)).not.toBe(tokenOf(first.url));

        await expect(
            redeemOrgInvite({ token: tokenOf(first.url), userId: again.id, userEmail: emailOf('org-again') }),
        ).rejects.toMatchObject({ status: 404 });
        await expect(
            redeemOrgInvite({ token: tokenOf(second.url), userId: again.id, userEmail: emailOf('org-again') }),
        ).resolves.toMatchObject({ role: 'ORG_READER' });
    });
});
