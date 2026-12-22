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
 * WHAT THIS DOES. It calls next-auth's own public handler, `NextAuth(req, res,
 * options)`, in its Pages Router form (`NextAuthApiHandler`), with a request
 * and response shaped from the App Router request, and turns what it wrote
 * into a `Response`. One change: `NEXTAUTH_URL` reads as the origin
 * `signInOrigin` chose while next-auth computes its origin.
 *
 * WHY THAT IS SAFE TO DO WITH A GLOBAL. `NextAuthApiHandler` calls
 * `AuthHandler` with no `await` before it, and `AuthHandler` reads the origin
 * in its own synchronous prefix: its first statement awaits
 * `toInternalRequest`, an `async` function whose body, for the plain object
 * passed here, contains no `await`, so `detectOrigin` runs inside the call
 * itself. Every await this module needs (the body, `cookies()`, `headers()`)
 * happens BEFORE the variable is set, and the variable is restored as soon as
 * the call returns its promise, so no other request's code can run while it
 * holds the swapped value. `tests/unit/next-auth-host-route.test.ts` runs the
 * real handler for two hosts at once and fails if that ever stops being true,
 * and it pins the next-auth version this reasoning was read off.
 *
 * WHY NOT THE APP ROUTER FORM. `NextAuthRouteHandler` awaits the params, the
 * body, `cookies()` and `headers()` before it calls `AuthHandler`, so another
 * request could run while the variable is swapped. The Pages Router form is
 * the same `AuthHandler` behind the same public export, entered without them.
 *
 * Nothing else in next-auth reads `NEXTAUTH_URL` during a request but
 * `getToken`'s secure-cookie default, which only asks whether it starts with
 * `https://`; both hosts do.
 */
import type { NextRequest } from 'next/server';
import NextAuth, { type AuthOptions } from 'next-auth';

import { env } from '@/env';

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

/** The body the Pages Router hands next-auth: a parsed form or JSON object. */
async function readBody(req: NextRequest): Promise<Record<string, unknown> | undefined> {
    if (req.method !== 'POST' || !req.body) return undefined;
    const contentType = req.headers.get('content-type') ?? '';
    if (contentType.includes('application/json')) return (await req.json()) as Record<string, unknown>;
    if (contentType.includes('application/x-www-form-urlencoded')) {
        return Object.fromEntries(new URLSearchParams(await req.text()));
    }
    return undefined;
}

/**
 * The part of a Pages Router response next-auth writes to: a status, headers
 * (`Set-Cookie` as an array of serialised cookies), and one of a redirect's
 * `end()`, `json()` or `send()`.
 */
class CollectedResponse {
    statusCode = 200;
    private readonly headers = new Map<string, string | string[]>();
    private body: BodyInit | null = null;

    status(code: number): this {
        this.statusCode = code;
        return this;
    }
    getHeader(name: string): string | string[] | undefined {
        return this.headers.get(name.toLowerCase());
    }
    setHeader(name: string, value: string | string[]): this {
        this.headers.set(name.toLowerCase(), value);
        return this;
    }
    end(): void {
        this.body = null;
    }
    json(value: unknown): void {
        this.setHeader('content-type', 'application/json');
        this.body = JSON.stringify(value);
    }
    send(value: unknown): void {
        if (value === undefined || value === null) this.body = null;
        else if (typeof value === 'string') this.body = value;
        else if (this.getHeader('content-type') === 'application/x-www-form-urlencoded') {
            this.body = new URLSearchParams(value as Record<string, string>).toString();
        } else {
            if (this.getHeader('content-type') === undefined) this.setHeader('content-type', 'application/json');
            this.body = JSON.stringify(value);
        }
    }
    toResponse(): Response {
        const headers = new Headers();
        for (const [name, value] of this.headers) {
            for (const v of Array.isArray(value) ? value : [value]) headers.append(name, v);
        }
        return new Response(this.body, { status: this.statusCode, headers });
    }
}

/** NextAuth for one App Router request, on the origin `signInOrigin` chooses. */
export async function handleNextAuthRequest(
    req: NextRequest,
    nextauth: readonly string[] | undefined,
    options: AuthOptions,
): Promise<Response> {
    const { headers, cookies } = await import('next/headers');
    const body = await readBody(req);
    const cookieJar = Object.fromEntries((await cookies()).getAll().map((c) => [c.name, c.value]));
    const headerMap: Record<string, string> = Object.fromEntries(await headers());

    const apiReq = {
        method: req.method,
        query: { ...Object.fromEntries(req.nextUrl.searchParams), nextauth: nextauth ? [...nextauth] : undefined },
        body,
        cookies: cookieJar,
        headers: headerMap,
    };
    const res = new CollectedResponse();

    const origin = signInOrigin(req.headers, env.NEXTAUTH_URL);
    await withNextAuthOrigin(origin, () =>
        // The Pages Router signature: `NextAuth(req, res, options)`. Its types
        // name Next's API request and response, of which next-auth reads only
        // what `apiReq` and `CollectedResponse` carry.
        (NextAuth as unknown as (q: unknown, r: unknown, o: AuthOptions) => Promise<unknown>)(apiReq, res, options),
    );
    return res.toResponse();
}
