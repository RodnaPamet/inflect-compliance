/**
 * `/.well-known/webauthn`: the browser reads it from the host a passkey was
 * made on, to learn which other pages may ask for it.
 */
import { NextRequest } from 'next/server';

import { GET } from '@/app/.well-known/webauthn/route';
import { isPublicPath } from '@/lib/auth/guard';

const NAMES = ['NEXTAUTH_URL', 'AUTH_URL', 'APP_URL', 'APP_HOSTS', 'AUDIT_EDITION_HOSTS'] as const;
const before = NAMES.map((name) => [name, process.env[name]] as const);
beforeEach(() => {
    for (const name of NAMES) process.env[name] = '';
});
afterAll(() => {
    for (const [name, value] of before) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
    }
});

const ask = (host: string) => GET(new NextRequest('http://app:3000/.well-known/webauthn', { headers: { 'x-forwarded-host': host } }));

it('lists every address of this deployment, the same on each and whatever host is named', async () => {
    process.env.APP_URL = 'https://app.infleqt.io';
    for (const host of ['app.inflect.bg', 'app.infleqt.io', 'audit.infleqt.io', 'evil.example']) {
        const res = ask(host);
        expect(res.status).toBe(200);
        expect(res.headers.get('content-type')).toContain('application/json');
        expect(((await res.json()) as { origins: string[] }).origins.sort()).toEqual([
            'https://app.inflect.bg',
            'https://app.infleqt.io',
            'https://audit.infleqt.io',
        ]);
    }
});

it('is open without a sign-in, and nothing beside it is', () => {
    expect(isPublicPath('/.well-known/webauthn')).toBe(true);
    expect(isPublicPath('/.well-known/webauthn/more')).toBe(false);
});
