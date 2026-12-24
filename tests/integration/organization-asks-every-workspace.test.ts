/**
 * An organization waits for the code of every workspace that wants one, also
 * when the session's membership claim is cut short, against the real tables.
 *
 * The claim names at most `MAX_JWT_MEMBERSHIPS` workspaces, so sign-in asked the
 * ones past it for nothing. An organization reads across its workspaces: its
 * APIs, its pages and the organization list read those workspaces from the
 * database and ask each as sign-in would have. A complete claim already
 * answered for every workspace, so it costs no membership read.
 */
import { NextRequest } from 'next/server';
import type { PrismaClient } from '@prisma/client';

import { DB_AVAILABLE } from './db-helper';
import { prismaTestClient } from '../helpers/db';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';

const authMock = jest.fn();
let sessionId: string | null = null;

jest.mock('@/auth', () => ({ __esModule: true, auth: () => authMock(), authOptions: {}, signOut: jest.fn() }));
jest.mock('@/lib/security/session-tracker', () => ({
    ...jest.requireActual('@/lib/security/session-tracker'),
    currentSessionIdOf: async () => sessionId,
    currentSessionIdFromCookies: async () => sessionId,
}));

import { GET as listOrgs, POST as createOrg } from '@/app/api/org/route';
import { getOrgCtx } from '@/app-layer/context';
import { getOrgServerContext } from '@/lib/server/org-context.server';
import { WORKSPACE_MFA_REQUIRED, challengeSlugOf } from '@/lib/auth/workspace-mfa';
import appPrisma from '@/lib/prisma';

const describeFn = DB_AVAILABLE ? describe : describe.skip;

describeFn('an organization and the workspaces past the claim', () => {
    let prisma: PrismaClient;
    const uniq = `org-claim-${Date.now()}`;
    const orgSlug = `${uniq}-org`;
    let userId = '';
    let orgId = '';
    let claimed = '';
    let beyond = '';

    beforeAll(async () => {
        prisma = prismaTestClient();
        await prisma.$connect();
        const user = await prisma.user.create({ data: { email: `${uniq}@example.com`, name: 'Many Workspaces' } });
        userId = user.id;
        const org = await prisma.organization.create({ data: { name: orgSlug, slug: orgSlug } });
        orgId = org.id;
        await prisma.orgMembership.create({
            data: { organizationId: orgId, userId, role: 'ORG_READER', acceptedAt: new Date() },
        });
        for (const name of ['claimed', 'beyond']) {
            const slug = `${uniq}-${name}`;
            const { id } = await prisma.tenant.create({ data: { name: slug, slug } });
            await prisma.tenantMembership.create({ data: { tenantId: id, userId, role: 'EDITOR', status: 'ACTIVE' } });
            await prisma.tenantSecuritySettings.create({ data: { tenantId: id, mfaPolicy: 'DISABLED' } });
            if (name === 'claimed') claimed = id;
            else beyond = id;
        }
    });

    beforeEach(async () => {
        await prisma.userSession.deleteMany({ where: { userId } });
        await prisma.tenantIdentityProvider.deleteMany({ where: { tenantId: beyond } });
        await prisma.tenantMembership.updateMany({ where: { userId }, data: { status: 'ACTIVE' } });
        await prisma.tenantSecuritySettings.update({ where: { tenantId: beyond }, data: { mfaPolicy: 'REQUIRED' } });
        sessionId = `${uniq}-session`;
        await prisma.userSession.create({
            data: { sessionId, userId, tenantId: claimed, expiresAt: new Date(Date.now() + 3_600_000) },
        });
        signedIn();
    });

    afterEach(() => jest.restoreAllMocks());

    afterAll(async () => {
        const tenants = [claimed, beyond];
        await prisma.userSession.deleteMany({ where: { userId } });
        await deleteAuditRowsForTenants(prisma, tenants);
        await prisma.tenantIdentityProvider.deleteMany({ where: { tenantId: { in: tenants } } });
        await prisma.tenantSecuritySettings.deleteMany({ where: { tenantId: { in: tenants } } });
        await prisma.tenantMembership.deleteMany({ where: { tenantId: { in: tenants } } });
        await prisma.tenant.deleteMany({ where: { id: { in: tenants } } });
        await prisma.organization.deleteMany({ where: { slug: { startsWith: uniq } } });
        await prisma.user.deleteMany({ where: { id: userId } });
        await prisma.$disconnect();
    });

    /** A session whose claim names one workspace, which owes no code. */
    let user: Record<string, unknown> = {};
    function signedIn(claims: Record<string, unknown> = {}) {
        user = {
            id: userId,
            tenantId: claimed,
            memberships: [{ slug: `${uniq}-claimed`, role: 'EDITOR', tenantId: claimed }],
            membershipsTruncated: true,
            mfaPending: false,
            mfaPendingTenantIds: [],
            signInMethod: 'oauth',
            ...claims,
        };
        authMock.mockResolvedValue({ user });
    }

    const list = () => listOrgs(new NextRequest('http://localhost/api/org'), { params: Promise.resolve({}) } as never);
    const create = (slug: string) =>
        createOrg(
            new NextRequest('http://localhost/api/org', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ name: slug, slug }),
            }),
            { params: Promise.resolve({}) } as never,
        );
    const api = () => getOrgCtx({ orgSlug }, new NextRequest(`http://localhost/api/org/${orgSlug}/tenants`));
    /** What the organization layout asks with. */
    const page = () => getOrgServerContext({ orgSlug, userId, ssoTenantId: null, mfa: user });
    const refusal = { status: 403, message: WORKSPACE_MFA_REQUIRED };

    async function expectAllOpen() {
        expect((await list()).status).toBe(200);
        await expect(api()).resolves.toMatchObject({ organizationId: orgId });
        await expect(page()).resolves.toMatchObject({ organization: { id: orgId } });
    }

    it('is refused while a workspace past the claim wants a code this session has not given', async () => {
        await expect(api()).rejects.toMatchObject(refusal);
        await expect(getOrgCtx({ orgSlug })).rejects.toMatchObject(refusal);
        expect((await list()).status).toBe(403);
        expect((await create(`${uniq}-new`)).status).toBe(403);
        expect(await prisma.organization.count({ where: { slug: `${uniq}-new` } })).toBe(0);

        // No session on record clears nothing.
        sessionId = null;
        await expect(api()).rejects.toMatchObject(refusal);
    });

    it('names the workspace whose challenge a page is sent to', async () => {
        const err = await page().catch((e: unknown) => e);
        expect(err).toMatchObject(refusal);
        expect(challengeSlugOf(err)).toBe(`${uniq}-beyond`);
    });

    it('says the same about an organization that does not exist', async () => {
        await expect(getOrgCtx({ orgSlug: `${uniq}-none` })).rejects.toMatchObject(refusal);
    });

    it('opens once this session gave that workspace its code', async () => {
        await prisma.userSession.update({ where: { sessionId: sessionId! }, data: { mfaPassedTenantIds: [beyond] } });
        await expectAllOpen();
    });

    it('opens when no workspace past the claim wants a code, or the person has left it', async () => {
        await prisma.tenantSecuritySettings.update({ where: { tenantId: beyond }, data: { mfaPolicy: 'DISABLED' } });
        await expectAllOpen();
        await prisma.tenantSecuritySettings.update({ where: { tenantId: beyond }, data: { mfaPolicy: 'REQUIRED' } });
        await prisma.tenantMembership.updateMany({ where: { userId, tenantId: beyond }, data: { status: 'REMOVED' } });
        await expectAllOpen();
    });

    it('does not wait for a workspace that does not admit this session', async () => {
        signedIn({ entraGateDeniedTenantIds: [beyond] });
        await expectAllOpen();

        // Its own SSO is enforced, and this session was not opened through it.
        signedIn();
        await prisma.tenantIdentityProvider.create({
            data: { tenantId: beyond, name: 'SSO', type: 'OIDC', isEnabled: true, isEnforced: true, configJson: {} },
        });
        await expectAllOpen();
    });

    it('reads no membership when the claim is complete', async () => {
        signedIn({ membershipsTruncated: false });
        const read = jest.spyOn(appPrisma.tenantMembership, 'findMany');
        await expectAllOpen();
        expect(read).not.toHaveBeenCalled();
    });
});
