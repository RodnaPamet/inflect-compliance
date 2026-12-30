/**
 * A passkey on the person's phone, by our own QR code: a device that signs for
 * real, the real WebAuthn library and the real tables. What matters is what
 * counts before the number is typed (nothing) and whose number is taken.
 */
import type { PrismaClient } from '@prisma/client';

import { DB_AVAILABLE } from './db-helper';
import { prismaTestClient } from '../helpers/db';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { makeRequestContext } from '../helpers/make-context';
import { PasskeyDevice } from '../helpers/passkey-device';

const authMock = jest.fn();
let sessionId = '';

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

import {
    answerPhoneLink,
    finishPhoneChallenge,
    finishPhoneEnrollment,
    MAX_NUMBER_TRIES,
    openPhoneLink,
    startPhoneChallenge,
    startPhoneEnrollment,
} from '@/app-layer/usecases/passkey-phone';

const describeFn = DB_AVAILABLE ? describe : describe.skip;

const HOST = { rpId: 'app.example.test', origins: ['https://app.example.test'], related: ['old.example.test'] };
const HERE = { rpId: HOST.rpId, origin: HOST.origins[0] };
const OTHER_HOST = { rpId: 'audit.example.test', origins: ['https://audit.example.test'], related: [] };

describeFn('a passkey on the phone, by QR code', () => {
    let prisma: PrismaClient;
    const uniq = `passkey-phone-${Date.now()}`;
    let tenantId = '';
    let otherTenantId = '';
    let userId = '';
    let strangerId = '';

    beforeAll(async () => {
        prisma = prismaTestClient();
        await prisma.$connect();
        tenantId = (await prisma.tenant.create({ data: { name: uniq, slug: uniq } })).id;
        otherTenantId = (await prisma.tenant.create({ data: { name: `${uniq}-b`, slug: `${uniq}-b` } })).id;
        userId = (await prisma.user.create({ data: { email: `${uniq}@example.com`, name: 'Pat Key' } })).id;
        strangerId = (await prisma.user.create({ data: { email: `${uniq}-x@example.com`, name: 'Sam Else' } })).id;
        for (const [person, workspace] of [
            [userId, tenantId],
            [userId, otherTenantId],
            [strangerId, tenantId],
        ]) {
            await prisma.tenantMembership.create({
                data: { tenantId: workspace, userId: person, role: 'EDITOR', status: 'ACTIVE' },
            });
        }
        await prisma.tenantSecuritySettings.create({ data: { tenantId, mfaPolicy: 'OPTIONAL' } });
    });

    beforeEach(async () => {
        const mine = { userId: { in: [userId, strangerId] } };
        await prisma.userPasskey.deleteMany({ where: mine });
        await prisma.passkeyPhoneLink.deleteMany({ where: mine });
        await prisma.userMfaEnrollment.deleteMany({ where: mine });
        await prisma.userSession.deleteMany({ where: mine });
        await signIn();
    });

    afterAll(async () => {
        const people = [userId, strangerId];
        const workspaces = [tenantId, otherTenantId];
        await prisma.userPasskey.deleteMany({ where: { userId: { in: people } } });
        await prisma.userMfaEnrollment.deleteMany({ where: { userId: { in: people } } });
        await prisma.userSession.deleteMany({ where: { userId: { in: people } } });
        await prisma.verificationToken.deleteMany({ where: { OR: people.map((id) => ({ identifier: { contains: id } })) } });
        await deleteAuditRowsForTenants(prisma, workspaces);
        await prisma.tenantSecuritySettings.deleteMany({ where: { tenantId: { in: workspaces } } });
        await prisma.tenantMembership.deleteMany({ where: { tenantId: { in: workspaces } } });
        await prisma.tenant.deleteMany({ where: { id: { in: workspaces } } });
        await prisma.user.deleteMany({ where: { id: { in: people } } });
        await prisma.$disconnect();
    });

    /** A fresh sign-in of `person`, held at the workspace until a factor is given. */
    async function signIn(person = userId): Promise<string> {
        sessionId = `${uniq}-${Math.random()}`;
        await prisma.userSession.create({
            data: { sessionId, userId: person, tenantId, expiresAt: new Date(Date.now() + 3_600_000) },
        });
        // The session callback reads the pass back off this row on every request.
        authMock.mockImplementation(async () => ({
            user: {
                id: person,
                tenantId,
                memberships: [{ slug: uniq, role: 'EDITOR', tenantId }],
                mfaPending: !(await passes()).includes(tenantId),
                mfaPendingTenantIds: [],
            },
        }));
        return sessionId;
    }

    const ctx = (person = userId) => makeRequestContext('EDITOR', { userId: person, tenantId, tenantSlug: uniq });
    const passes = async () =>
        (await prisma.userSession.findUniqueOrThrow({ where: { sessionId } })).mfaPassedTenantIds;

    const asker = (over: { tenantId?: string; sessionId?: string } = {}) => ({
        userId,
        tenantId,
        sessionId,
        host: HOST,
        ...over,
    });
    const wrong = (number: string) => (number === '000000' ? '000001' : '000000');
    const mine = () => prisma.userPasskey.count({ where: { userId } });

    /** The phone's half of adding one: scan, make, and read the number off the screen. */
    async function makeOnPhone(token: string, device: PasskeyDevice): Promise<string | null> {
        const link = await openPhoneLink({ token, host: HOST, productName: 'Inflect' });
        if (!link) return null;
        return answerPhoneLink({
            token,
            host: HOST,
            response: device.create({ challenge: link.options.challenge, ...HERE }),
        });
    }
    async function useOnPhone(token: string, device: PasskeyDevice): Promise<string | null> {
        const link = await openPhoneLink({ token, host: HOST, productName: 'Inflect' });
        if (!link) return null;
        return answerPhoneLink({ token, host: HOST, response: device.get({ challenge: link.options.challenge, ...HERE }) });
    }
    const startAdding = () => startPhoneEnrollment(ctx(), { host: HOST, sessionId });
    const finishAdding = (token: string, number: string, person = userId) =>
        finishPhoneEnrollment(ctx(person), { host: HOST, sessionId, token, number });

    /** A person with a passkey on their phone, at a fresh sign-in. */
    async function withPhone(): Promise<PasskeyDevice> {
        const phone = new PasskeyDevice(true);
        const { token } = await startAdding();
        await finishAdding(token, (await makeOnPhone(token, phone))!);
        await signIn();
        return phone;
    }

    describe('adding one', () => {
        it('tells the phone whose it is, and adds it only when its number is typed', async () => {
            const { token } = await startAdding();
            expect(await openPhoneLink({ token, host: HOST, productName: 'Inflect' })).toMatchObject({
                purpose: 'enroll',
                email: `${uniq}@example.com`,
                workspace: uniq,
            });
            expect(await finishAdding(token, '123456')).toEqual({ success: false, reason: 'NOT_YET' });

            const phone = new PasskeyDevice(true);
            const number = (await makeOnPhone(token, phone))!;
            expect(number).toMatch(/^\d{6}$/);
            expect(await mine()).toBe(0);
            expect(await passes()).toEqual([]);

            expect(await finishAdding(token, wrong(number))).toEqual({ success: false, reason: 'WRONG_NUMBER' });
            expect(await mine()).toBe(0);
            expect(await finishAdding(token, number)).toEqual({ success: true });
            expect(await prisma.userPasskey.findFirstOrThrow({ where: { userId } })).toMatchObject({
                tenantId,
                rpId: HOST.rpId,
                credentialId: phone.id,
                synced: true,
            });
            expect(await passes()).toEqual([tenantId]);
            // Spent: the same number adds nothing twice.
            expect(await finishAdding(token, number)).toEqual({ success: false, reason: 'START_AGAIN' });
        });

        it('takes one phone’s answer: a second one gets no number', async () => {
            const { token } = await startAdding();
            expect(await makeOnPhone(token, new PasskeyDevice())).not.toBeNull();
            expect(await makeOnPhone(token, new PasskeyDevice())).toBeNull();
        });

        it('asks for the factor already held first', async () => {
            await withPhone();
            await expect(startAdding()).rejects.toMatchObject({ status: 403 });
        });

        it('is over after five wrong numbers, also with the right one', async () => {
            const { token } = await startAdding();
            const number = (await makeOnPhone(token, new PasskeyDevice()))!;
            const answers = await Promise.all(
                Array.from({ length: MAX_NUMBER_TRIES + 2 }, () => finishAdding(token, wrong(number))),
            );
            expect(answers.filter((a) => !a.success && a.reason === 'WRONG_NUMBER')).toHaveLength(MAX_NUMBER_TRIES);
            expect(await finishAdding(token, number)).toEqual({ success: false, reason: 'START_AGAIN' });
            expect(await mine()).toBe(0);
        });
    });

    describe('answering the challenge', () => {
        it('passes this session once the number is typed, and not before', async () => {
            const phone = await withPhone();
            const { token } = await startPhoneChallenge(asker());
            const number = (await useOnPhone(token, phone))!;
            expect(await passes()).toEqual([]);

            expect(await finishPhoneChallenge({ ...asker(), token, number: wrong(number) })).toEqual({
                success: false,
                reason: 'WRONG_NUMBER',
            });
            expect(await passes()).toEqual([]);
            expect(await finishPhoneChallenge({ ...asker(), token, number })).toEqual({ success: true });
            expect(await passes()).toEqual([tenantId]);
        });

        it('gives nothing to another sign-in of the same person', async () => {
            const phone = await withPhone();
            const { token } = await startPhoneChallenge(asker());
            const number = (await useOnPhone(token, phone))!;
            await signIn();
            expect(await finishPhoneChallenge({ ...asker(), token, number })).toEqual({
                success: false,
                reason: 'START_AGAIN',
            });
            expect(await passes()).toEqual([]);
        });

        it('gives nothing in another workspace', async () => {
            const phone = await withPhone();
            const { token } = await startPhoneChallenge(asker());
            const number = (await useOnPhone(token, phone))!;
            expect(await finishPhoneChallenge({ ...asker({ tenantId: otherTenantId }), token, number })).toEqual({
                success: false,
                reason: 'START_AGAIN',
            });
        });

        it('refuses a passkey that is not the person’s, and one being added', async () => {
            await withPhone();
            const { token } = await startPhoneChallenge(asker());
            expect(await useOnPhone(token, new PasskeyDevice())).toBeNull();
            expect(await makeOnPhone(token, new PasskeyDevice())).toBeNull();
            expect(await mine()).toBe(1);
        });

        it('takes a passkey made on another of our hosts, on this host’s page only', async () => {
            const phone = await withPhone();
            await prisma.userPasskey.updateMany({ where: { userId }, data: { rpId: 'old.example.test' } });
            const answer = async (token: string, origin: string) => {
                const link = await openPhoneLink({ token, host: HOST, productName: 'Inflect' });
                expect(link!.options).toMatchObject({ rpId: 'old.example.test' });
                const made = { challenge: link!.options.challenge, rpId: 'old.example.test', origin };
                return answerPhoneLink({ token, host: HOST, response: phone.get(made) });
            };
            const { token } = await startPhoneChallenge(asker());
            expect(await answer(token, 'https://old.example.test')).toBeNull();
            const number = (await answer(token, HERE.origin))!;
            expect(await finishPhoneChallenge({ ...asker(), token, number })).toEqual({ success: true });
            expect(await passes()).toEqual([tenantId]);
        });

        it('is not offered to somebody with no passkey here', async () => {
            await expect(startPhoneChallenge(asker())).rejects.toMatchObject({ status: 400 });
        });
    });

    describe('a link that is not good', () => {
        it.each([
            ['expired', async () => void (await prisma.passkeyPhoneLink.updateMany({ where: { userId }, data: { expiresAt: new Date(0) } }))],
            ['replaced by a newer one', async () => void (await startAdding())],
        ])('opens nothing once %s', async (_why, happen) => {
            const { token } = await startAdding();
            await happen();
            expect(await openPhoneLink({ token, host: HOST, productName: 'Inflect' })).toBeNull();
            expect(await finishAdding(token, '123456')).toEqual({ success: false, reason: 'START_AGAIN' });
        });

        it('opens nothing on another host', async () => {
            const { token } = await startAdding();
            expect(await openPhoneLink({ token, host: OTHER_HOST, productName: 'Inflect' })).toBeNull();
        });

        it('keeps neither the secret nor the number', async () => {
            const { token } = await startAdding();
            const number = (await makeOnPhone(token, new PasskeyDevice()))!;
            const row = JSON.stringify(await prisma.passkeyPhoneLink.findFirstOrThrow({ where: { userId } }));
            expect(row).not.toContain(token);
            expect(row).not.toContain(`"${number}"`);
        });
    });
});
