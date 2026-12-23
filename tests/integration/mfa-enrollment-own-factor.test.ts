/**
 * A person's own second factor in one workspace, against the real tables.
 *
 * A verified authenticator is never started over, and it is removed only by a
 * session whose own row records that it gave this workspace's code. Both rules
 * read rows (the enrolment's unique key, `UserSession.mfaPassedTenantIds`), so
 * they are asked here of Postgres rather than of a mock.
 */
import type { PrismaClient } from '@prisma/client';

import { DB_AVAILABLE } from './db-helper';
import { prismaTestClient } from '../helpers/db';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { makeRequestContext } from '../helpers/make-context';

const authMock = jest.fn();
let sessionId: string | null = null;

jest.mock('@/auth', () => ({
    __esModule: true,
    auth: () => authMock(),
    authOptions: {},
    signOut: jest.fn(),
}));
jest.mock('@/lib/security/session-tracker', () => ({
    ...jest.requireActual('@/lib/security/session-tracker'),
    currentSessionIdFromCookies: async () => sessionId,
}));
jest.mock('@/lib/mailer', () => ({
    ...jest.requireActual('@/lib/mailer'),
    sendEmail: jest.fn(async () => undefined),
}));

import { removeMfaEnrollment, startMfaEnrollment } from '@/app-layer/usecases/mfa-enrollment';

const describeFn = DB_AVAILABLE ? describe : describe.skip;

describeFn('a person’s own authenticator', () => {
    let prisma: PrismaClient;
    const uniq = `mfa-own-${Date.now()}`;
    let tenantId = '';
    let userId = '';

    beforeAll(async () => {
        prisma = prismaTestClient();
        await prisma.$connect();
        const tenant = await prisma.tenant.create({ data: { name: uniq, slug: uniq } });
        tenantId = tenant.id;
        const user = await prisma.user.create({ data: { email: `${uniq}@example.com`, name: 'Own Factor' } });
        userId = user.id;
        await prisma.tenantMembership.create({ data: { tenantId, userId, role: 'EDITOR', status: 'ACTIVE' } });
        await prisma.tenantSecuritySettings.create({ data: { tenantId, mfaPolicy: 'OPTIONAL' } });
    });

    beforeEach(async () => {
        await prisma.userMfaEnrollment.deleteMany({ where: { userId } });
        await prisma.userSession.deleteMany({ where: { userId } });
        await prisma.userMfaEnrollment.create({
            data: { tenantId, userId, type: 'TOTP', secretEncrypted: 'kept', isVerified: true, verifiedAt: new Date() },
        });
        sessionId = `${uniq}-session`;
        await prisma.userSession.create({
            data: { sessionId, userId, tenantId, expiresAt: new Date(Date.now() + 3_600_000) },
        });
        authMock.mockResolvedValue({
            user: {
                id: userId,
                tenantId,
                memberships: [{ slug: uniq, role: 'EDITOR', tenantId }],
                mfaPending: false,
                mfaPendingTenantIds: [],
            },
        });
    });

    afterAll(async () => {
        await prisma.userMfaEnrollment.deleteMany({ where: { userId } });
        await prisma.userSession.deleteMany({ where: { userId } });
        await deleteAuditRowsForTenants(prisma, [tenantId]);
        await prisma.tenantSecuritySettings.deleteMany({ where: { tenantId } });
        await prisma.tenantMembership.deleteMany({ where: { tenantId } });
        await prisma.tenant.deleteMany({ where: { id: tenantId } });
        await prisma.user.deleteMany({ where: { id: userId } });
        await prisma.$disconnect();
    });

    const ctx = () => makeRequestContext('EDITOR', { userId, tenantId, tenantSlug: uniq });
    const enrolment = () => prisma.userMfaEnrollment.findFirst({ where: { userId, tenantId } });

    it('is not started over while it is verified, and is while it is not', async () => {
        // Nor by a session that has not given the code it already has.
        await expect(startMfaEnrollment(ctx())).rejects.toMatchObject({ status: 403 });
        await prisma.userSession.update({
            where: { sessionId: sessionId! },
            data: { mfaPassedTenantIds: [tenantId] },
        });
        await expect(startMfaEnrollment(ctx())).rejects.toMatchObject({ status: 409 });
        expect(await enrolment()).toMatchObject({ secretEncrypted: 'kept', isVerified: true });

        await prisma.userMfaEnrollment.updateMany({ where: { userId }, data: { isVerified: false } });
        await expect(startMfaEnrollment(ctx())).resolves.toMatchObject({ secret: expect.any(String) });
        expect((await enrolment())?.secretEncrypted).not.toBe('kept');
    });

    it('is removed only by a session that gave this workspace’s code', async () => {
        await expect(removeMfaEnrollment(ctx())).rejects.toMatchObject({
            status: 403,
            details: { reason: 'MFA_CHALLENGE_REQUIRED' },
        });
        expect(await enrolment()).not.toBeNull();

        // Another workspace's code says nothing about this one.
        await prisma.userSession.update({
            where: { sessionId: sessionId! },
            data: { mfaPassedTenantIds: ['another-workspace'] },
        });
        await expect(removeMfaEnrollment(ctx())).rejects.toMatchObject({ status: 403 });

        await prisma.userSession.update({
            where: { sessionId: sessionId! },
            data: { mfaPassedTenantIds: [tenantId] },
        });
        await expect(removeMfaEnrollment(ctx())).resolves.toEqual({ removed: true });
        expect(await enrolment()).toBeNull();
    });
});
