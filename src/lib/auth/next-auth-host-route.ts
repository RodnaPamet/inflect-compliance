/**
 * NextAuth's App Router handler, with the origin chosen per request
 * (Infleqt Audit 5a; owner decision 2026-12-22: every sign-in method works on
 * `app.inflect.bg` and on `audit.infleqt.io`).
 *
 * WHY NOT `NextAuth(authOptions)`. NextAuth v4 has ONE origin: its
 * `detectOrigin` returns `process.env.NEXTAUTH_URL` whenever that is set, and
 * production sets it. The origin is where NextAuth sends Google and Microsoft
 * back (`<origin>/api/auth/callback/<provider>`) and what its redirect callback
 * compares a `callbackUrl` with, so a Google sign-in started on the audit
 * domain came back to `app.inflect.bg`, where its state and PKCE cookies did
 * not exist, and failed.
 *
 * WHAT THIS DOES. Exactly what v4's `NextAuthRouteHandler` does (read the
 * body, the cookies and the headers, call `AuthHandler`, turn its answer into
 * a `Response`), with one change: `NEXTAUTH_URL` reads as the origin
 * `signInOrigin` chose while `AuthHandler` computes its origin.
 *
 * WHY THAT IS SAFE TO DO WITH A GLOBAL. `AuthHandler` reads the origin in its
 * synchronous prefix: its first statement awaits `toInternalRequest`, an
 * `async` function whose body, for the plain object passed here, contains no
 * `await`, so `detectOrigin` runs inside the call itself. Every await this
 * module needs (the body, `cookies()`, `headers()`) happens BEFORE the
 * variable is set, and the variable is restored as soon as the call returns
 * its promise, so no other request's code can run while it holds the swapped
 * value. `tests/unit/next-auth-host-route.test.ts` runs the real `AuthHandler`
 * for two hosts at once and fails if that ever stops being true, and it pins
 * the next-auth version this reasoning was read off.
 *
 * Nothing else in next-auth reads `NEXTAUTH_URL` during a request but
 * `getToken`'s secure-cookie default, which only asks whether it starts with
 * `https://`; both hosts do.
 */
import type { NextRequest } from 'next/server';
import type { AuthOptions } from 'next-auth';

// next-auth's package map exports neither its core handler nor its Next
// helpers, and `NextAuth(authOptions)` reads the origin after awaits this
// module cannot reach. These are the two files `next-auth/next` itself
// imports, by path; the version they were read at is pinned in package.json
// and asserted by the unit test.
import { AuthHandler } from '../../../node_modules/next-auth/core';
import { getBody, toResponse } from '../../../node_modules/next-auth/next/utils';

import { signInOrigin } from './sign-in-origin';

/**
 * Run `call` with `NEXTAUTH_URL` reading as `origin`, restoring it before
 * returning. `call` must read the variable synchronously; see the module note.
 */
export function withNextAuthOrigin<T>(origin: string | undefined, call: () => T): T {
    const previous = process.env.NEXTAUTH_URL;
    if (origin === undefined || origin === previous) return call();
    process.env.NEXTAUTH_URL = origin;
    try {
        return call();
    } finally {
        if (previous === undefined) delete process.env.NEXTAUTH_URL;
        else process.env.NEXTAUTH_URL = previous;
    }
}

/** NextAuth for one App Router request, on the origin `signInOrigin` chooses. */
export async function handleNextAuthRequest(
    req: NextRequest,
    nextauth: readonly string[] | undefined,
    options: AuthOptions,
): Promise<Response> {
    options.secret ??= process.env.NEXTAUTH_SECRET ?? process.env.AUTH_SECRET;

    const { headers, cookies } = await import('next/headers');
    const query = Object.fromEntries(req.nextUrl.searchParams);
    const body = await getBody(req);
    const cookieJar = Object.fromEntries((await cookies()).getAll().map((c) => [c.name, c.value]));
    const headerMap: Record<string, string> = Object.fromEntries(await headers());

    const origin = signInOrigin(req.headers, process.env.NEXTAUTH_URL);
    const internalResponse = await withNextAuthOrigin(origin, () =>
        AuthHandler({
            req: {
                body,
                query,
                cookies: cookieJar,
                headers: headerMap,
                method: req.method,
                action: nextauth?.[0] as never,
                providerId: nextauth?.[1],
                error: query.error ?? nextauth?.[1],
            },
            options,
        }),
    );

    const response = toResponse(internalResponse);
    const redirect = response.headers.get('Location');
    if (body?.json === 'true' && redirect) {
        response.headers.delete('Location');
        response.headers.set('Content-Type', 'application/json');
        return new Response(JSON.stringify({ url: redirect }), {
            status: internalResponse.status,
            headers: response.headers,
        });
    }
    return response;
}
