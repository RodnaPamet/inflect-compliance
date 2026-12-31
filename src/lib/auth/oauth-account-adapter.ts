/**
 * The NextAuth adapter with one rule added: an OAuth sign-in is about the
 * identity the provider returned, never about who was already signed in to
 * this browser.
 *
 * NextAuth v4 offers "link another account while signed in". Its callback
 * handler decodes whatever session cookie arrives with the callback, asks the
 * adapter for that user, and attaches a provider account it has not seen
 * before to them. Inflect has no such feature, and the handler only decodes
 * the cookie: it does not ask whether the session was revoked, is still owed a
 * second factor, or is scoped to one workspace by single sign-on
 * (`sso-session.ts`). So a sign-in here never reads the earlier session.
 *
 *   - `getUser` answers nobody. Under the JWT strategy the callback handler is
 *     its only caller, and it calls it for that one purpose. The provider
 *     account then opens its own linked user.
 *   - `linkAccount` accepts only the user this adapter created for the same
 *     sign-in. Linking to an account that already existed is decided in the
 *     `signIn` callback, on an email the provider vouches for
 *     (`oauth-email-trust.ts`), and that code writes the row itself. It also
 *     creates a new person's user and link, before it redeems an invitation, so
 *     `createUser` here is reached only by a sign-in that reported no email.
 *
 * A "connect another sign-in method" feature needs its own route, with a fresh
 * proof of the account it adds to. It must not come back through here.
 */
import type { Adapter, AdapterAccount, AdapterUser } from 'next-auth/adapters';

export class ProviderLinkNotDecidedError extends Error {
    constructor() {
        super('A provider account links only to the user this sign-in created');
        this.name = 'ProviderLinkNotDecidedError';
    }
}

export function withSignInLinkRule(adapter: Adapter): Adapter {
    const { createUser, linkAccount } = adapter;
    if (!createUser || !linkAccount) {
        throw new Error('The sign-in adapter needs createUser and linkAccount');
    }
    // The handler creates the user and links the account one after the other in
    // one request, so an id leaves the set as soon as it is used.
    const createdHere = new Set<string>();

    return {
        ...adapter,
        getUser: async () => null,
        async createUser(data: Omit<AdapterUser, 'id'>) {
            const user = await createUser(data);
            createdHere.add(user.id);
            return user;
        },
        async linkAccount(account: AdapterAccount) {
            if (!createdHere.delete(account.userId)) throw new ProviderLinkNotDecidedError();
            return linkAccount(account);
        },
    };
}
