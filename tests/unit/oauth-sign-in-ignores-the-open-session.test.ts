/* eslint-disable @typescript-eslint/no-explicit-any -- a Prisma double and
 * NextAuth's untyped callback handler. */
/**
 * An OAuth sign-in is about the identity the provider returned, not about who
 * was already signed in to the browser (src/lib/auth/oauth-account-adapter.ts).
 *
 * This runs NextAuth's own callback handler over the application's real
 * `authOptions.adapter`, with Prisma doubled in memory and a real session
 * cookie for another person in the browser:
 *
 *   - a provider account nobody has used opens a user of its own;
 *   - a provider account that belongs to somebody opens that person's account;
 *   - neither adds a sign-in method to the person who was signed in.
 */
type User = { id: string; email: string; name: string | null };
type AccountRow = { userId: string; provider: string; providerAccountId: string };
const db = { users: [] as User[], accounts: [] as AccountRow[] };

jest.mock('@/lib/prisma', () => {
    const prisma: any = {
        user: {
            findUnique: jest.fn(async ({ where }: any) =>
                db.users.find((u) => (where.id ? u.id === where.id : u.email === where.email)) ?? null),
            create: jest.fn(async ({ data }: any) => {
                const user = { ...data, id: `user-${db.users.length + 1}` };
                db.users.push(user);
                return user;
            }),
        },
        account: {
            findUnique: jest.fn(async ({ where: { provider_providerAccountId: key } }: any) => {
                const row = db.accounts.find(
                    (a) => a.provider === key.provider && a.providerAccountId === key.providerAccountId,
                );
                return row ? { ...row, user: db.users.find((u) => u.id === row.userId) } : null;
            }),
            create: jest.fn(async ({ data }: any) => {
                db.accounts.push(data);
                return data;
            }),
        },
    };
    return { __esModule: true, default: prisma, prisma };
});

import { decode, encode } from 'next-auth/jwt';
import { authOptions } from '@/auth';

const callbackHandler = jest.requireActual<any>('../../node_modules/next-auth/core/lib/callback-handler.js').default;
const SECRET = 'a-test-secret-that-is-long-enough-000'; // pragma: allowlist secret -- test fixture
const signedIn: User = { id: 'user-1', email: 'first@example.com', name: 'First' };

async function oauthCallback(sub: string, email: string) {
    const sessionToken = await encode({
        secret: SECRET,
        token: { sub: signedIn.id, email: signedIn.email, userSessionId: 'session-1' } as any,
    });
    return callbackHandler({
        sessionToken,
        profile: { id: sub, email, name: 'Second', image: null },
        account: { provider: 'google', type: 'oauth', providerAccountId: sub },
        options: {
            adapter: authOptions.adapter,
            jwt: { encode, decode, secret: SECRET, maxAge: 3600 },
            session: { strategy: 'jwt', maxAge: 3600, generateSessionToken: () => 'unused' },
            events: {},
            provider: { id: 'google', type: 'oauth' },
        },
    });
}

const methodsOf = (userId: string) => db.accounts.filter((a) => a.userId === userId).map((a) => a.providerAccountId);

beforeEach(() => {
    db.users = [signedIn];
    db.accounts = [{ userId: signedIn.id, provider: 'google', providerAccountId: 'sub-first' }];
});

describe('an OAuth sign-in in a browser where somebody is signed in', () => {
    it('opens a user of its own for a provider account nobody has used', async () => {
        const { user } = await oauthCallback('sub-second', 'second@example.net');
        expect(user.id).not.toBe(signedIn.id);
        expect(user.email).toBe('second@example.net');
        expect(methodsOf(user.id)).toEqual(['sub-second']);
        expect(methodsOf(signedIn.id)).toEqual(['sub-first']);
    });

    it('opens the account the provider account belongs to', async () => {
        db.users.push({ id: 'user-2', email: 'second@example.net', name: 'Second' });
        db.accounts.push({ userId: 'user-2', provider: 'google', providerAccountId: 'sub-second' });
        const { user } = await oauthCallback('sub-second', 'second@example.net');
        expect(user.id).toBe('user-2');
        expect(methodsOf(signedIn.id)).toEqual(['sub-first']);
    });

    it('opens the same account again for its own provider account', async () => {
        const { user } = await oauthCallback('sub-first', signedIn.email);
        expect(user.id).toBe(signedIn.id);
        expect(db.users).toHaveLength(1);
    });
});

describe('the adapter', () => {
    it('refuses to link a provider account to a user it did not create in this sign-in', async () => {
        await expect(
            authOptions.adapter!.linkAccount!({
                userId: signedIn.id, type: 'oauth', provider: 'google', providerAccountId: 'sub-second',
            }),
        ).rejects.toThrow('links only to the user this sign-in created');
        expect(methodsOf(signedIn.id)).toEqual(['sub-first']);
    });

    it('spends the creation: a second link to the same new user is refused too', async () => {
        const { user } = await oauthCallback('sub-second', 'second@example.net');
        await expect(
            authOptions.adapter!.linkAccount!({
                userId: user.id, type: 'oauth', provider: 'google', providerAccountId: 'sub-third',
            }),
        ).rejects.toThrow('links only to the user this sign-in created');
        expect(methodsOf(user.id)).toEqual(['sub-second']);
    });
});
