/**
 * An email verification link comes back to the host it was opened on.
 *
 * The link names the audit host for somebody who registered there
 * (`email-verification.ts`), and the invitation they are accepting is held in
 * that host's cookies. The redirect used to go to `APP_URL` whatever the
 * request, so they signed in on the other product and lost the invitation.
 */
const mockConsume = jest.fn();
jest.mock('@/lib/auth/email-verification', () => ({
    consumeEmailVerification: (token: string) => mockConsume(token),
}));

import { NextRequest } from 'next/server';

import { GET } from '@/app/api/auth/verify-email/route';

const APP = 'https://app.inflect.bg';
const NAMES = ['APP_URL', 'AUDIT_EDITION_HOSTS'] as const;
const saved = Object.fromEntries(NAMES.map((name) => [name, process.env[name]]));

beforeEach(() => {
    process.env.APP_URL = APP;
    delete process.env.AUDIT_EDITION_HOSTS;
    mockConsume.mockReset().mockResolvedValue({ ok: true });
});
afterAll(() => {
    for (const name of NAMES) {
        if (saved[name] === undefined) delete process.env[name];
        else process.env[name] = saved[name];
    }
});

async function open(host: string, query = '?token=raw'): Promise<string | null> {
    const res = await GET(
        new NextRequest(`http://app:3000/api/auth/verify-email${query}`, { headers: { 'x-forwarded-host': host } }),
    );
    expect(res.status).toBe(302);
    return res.headers.get('location');
}

describe('GET /api/auth/verify-email', () => {
    it('goes back to the audit host, whatever became of the link', async () => {
        expect(await open('audit.infleqt.io')).toBe('https://audit.infleqt.io/login?verifyStatus=verified');
        mockConsume.mockResolvedValue({ ok: false, reason: 'expired' });
        expect(await open('audit.infleqt.io')).toBe('https://audit.infleqt.io/login?verifyStatus=expired');
        expect(await open('audit.infleqt.io', '')).toBe('https://audit.infleqt.io/login?verifyStatus=invalid');
    });

    it('goes to the configured address from any other host', async () => {
        expect(await open('app.inflect.bg')).toBe(`${APP}/login?verifyStatus=verified`);
        expect(await open('evil.example.com')).toBe(`${APP}/login?verifyStatus=verified`);
    });
});
