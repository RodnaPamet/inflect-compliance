/**
 * Passkeys as a second factor, end to end on the server: a device that signs
 * for real, the real WebAuthn library and the real tables. What a pass is worth
 * is read where the sign-in reads it, `UserSession.mfaPassedTenantIds`.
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
    finishPasskeyEnrollment,
    listPasskeys,
    MAX_PASSKEYS_PER_WORKSPACE,
    removePasskey,
    startPasskeyChallenge,
    startPasskeyEnrollment,
    verifyPasskeyChallenge,
} from '@/app-layer/usecases/passkeys';
import { removeMfaEnrollment } from '@/app-layer/usecases/mfa-enrollment';
import type { PasskeyHost } from '@/lib/auth/passkey-host';
import { workspacesAskingForCode } from '@/lib/auth/workspace-mfa';

const describeFn = DB_AVAILABLE ? describe : describe.skip;

const HOST = { rpId: 'app.example.test', origins: ['https://app.example.test'], related: ['audit.example.test'] };
const HERE = { rpId: HOST.rpId, origin: HOST.origins[0] };
const OTHER_HOST = { rpId: 'audit.example.test', origins: ['https://audit.example.test'], related: ['app.example.test'] };
/** A host of another deployment, or of this one before the two knew each other. */
const STRANGE_HOST: PasskeyHost = { rpId: 'else.example.test', origins: ['https://else.example.test'], related: [] };

describeFn('a passkey as the second factor', () => {
    let prisma: PrismaClient;
    const uniq = `passkey-${Date.now()}`;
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

    const startAdding = (person = userId, host = HOST) =>
        startPasskeyEnrollment(ctx(person), { host, sessionId, productName: 'Inflect' });
    const finishAdding = (response: ReturnType<PasskeyDevice['create']>, person = userId, host = HOST) =>
        finishPasskeyEnrollment(ctx(person), { host, sessionId, response });
    async function add(device: PasskeyDevice, person = userId) {
        const { challenge } = await startAdding(person);
        return finishAdding(device.create({ challenge, ...HERE }), person);
    }

    const ask = (over: { tenantId?: string; host?: PasskeyHost } = {}) =>
        startPasskeyChallenge({ userId, tenantId, sessionId, host: HOST, ...over });
    const answer = (response: ReturnType<PasskeyDevice['get']>, over: { tenantId?: string; sessionId?: string; host?: PasskeyHost } = {}) =>
        verifyPasskeyChallenge({ userId, tenantId, sessionId, host: HOST, response, remaining: 4, ...over });

    describe('adding one', () => {
        it('keeps the public half and counts as this session’s pass', async () => {
            const device = new PasskeyDevice(true);
            expect(await add(device)).toEqual({ success: true, passkeyId: expect.any(String) });

            expect(await prisma.userPasskey.findFirst({ where: { userId } })).toMatchObject({
                tenantId,
                rpId: HOST.rpId,
                credentialId: device.id,
                transports: ['internal'],
                synced: true,
                lastUsedAt: null,
            });
            expect(await passes()).toEqual([tenantId]);
            expect(
                await prisma.auditLog.findFirst({ where: { tenantId, action: 'MFA_ENROLLED', entity: 'UserPasskey' } }),
            ).toMatchObject({ userId });
        });

        it('makes the workspace ask for it at the next sign-in, as an authenticator app does', async () => {
            expect(await workspacesAskingForCode(userId, [tenantId])).not.toContain(tenantId);
            await add(new PasskeyDevice());
            expect(await workspacesAskingForCode(userId, [tenantId])).toContain(tenantId);
        });

        it.each([
            ['a page on another site', { origin: 'https://evil.example' }],
            ['another host’s passkey', { rpId: 'evil.example' }],
            ['a device nobody unlocked', { userVerified: false }],
            ['a challenge the server never gave', { challenge: Buffer.from('made up').toString('base64url') }],
        ])('refuses %s', async (_name, wrong) => {
            const { challenge } = await startAdding();
            const response = new PasskeyDevice().create({ challenge, ...HERE, ...wrong });
            expect(await finishAdding(response)).toEqual({ success: false });
            expect(await prisma.userPasskey.count({ where: { userId } })).toBe(0);
            expect(await passes()).toEqual([]);
        });

        it('spends the challenge: the same answer again adds nothing', async () => {
            const { challenge } = await startAdding();
            const response = new PasskeyDevice().create({ challenge, ...HERE });
            expect((await finishAdding(response)).success).toBe(true);
            expect(await finishAdding(response)).toEqual({ success: false });
        });

        it('does not take one that is somebody else’s', async () => {
            const device = new PasskeyDevice();
            await add(device);
            await signIn(strangerId);
            await expect(add(device, strangerId)).rejects.toMatchObject({ status: 409 });
        });

        it('needs the factor one already has, so a stolen password cannot add another', async () => {
            await add(new PasskeyDevice());
            await signIn();
            await expect(startAdding()).rejects.toMatchObject({
                status: 403,
                details: { reason: 'MFA_CHALLENGE_REQUIRED' },
            });
        });

        it('offers the browser what is already there, and stops at the limit', async () => {
            const first = new PasskeyDevice();
            await add(first);
            expect((await startAdding()).excludeCredentials).toEqual([expect.objectContaining({ id: first.id })]);
            // One made on the other host is not on offer here.
            expect((await startAdding(userId, OTHER_HOST)).excludeCredentials).toEqual([]);

            for (let i = 1; i < MAX_PASSKEYS_PER_WORKSPACE; i++) await add(new PasskeyDevice());
            await expect(startAdding()).rejects.toMatchObject({ status: 409 });
        });

        it('is refused on an address that cannot use passkeys', async () => {
            await expect(
                startPasskeyEnrollment(ctx(), { host: null, sessionId, productName: 'Inflect' }),
            ).rejects.toMatchObject({ status: 400, details: { reason: 'PASSKEYS_NOT_AVAILABLE_HERE' } });
        });
    });

    describe('answering the sign-in with one', () => {
        let device: PasskeyDevice;
        beforeEach(async () => {
            device = new PasskeyDevice();
            await add(device);
            await signIn();
        });

        it('passes this workspace for this sign-in', async () => {
            const options = await ask();
            expect(options).toMatchObject({ rpId: HOST.rpId, userVerification: 'required' });
            expect(options.allowCredentials).toEqual([expect.objectContaining({ id: device.id })]);

            expect(await answer(device.get({ challenge: options.challenge, ...HERE }))).toMatchObject({ success: true });
            expect(await passes()).toEqual([tenantId]);
            expect(await prisma.userPasskey.findFirst({ where: { userId } })).toMatchObject({
                signCount: 1,
                lastUsedAt: expect.any(Date),
            });
        });

        it.each([
            ['a page on another site', { origin: 'https://evil.example' }],
            ['another host’s passkey', { rpId: 'evil.example' }],
            ['a device nobody unlocked', { userVerified: false }],
            ['a challenge the server never gave', { challenge: Buffer.from('made up').toString('base64url') }],
        ])('refuses %s, and records it', async (_name, wrong) => {
            const { challenge } = await ask();
            expect(await answer(device.get({ challenge, ...HERE, ...wrong }))).toMatchObject({ success: false });
            expect(await passes()).toEqual([]);
            expect(await prisma.auditLog.count({ where: { tenantId, action: 'MFA_CHALLENGE_FAILED' } })).toBeGreaterThan(0);
        });

        it('refuses the right id signed by another device', async () => {
            const { challenge } = await ask();
            const forged = { ...new PasskeyDevice().get({ challenge, ...HERE }), id: device.id, rawId: device.id };
            expect(await answer(forged)).toMatchObject({ success: false });
            expect(await passes()).toEqual([]);
        });

        it('spends the challenge: a recorded answer does not work again', async () => {
            const { challenge } = await ask();
            const response = device.get({ challenge, ...HERE });
            expect(await answer(response)).toMatchObject({ success: true });
            await prisma.userSession.update({ where: { sessionId }, data: { mfaPassedTenantIds: [] } });
            expect(await answer(response)).toMatchObject({ success: false });
            expect(await passes()).toEqual([]);
        });

        it('belongs to the sign-in that asked: another session cannot use the answer', async () => {
            const { challenge } = await ask();
            const response = device.get({ challenge, ...HERE });
            const second = await signIn();
            expect(await answer(response, { sessionId: second })).toMatchObject({ success: false });
        });

        it('refuses a sign-in that has been ended', async () => {
            const { challenge } = await ask();
            const response = device.get({ challenge, ...HERE });
            await prisma.userSession.update({ where: { sessionId }, data: { revokedAt: new Date() } });
            expect(await answer(response)).toMatchObject({ success: false });
        });

        it('refuses a challenge that has run out', async () => {
            const { challenge } = await ask();
            await prisma.verificationToken.updateMany({
                where: { identifier: { contains: userId } },
                data: { expires: new Date(Date.now() - 1_000) },
            });
            expect(await answer(device.get({ challenge, ...HERE }))).toMatchObject({ success: false });
        });

        it('is this workspace’s: another one has no passkey to ask for, and takes none', async () => {
            await expect(ask({ tenantId: otherTenantId })).rejects.toMatchObject({
                status: 400,
                details: { reason: 'NO_PASSKEY_ON_THIS_ADDRESS' },
            });
            const { challenge } = await ask();
            const response = device.get({ challenge, ...HERE });
            expect(await answer(response, { tenantId: otherTenantId })).toMatchObject({ success: false });
        });

        it('works on another address of this deployment, from a page there', async () => {
            const { challenge, rpId } = await ask({ host: OTHER_HOST });
            expect(rpId).toBe(HOST.rpId);
            const there = { rpId: HOST.rpId, origin: OTHER_HOST.origins[0] };
            expect(await answer(device.get({ challenge, ...there }), { host: OTHER_HOST })).toMatchObject({ success: true });
            expect(await listPasskeys(ctx(), OTHER_HOST)).toEqual([
                expect.objectContaining({ madeOn: HOST.rpId, usableHere: true }),
            ]);
        });

        it('takes there no answer given on a page of the first address, nor one signed for the wrong host', async () => {
            const first = await ask({ host: OTHER_HOST });
            expect(await answer(device.get({ challenge: first.challenge, ...HERE }), { host: OTHER_HOST })).toMatchObject({ success: false });
            const second = await ask({ host: OTHER_HOST });
            const wrong = { rpId: OTHER_HOST.rpId, origin: OTHER_HOST.origins[0] };
            expect(await answer(device.get({ challenge: second.challenge, ...wrong }), { host: OTHER_HOST })).toMatchObject({ success: false });
        });

        it('asks for the one made on this address first', async () => {
            await prisma.userPasskey.create({
                data: { userId, tenantId, rpId: OTHER_HOST.rpId, credentialId: `${uniq}-there`, publicKey: 'AA', signCount: 0 },
            });
            expect((await ask({ host: OTHER_HOST })).rpId).toBe(OTHER_HOST.rpId);
            expect((await ask()).rpId).toBe(HOST.rpId);
        });

        it('says when the passkey was made on an address that is not ours', async () => {
            await expect(ask({ host: STRANGE_HOST })).rejects.toMatchObject({
                details: { reason: 'NO_PASSKEY_ON_THIS_ADDRESS' },
            });
            expect(await listPasskeys(ctx(), STRANGE_HOST)).toEqual([
                expect.objectContaining({ madeOn: HOST.rpId, usableHere: false }),
            ]);
        });
    });

    describe('removing one', () => {
        it('needs this sign-in’s factor, and takes only one’s own', async () => {
            const { passkeyId } = await add(new PasskeyDevice());
            await signIn();
            await expect(removePasskey(ctx(), passkeyId!)).rejects.toMatchObject({
                status: 403,
                details: { reason: 'MFA_CHALLENGE_REQUIRED' },
            });

            await signIn(strangerId);
            await add(new PasskeyDevice(), strangerId);
            await expect(removePasskey(ctx(strangerId), passkeyId!)).rejects.toMatchObject({ status: 404 });
            expect(await prisma.userPasskey.count({ where: { userId } })).toBe(1);
        });

        it('stops it working', async () => {
            const { passkeyId } = await add(new PasskeyDevice());
            await removePasskey(ctx(), passkeyId!);
            expect(await listPasskeys(ctx(), HOST)).toEqual([]);
            await expect(ask()).rejects.toMatchObject({ details: { reason: 'NO_PASSKEY_ON_THIS_ADDRESS' } });
        });

        it('goes with an admin’s reset, which is for somebody who lost every factor', async () => {
            await add(new PasskeyDevice());
            await signIn(strangerId);
            await add(new PasskeyDevice(), strangerId);
            const admin = makeRequestContext('ADMIN', { userId: strangerId, tenantId, tenantSlug: uniq });
            await expect(removeMfaEnrollment(admin, userId)).resolves.toEqual({ removed: true });
            expect(await prisma.userPasskey.count({ where: { userId } })).toBe(0);
        });
    });
});
