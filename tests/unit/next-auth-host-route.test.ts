/**
 * Infleqt Audit 5a — a sign-in started on a configured audit host comes back
 * to that host (`src/lib/auth/next-auth-host-route.ts`, `sign-in-origin.ts`).
 *
 * These run next-auth's REAL `AuthHandler`: the providers endpoint answers each
 * provider's callback address, which is exactly the origin NextAuth chose for
 * the request. Its choice rests on `AuthHandler` reading `NEXTAUTH_URL` in its
 * synchronous prefix, so the concurrency case interleaves requests for both
 * hosts and fails if any of them sees the other's origin.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import fs from 'node:fs';
import path from 'node:path';

import { NextRequest } from 'next/server';

const current = new AsyncLocalStorage<NextRequest>();

jest.mock('next/headers', () => ({
    headers: async () => current.getStore()!.headers,
    cookies: async () => ({
        getAll: () =>
            (current.getStore()!.headers.get('cookie') ?? '')
                .split(';')
                .map((part) => part.trim())
                .filter(Boolean)
                .map((part) => {
                    const i = part.indexOf('=');
                    return { name: part.slice(0, i), value: decodeURIComponent(part.slice(i + 1)) };
                }),
    }),
}));

import GoogleProvider from 'next-auth/providers/google';
import type { AuthOptions } from 'next-auth';

import { handleNextAuthRequest, withNextAuthOrigin } from '@/lib/auth/next-auth-host-route';
import { signInBaseUrl, signInOrigin } from '@/lib/auth/sign-in-origin';

const APP = 'https://app.inflect.bg';

function options(): AuthOptions {
    return {
        secret: 'test-secret-for-the-origin-check', // pragma: allowlist secret
        session: { strategy: 'jwt' },
        providers: [
            GoogleProvider({ clientId: 'id', clientSecret: 'secret' }), // pragma: allowlist secret
            // An OAuth provider with explicit endpoints, so a sign-in builds
            // its authorization URL without fetching a discovery document.
            {
                id: 'acme',
                name: 'Acme',
                type: 'oauth',
                clientId: 'acme-id',
                clientSecret: 'acme-secret', // pragma: allowlist secret
                authorization: { url: 'https://idp.example.com/authorize', params: { scope: 'openid' } },
                token: 'https://idp.example.com/token',
                userinfo: 'https://idp.example.com/userinfo',
                checks: ['state'],
                profile: (p: { sub: string }) => ({ id: p.sub }),
            },
        ],
    };
}

function providersRequest(hostHeaders: Record<string, string>): NextRequest {
    return new NextRequest('http://app:3000/api/auth/providers', { headers: hostHeaders });
}

async function googleCallbackFor(hostHeaders: Record<string, string>): Promise<string> {
    const req = providersRequest(hostHeaders);
    const res = await current.run(req, () => handleNextAuthRequest(req, ['providers'], options()));
    const body = (await res.json()) as Record<string, { callbackUrl: string }>;
    return body.google.callbackUrl;
}

const savedUrl = process.env.NEXTAUTH_URL;
const savedHosts = process.env.AUDIT_EDITION_HOSTS;
const savedAppHosts = process.env.APP_HOSTS;
beforeEach(() => {
    process.env.NEXTAUTH_URL = APP;
    delete process.env.AUDIT_EDITION_HOSTS;
    delete process.env.APP_HOSTS;
});
afterAll(() => {
    if (savedUrl === undefined) delete process.env.NEXTAUTH_URL;
    else process.env.NEXTAUTH_URL = savedUrl;
    if (savedHosts === undefined) delete process.env.AUDIT_EDITION_HOSTS;
    else process.env.AUDIT_EDITION_HOSTS = savedHosts;
    if (savedAppHosts === undefined) delete process.env.APP_HOSTS;
    else process.env.APP_HOSTS = savedAppHosts;
});

describe('the next-auth this reasoning was read off', () => {
    it('is the pinned 4.24.15, whose AuthHandler reads the origin before its first await', () => {
        // Located by resolution: `next-auth` resolves to the package's own
        // index, beside its package.json (whose subpath the exports map hides).
        const pkgFile = path.join(path.dirname(require.resolve('next-auth')), 'package.json');
        const pkg = JSON.parse(fs.readFileSync(pkgFile, 'utf8')) as { version: string };
        expect(pkg.version).toBe('4.24.15');
        const root = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'package.json'), 'utf8')) as {
            dependencies: Record<string, string>;
        };
        expect(root.dependencies['next-auth']).toBe('4.24.15');
    });
});

describe('NextAuth answers on the host the sign-in started on', () => {
    it('sends Google back to the audit host for a request on it', async () => {
        await expect(googleCallbackFor({ 'x-forwarded-host': 'audit.infleqt.io' })).resolves.toBe(
            'https://audit.infleqt.io/api/auth/callback/google',
        );
        await expect(googleCallbackFor({ host: 'Audit.Infleqt.io:443' })).resolves.toBe(
            'https://audit.infleqt.io/api/auth/callback/google',
        );
    });

    it('answers on both of the product’s own addresses, before and after the switch', async () => {
        for (const configured of ['https://app.inflect.bg', 'https://app.infleqt.io']) {
            process.env.NEXTAUTH_URL = configured;
            for (const host of ['app.inflect.bg', 'app.infleqt.io']) {
                await expect(googleCallbackFor({ 'x-forwarded-host': host })).resolves.toBe(
                    `https://${host}/api/auth/callback/google`,
                );
            }
        }
        process.env.APP_HOSTS = 'old.example.com';
        await expect(googleCallbackFor({ 'x-forwarded-host': 'app.inflect.bg' })).resolves.toBe(
            'https://app.infleqt.io/api/auth/callback/google',
        );
    });

    it('keeps the configured origin for every other host', async () => {
        const others: Record<string, string>[] = [
            { 'x-forwarded-host': 'app.inflect.bg' },
            { host: 'evil.example.com' },
            { 'x-forwarded-host': 'audit.infleqt.io.evil.example.com' },
            { 'x-forwarded-host': 'x.audit.infleqt.io' },
            {},
        ];
        for (const h of others) {
            await expect(googleCallbackFor(h)).resolves.toBe(`${APP}/api/auth/callback/google`);
        }
    });

    it('serves only the hosts the deployment lists', async () => {
        process.env.AUDIT_EDITION_HOSTS = 'audit.staging.example.com';
        await expect(googleCallbackFor({ 'x-forwarded-host': 'audit.infleqt.io' })).resolves.toBe(
            `${APP}/api/auth/callback/google`,
        );
        await expect(googleCallbackFor({ 'x-forwarded-host': 'audit.staging.example.com' })).resolves.toBe(
            'https://audit.staging.example.com/api/auth/callback/google',
        );
    });

    it('gives each of many interleaved requests its own origin, and restores the variable', async () => {
        const hosts = Array.from({ length: 24 }, (_, i) => (i % 2 === 0 ? 'audit.infleqt.io' : 'app.inflect.bg'));
        const answers = await Promise.all(hosts.map((h) => googleCallbackFor({ 'x-forwarded-host': h })));
        answers.forEach((answer, i) => {
            expect(answer).toBe(
                i % 2 === 0
                    ? 'https://audit.infleqt.io/api/auth/callback/google'
                    : `${APP}/api/auth/callback/google`,
            );
        });
        expect(process.env.NEXTAUTH_URL).toBe(APP);
    });
});

describe('a whole OAuth sign-in through the handler', () => {
    /** Run one request through the handler with the given headers. */
    async function send(url: string, init: { method?: string; headers: Record<string, string>; body?: string }) {
        const req = new NextRequest(url, init);
        const nextauth = new URL(url).pathname.replace('/api/auth/', '').split('/');
        return current.run(req, () => handleNextAuthRequest(req, nextauth, options()));
    }

    async function signInFrom(host: string) {
        const csrf = await send('http://app:3000/api/auth/csrf', { headers: { 'x-forwarded-host': host } });
        expect(csrf.status).toBe(200);
        const { csrfToken } = (await csrf.json()) as { csrfToken: string };
        const setCookies = csrf.headers.getSetCookie();
        expect(setCookies.some((c) => c.includes('next-auth.csrf-token'))).toBe(true);
        const cookie = setCookies.map((c) => c.split(';')[0]).join('; ');

        return send('http://app:3000/api/auth/signin/acme', {
            method: 'POST',
            headers: {
                'x-forwarded-host': host,
                cookie,
                'content-type': 'application/x-www-form-urlencoded',
            },
            body: new URLSearchParams({ csrfToken, callbackUrl: `https://${host}/dashboard`, json: 'true' }).toString(),
        });
    }

    it('sends the identity provider back to the audit host, with the state cookie set', async () => {
        const res = await signInFrom('audit.infleqt.io');
        expect(res.status).toBe(200);
        expect(res.headers.get('location')).toBeNull();
        const { url } = (await res.json()) as { url: string };
        const authorize = new URL(url);
        expect(authorize.origin).toBe('https://idp.example.com');
        expect(authorize.searchParams.get('redirect_uri')).toBe('https://audit.infleqt.io/api/auth/callback/acme');
        expect(res.headers.getSetCookie().some((c) => c.includes('next-auth.state'))).toBe(true);
    });

    it('sends it back to the configured origin from any other host', async () => {
        const res = await signInFrom('app.inflect.bg');
        const { url } = (await res.json()) as { url: string };
        expect(new URL(url).searchParams.get('redirect_uri')).toBe(`${APP}/api/auth/callback/acme`);
    });

    it('answers a redirect, not JSON, when the form does not ask for JSON', async () => {
        const csrf = await send('http://app:3000/api/auth/csrf', { headers: { 'x-forwarded-host': 'audit.infleqt.io' } });
        const { csrfToken } = (await csrf.json()) as { csrfToken: string };
        const cookie = csrf.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
        const res = await send('http://app:3000/api/auth/signin/acme', {
            method: 'POST',
            headers: { 'x-forwarded-host': 'audit.infleqt.io', cookie, 'content-type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({ csrfToken }).toString(),
        });
        expect(res.status).toBe(302);
        const location = new URL(res.headers.get('location')!);
        expect(location.searchParams.get('redirect_uri')).toBe('https://audit.infleqt.io/api/auth/callback/acme');
    });
});

describe('withNextAuthOrigin', () => {
    it('restores the variable after the call returns or throws, and leaves it alone with no origin', () => {
        expect(withNextAuthOrigin('https://audit.infleqt.io', () => process.env.NEXTAUTH_URL)).toBe(
            'https://audit.infleqt.io',
        );
        expect(process.env.NEXTAUTH_URL).toBe(APP);
        expect(() =>
            withNextAuthOrigin('https://audit.infleqt.io', () => {
                throw new Error('boom');
            }),
        ).toThrow('boom');
        expect(process.env.NEXTAUTH_URL).toBe(APP);
        expect(withNextAuthOrigin(undefined, () => process.env.NEXTAUTH_URL)).toBe(APP);
    });
});

describe('the SSO round trip runs on the same host', () => {
    const req = (h: Record<string, string>) => new NextRequest('http://app:3000/api/auth/sso/oidc/start', { headers: h });

    it('uses the audit host for a request on it, and the configured origin otherwise', () => {
        expect(signInOrigin(new Headers({ 'x-forwarded-host': 'audit.infleqt.io' }), APP)).toBe(
            'https://audit.infleqt.io',
        );
        expect(signInOrigin(new Headers({ host: 'evil.example.com' }), APP)).toBe(APP);
        expect(signInBaseUrl(req({ 'x-forwarded-host': 'audit.infleqt.io' }))).toBe('https://audit.infleqt.io');
        expect(signInBaseUrl(req({ host: 'evil.example.com' }))).not.toContain('evil');
    });
});
