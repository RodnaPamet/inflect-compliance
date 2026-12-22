/**
 * A password change asks for the code of every workspace that wants one, also
 * when the session's membership claim is cut short, against the real tables.
 *
 * The claim names at most `MAX_JWT_MEMBERSHIPS` workspaces, so sign-in asked
 * the ones past it for nothing. The new password opens those too: the route
 * reads them from the database and asks each as sign-in would have. A complete
 * claim already answered for every workspace, so it costs no membership read.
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
}));
jest.mock('@/lib/security/password-check', () => ({ checkPasswordAgainstHIBP: async () => ({ breached: false }) }));
jest.mock('@/lib/mailer', () => ({ ...jest.requireActual('@/lib/mailer'), sendEmail: jest.fn(async () => undefined) }));

import { POST } from '@/app/api/auth/change-password/route';
import { hashPassword } from '@/lib/auth/passwords';
import appPrisma from '@/lib/prisma';

const describeFn = DB_AVAILABLE ? describe : describe.skip;

const CURRENT = 'current-password-1';
const NEXT = 'another-password-2';

describeFn('a password change and the workspaces past the claim', () => {
    let prisma: PrismaClient;
    const uniq = `pw-claim-${Date.now()}`;
    let userId = '';
    let claimed = '';
    let beyond = '';
    let currentHash = '';

    beforeAll(async () => {
        prisma = prismaTestClient();
        await prisma.$connect();
        currentHash = await hashPassword(CURRENT);
        const user = await prisma.user.create({ data: { email: `${uniq}@example.com`, name: 'Many Workspaces' } });
        userId = user.id;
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
        await prisma.user.update({ where: { id: userId }, data: { passwordHash: currentHash } });
        await prisma.tenantMembership.updateMany({ where: { userId }, data: { status: 'ACTIVE' } });
        await prisma.tenantSecuritySettings.update({ where: { tenantId: beyond }, data: { mfaPolicy: 'REQUIRED' } });
        sessionId = `${uniq}-session`;
        await prisma.userSession.create({
            data: { sessionId, userId, tenantId: claimed, expiresAt: new Date(Date.now() + 3_600_000) },
        });
        signedIn({ membershipsTruncated: true });
    });

    afterEach(() => jest.restoreAllMocks());

    afterAll(async () => {
        const tenants = [claimed, beyond];
        await prisma.userSession.deleteMany({ where: { userId } });
        await deleteAuditRowsForTenants(prisma, tenants);
        await prisma.tenantSecuritySettings.deleteMany({ where: { tenantId: { in: tenants } } });
        await prisma.tenantMembership.deleteMany({ where: { tenantId: { in: tenants } } });
        await prisma.tenant.deleteMany({ where: { id: { in: tenants } } });
        await prisma.user.deleteMany({ where: { id: userId } });
        await prisma.$disconnect();
    });

    /** A session whose claim names one workspace, which owes no code. */
    function signedIn(claims: { membershipsTruncated: boolean }) {
        authMock.mockResolvedValue({
            user: {
                id: userId,
                tenantId: claimed,
                memberships: [{ slug: `${uniq}-claimed`, role: 'EDITOR', tenantId: claimed }],
                mfaPending: false,
                mfaPendingTenantIds: [],
                ...claims,
            },
        });
    }

    const change = () =>
        POST(
            new NextRequest('http://localhost/api/auth/change-password', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ currentPassword: CURRENT, newPassword: NEXT }),
            }),
            { params: Promise.resolve({}) } as never,
        );
    const passwordChanged = async () =>
        (await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { passwordHash: true } })).passwordHash !==
        currentHash;

    it('is refused while a workspace past the claim wants a code this session has not given', async () => {
        const res = await change();
        expect(res.status).toBe(403);
        expect(await res.json()).toMatchObject({ code: 'MFA_REQUIRED' });
        expect(await passwordChanged()).toBe(false);

        // Another session's code, or none on record for this one, clears nothing.
        sessionId = null;
        expect((await change()).status).toBe(403);
    });

    it('goes through once this session gave that workspace its code', async () => {
        await prisma.userSession.update({ where: { sessionId: sessionId! }, data: { mfaPassedTenantIds: [beyond] } });
        expect((await change()).status).toBe(200);
        expect(await passwordChanged()).toBe(true);
    });

    it('goes through when no workspace past the claim wants a code', async () => {
        await prisma.tenantSecuritySettings.update({ where: { tenantId: beyond }, data: { mfaPolicy: 'DISABLED' } });
        expect((await change()).status).toBe(200);
    });

    it('does not ask a workspace the person has left', async () => {
        await prisma.tenantMembership.updateMany({ where: { userId, tenantId: beyond }, data: { status: 'REMOVED' } });
        expect((await change()).status).toBe(200);
    });

    it('reads no membership when the claim is complete', async () => {
        signedIn({ membershipsTruncated: false });
        const read = jest.spyOn(appPrisma.tenantMembership, 'findMany');
        expect((await change()).status).toBe(200);
        expect(read).not.toHaveBeenCalled();
    });
});
