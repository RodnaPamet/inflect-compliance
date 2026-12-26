/**
 * A person's own second factor in one workspace, against the real tables.
 *
 * A verified authenticator is never started over, and it is removed only by a
 * session whose own row records that it gave this workspace's code. Both rules
 * read rows (the enrolment's unique key, `UserSession.mfaPassedTenantIds`), so
 * they are asked here of Postgres rather than of a mock. So is the last factor
 * staying where one is required, which two removals at once must not get past.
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
import { removePasskey } from '@/app-layer/usecases/passkeys';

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
        await prisma.userPasskey.deleteMany({ where: { userId } });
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
        await prisma.userPasskey.deleteMany({ where: { userId } });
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

    describe('the last one', () => {
        const LAST = { status: 409, details: { reason: 'LAST_SECOND_FACTOR_STAYS' } };
        const as = (role: 'EDITOR' | 'CLIENT') => makeRequestContext(role, { userId, tenantId, tenantSlug: uniq });
        const policy = (mfaPolicy: 'DISABLED' | 'OPTIONAL' | 'REQUIRED') =>
            prisma.tenantSecuritySettings.update({ where: { tenantId }, data: { mfaPolicy } });
        const addPasskey = async (n = 1) =>
            (
                await prisma.userPasskey.create({
                    data: {
                        userId,
                        tenantId,
                        rpId: 'app.example.test',
                        credentialId: `${uniq}-${n}`,
                        publicKey: 'AA',
                        signCount: 0,
                    },
                })
            ).id;
        const held = async () =>
            (await prisma.userMfaEnrollment.count({ where: { userId, tenantId } }))
            + (await prisma.userPasskey.count({ where: { userId, tenantId } }));

        beforeEach(async () => {
            await prisma.userSession.update({
                where: { sessionId: sessionId! },
                data: { mfaPassedTenantIds: [tenantId] },
            });
        });
        afterAll(() => policy('OPTIONAL'));

        it.each([
            ['EDITOR', 'REQUIRED'],
            ['CLIENT', 'DISABLED'],
        ] as const)('stays for a member (%s) of a workspace set to %s, whichever kind it is', async (role, set) => {
            await policy(set);
            await expect(removeMfaEnrollment(as(role))).rejects.toMatchObject(LAST);
            expect(await held()).toBe(1);

            // With a passkey beside it, either goes, and then the other stays.
            const passkeyId = await addPasskey();
            await expect(removeMfaEnrollment(as(role))).resolves.toEqual({ removed: true });
            await expect(removePasskey(as(role), passkeyId)).rejects.toMatchObject(LAST);
            expect(await held()).toBe(1);

            const second = await addPasskey(2);
            await removePasskey(as(role), passkeyId);
            await expect(removePasskey(as(role), second)).rejects.toMatchObject(LAST);
            // Somebody else's passkey, or none, is still "not found".
            await expect(removePasskey(as(role), passkeyId)).rejects.toMatchObject({ status: 404 });
        });

        it('goes where none is required', async () => {
            await policy('DISABLED');
            await expect(removeMfaEnrollment(as('EDITOR'))).resolves.toEqual({ removed: true });
            expect(await held()).toBe(0);
        });

        it('is not an app that was never verified: that one is removed, and does not count', async () => {
            await policy('REQUIRED');
            await prisma.userMfaEnrollment.updateMany({ where: { userId }, data: { isVerified: false } });
            const passkeyId = await addPasskey();
            await expect(removePasskey(as('EDITOR'), passkeyId)).rejects.toMatchObject(LAST);
            await expect(removeMfaEnrollment(as('EDITOR'))).resolves.toEqual({ removed: true });
        });

        it('stays when both are removed at once: one goes, the other is refused', async () => {
            await policy('REQUIRED');
            const passkeyId = await addPasskey();
            let release = () => {};
            const released = new Promise<void>((resolve) => (release = resolve));
            // Both rows are held, so each removal has done all its reading
            // before either can delete.
            let holding = () => {};
            const isHolding = new Promise<void>((resolve) => (holding = resolve));
            const holder = prisma.$transaction(async (tx) => {
                await tx.$queryRaw`SELECT "id" FROM "UserMfaEnrollment" WHERE "userId" = ${userId} FOR UPDATE`;
                await tx.$queryRaw`SELECT "id" FROM "UserPasskey" WHERE "userId" = ${userId} FOR UPDATE`;
                holding();
                await released;
            });
            await isHolding;
            const both = Promise.allSettled([
                removeMfaEnrollment(as('EDITOR')),
                removePasskey(as('EDITOR'), passkeyId),
            ]);
            await new Promise((resolve) => setTimeout(resolve, 700));
            release();
            await holder;
            const results = await both;
            expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
            expect(results.find((r) => r.status === 'rejected')).toMatchObject({ reason: LAST });
            expect(await held()).toBe(1);
        });

        it('goes with an administrator’s reset, which leaves none', async () => {
            await policy('REQUIRED');
            await addPasskey();
            const adminId = `${uniq}-admin`;
            await prisma.user.create({ data: { id: adminId, email: `${uniq}-admin@example.com`, name: 'Reset Admin' } });
            try {
                await prisma.userSession.create({
                    data: {
                        sessionId: adminId,
                        userId: adminId,
                        tenantId,
                        expiresAt: new Date(Date.now() + 3_600_000),
                        mfaPassedTenantIds: [tenantId],
                    },
                });
                sessionId = adminId;
                authMock.mockResolvedValue({
                    user: { id: adminId, tenantId, memberships: [], mfaPending: false, mfaPendingTenantIds: [] },
                });
                const admin = makeRequestContext('ADMIN', { userId: adminId, tenantId, tenantSlug: uniq });
                await expect(removeMfaEnrollment(admin, userId)).resolves.toEqual({ removed: true });
                expect(await held()).toBe(0);
            } finally {
                await prisma.userSession.deleteMany({ where: { userId: adminId } });
                await deleteAuditRowsForTenants(prisma, [tenantId]);
                await prisma.user.delete({ where: { id: adminId } });
            }
        });
    });
});
