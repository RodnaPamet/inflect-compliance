/* eslint-disable @typescript-eslint/no-explicit-any -- a Prisma double and
 * NextAuth callback call shapes. */
/**
 * The real `signIn` callback links an OAuth sign-in to an existing account,
 * and redeems invites by address, only when the provider vouches for the
 * email (src/lib/auth/oauth-email-trust.ts).
 *
 *   - Microsoft without `xms_edov`: an existing account with that email is
 *     not linked (the person is told to sign in the way they did before), and
 *     no pending invite is redeemed by address.
 *   - Microsoft with `xms_edov`, or Google with `email_verified`: the link is
 *     made, and the account is claimed if its email was never verified.
 */
const existing = { id: 'existing-user', email: 'owner@example.com', emailVerified: null };

jest.mock('@/lib/prisma', () => {
    const prisma: any = {
        user: {
            findUnique: jest.fn(async () => existing),
            create: jest.fn(async () => ({ id: 'created-user' })),
        },
        account: {
            findUnique: jest.fn(async () => null),
            create: jest.fn(async () => ({})),
        },
        $transaction: jest.fn(async (fn: any) => fn(prisma)),
    };
    return { __esModule: true, default: prisma, prisma };
});
jest.mock('@/lib/auth/oauth-email-trust', () => ({
    ...jest.requireActual('@/lib/auth/oauth-email-trust'),
    claimAccountForVerifiedEmail: jest.fn(async () => ({ kind: 'stamped' })),
}));
jest.mock('@/app-layer/usecases/tenant-invites', () => ({
    redeemInvite: jest.fn(async () => undefined),
    redeemPendingInvitesByEmail: jest.fn(async () => undefined),
}));
jest.mock('@/lib/auth/sso-enforcement', () => ({
    ...jest.requireActual('@/lib/auth/sso-enforcement'),
    workspaceRequiringSso: jest.fn(async () => null),
}));
const mockCookies: Record<string, string> = {};
jest.mock('next/headers', () => ({
    cookies: async () => ({
        get: (name: string) => (mockCookies[name] ? { value: mockCookies[name] } : undefined),
        getAll: () => [],
    }),
    headers: async () => new Headers(),
}));

import { authOptions } from '@/auth';
import prisma from '@/lib/prisma';
import { claimAccountForVerifiedEmail } from '@/lib/auth/oauth-email-trust';
import { redeemInvite, redeemPendingInvitesByEmail } from '@/app-layer/usecases/tenant-invites';
import { edgeLogger } from '@/lib/observability/edge-logger';
import { hashEmailForLog } from '@/lib/auth/security-events';

const signIn = authOptions.callbacks!.signIn! as any;
const p = prisma as any;

function oauth(provider: string, profile: Record<string, unknown>, userId = 'new-oauth-user') {
    return signIn({
        user: { id: userId, email: 'owner@example.com' },
        account: { provider, type: 'oauth', providerAccountId: `${provider}-sub-1` },
        profile: { email: 'owner@example.com', ...profile },
    });
}

beforeEach(() => jest.clearAllMocks());

describe('linking an OAuth sign-in to an existing account', () => {
    it('refuses a Microsoft sign-in whose email the directory did not verify', async () => {
        await expect(oauth('microsoft-entra-id', {})).resolves.toBe('/login?error=OAuthAccountNotLinked');
        expect(p.account.create).not.toHaveBeenCalled();
        expect(claimAccountForVerifiedEmail).not.toHaveBeenCalled();
        expect(redeemPendingInvitesByEmail).not.toHaveBeenCalled();
    });

    it('links a Microsoft sign-in that carries xms_edov, claiming the account first', async () => {
        await expect(oauth('microsoft-entra-id', { xms_edov: true })).resolves.toBe(true);
        expect(claimAccountForVerifiedEmail).toHaveBeenCalledWith(
            expect.objectContaining({
                userId: 'existing-user',
                keep: { provider: 'microsoft-entra-id', providerAccountId: 'microsoft-entra-id-sub-1' },
            }),
        );
        expect(p.account.create).toHaveBeenCalledWith(
            expect.objectContaining({ data: expect.objectContaining({ userId: 'existing-user' }) }),
        );
        const claimOrder = (claimAccountForVerifiedEmail as jest.Mock).mock.invocationCallOrder[0];
        const linkOrder = p.account.create.mock.invocationCallOrder[0];
        expect(claimOrder).toBeLessThan(linkOrder);
    });

    it('links a Google sign-in whose email Google verified', async () => {
        await expect(oauth('google', { email_verified: true })).resolves.toBe(true);
        expect(p.account.create).toHaveBeenCalled();
        expect(redeemPendingInvitesByEmail).toHaveBeenCalled();
    });

    it('refuses a Google sign-in that does not say the email is verified', async () => {
        await expect(oauth('google', {})).resolves.toBe('/login?error=OAuthAccountNotLinked');
        expect(p.account.create).not.toHaveBeenCalled();
    });
});

describe('a new person, whose `user.id` is the provider’s subject', () => {
    beforeEach(() => p.user.findUnique.mockResolvedValueOnce(null));

    it('a new Microsoft user without xms_edov redeems nothing by address', async () => {
        await expect(oauth('microsoft-entra-id', {})).resolves.toBe(true);
        expect(redeemPendingInvitesByEmail).not.toHaveBeenCalled();
    });

    it('a new Microsoft user with xms_edov redeems by address', async () => {
        await expect(oauth('microsoft-entra-id', { xms_edov: true })).resolves.toBe(true);
        expect(redeemPendingInvitesByEmail).toHaveBeenCalledWith({
            userId: 'created-user',
            userEmail: 'owner@example.com',
        });
    });

    it('stores the link by column, whatever else the token answer carries', async () => {
        await signIn({
            user: { id: 'sub-1', email: 'owner@example.com', name: 'Ana', image: null },
            account: { provider: 'microsoft-entra-id', type: 'oauth', providerAccountId: 'sub-1', ext_expires_in: 3600 },
            profile: { email: 'owner@example.com' },
        });
        const { data } = p.account.create.mock.calls[0][0];
        expect(data).toMatchObject({ userId: 'created-user', providerAccountId: 'sub-1' });
        expect(data).not.toHaveProperty('ext_expires_in');
    });

    it('is told the sign-in failed, with no database text, when the account cannot be created', async () => {
        const error = jest.spyOn(edgeLogger, 'error').mockImplementation(() => undefined);
        try {
            p.user.create.mockRejectedValueOnce(new Error('Unique constraint failed'));
            await expect(oauth('google', { email_verified: true })).resolves.toBe('/login?error=OAuthCreateAccount');
            expect(redeemPendingInvitesByEmail).not.toHaveBeenCalled();
        } finally {
            error.mockRestore();
        }
    });

    it('creates nobody when the provider account already opens a user', async () => {
        p.account.findUnique.mockResolvedValueOnce({ userId: 'existing-user' });
        await expect(oauth('google', { email_verified: true }, 'existing-user')).resolves.toBe(true);
        expect(p.user.create).not.toHaveBeenCalled();
        expect(redeemPendingInvitesByEmail).toHaveBeenCalledWith(expect.objectContaining({ userId: 'existing-user' }));
    });
});

describe('a returning sign-in', () => {
    it('claims the account when the provider vouches for its email', async () => {
        await expect(oauth('google', { email_verified: true }, 'existing-user')).resolves.toBe(true);
        expect(p.account.create).not.toHaveBeenCalled();
        expect(claimAccountForVerifiedEmail).toHaveBeenCalledWith(
            expect.objectContaining({ userId: 'existing-user', keep: { provider: 'google', providerAccountId: 'google-sub-1' } }),
        );
    });

    // A claim withdraws the record of what was joined until then, so what this
    // sign-in accepts has to come after it.
    it('claims the account before it redeems the invitation it came with', async () => {
        mockCookies.inflect_invite_token = 'tok';
        try {
            await expect(oauth('google', { email_verified: true }, 'existing-user')).resolves.toBe(true);
        } finally {
            delete mockCookies.inflect_invite_token;
        }
        expect(redeemInvite).toHaveBeenCalledWith(expect.objectContaining({ token: 'tok', userId: 'existing-user' }));
        expect((claimAccountForVerifiedEmail as jest.Mock).mock.invocationCallOrder[0]).toBeLessThan(
            (redeemInvite as jest.Mock).mock.invocationCallOrder[0],
        );
    });

    it('claims nothing when the provider does not vouch', async () => {
        await expect(oauth('microsoft-entra-id', {}, 'existing-user')).resolves.toBe(true);
        expect(claimAccountForVerifiedEmail).not.toHaveBeenCalled();
    });
});

describe('an address other than the one the provider reported', () => {
    // A provider account stays linked to a user whose stored address is not
    // the one it reports. NextAuth then hands `signIn` the stored user, and the
    // provider has said nothing about that user's address.
    const linkedTo = (reported: Record<string, unknown>, provider: string) =>
        signIn({
            user: { id: 'existing-user', email: 'owner@example.com' },
            account: { provider, type: 'oauth', providerAccountId: `${provider}-sub-1` },
            profile: reported,
        });

    it.each([
        ['google', { email: 'other@example.net', email_verified: true }],
        ['microsoft-entra-id', { email: 'other@example.net', xms_edov: true }],
        ['google', { email_verified: true }],
        // `xms_edov` is about the `email` claim, not the sign-in name.
        ['microsoft-entra-id', { preferred_username: 'owner@example.com', xms_edov: true }],
    ])('claims nothing and redeems nothing by address (%s, %j)', async (provider, reported) => {
        await expect(linkedTo(reported, provider)).resolves.toBe(true);
        expect(claimAccountForVerifiedEmail).not.toHaveBeenCalled();
        expect(redeemPendingInvitesByEmail).not.toHaveBeenCalled();
    });

    it('reads the same address in another case as the same address', async () => {
        await expect(linkedTo({ email: ' Owner@Example.com', email_verified: true }, 'google')).resolves.toBe(true);
        expect(claimAccountForVerifiedEmail).toHaveBeenCalled();
        expect(redeemPendingInvitesByEmail).toHaveBeenCalled();
    });
});

describe('a provider that reports email_verified=false (#5306)', () => {
    it('is refused, and the log line carries the hashed identifier, never the address', async () => {
        const warn = jest.spyOn(edgeLogger, 'warn').mockImplementation(() => undefined);
        try {
            await expect(oauth('google', { email_verified: false })).resolves.toBe(false);
            const call = warn.mock.calls.find(([msg]) => String(msg).includes('email_verified=false'));
            expect(call).toBeDefined();
            const fields = call![1] as Record<string, unknown>;
            expect(JSON.stringify(fields)).not.toContain('owner@example.com');
            expect(fields.identifierHash).toBe(hashEmailForLog('owner@example.com'));
        } finally {
            warn.mockRestore();
        }
    });
});
