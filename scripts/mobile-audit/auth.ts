/**
 * Sign the audit's browser contexts in, the way the E2E suite does.
 *
 * Tenant pages are captured as the seeded tenant OWNER through
 * `loginAndGetTenant` (`tests/e2e/e2e-utils.ts`) itself. Org pages need the
 * seeded ORG_OWNER, whose sign-in lands outside a tenant, so that helper (which
 * waits for a tenant dashboard) cannot be reused; `signInAnywhere` fills the
 * same `#credentials-form` and waits for the URL to leave `/login`.
 */
import { createHmac } from 'node:crypto';
import type { BrowserContext, Page } from '@playwright/test';
import { DEFAULT_USER, loginAndGetTenant, safeGoto } from '../../tests/e2e/e2e-utils';
import { CLIENT_TENANT_SLUG } from './routes';
import { CLIENT_USER } from './users';

export { CLIENT_USER };

export const TENANT_USER = DEFAULT_USER;
export const ORG_USER = { email: 'ciso@acme.com', password: DEFAULT_USER.password };

export async function signInAnywhere(page: Page, user: { email: string; password: string }): Promise<void> {
    await safeGoto(page, '/login', { timeout: 90_000 });
    const form = page.locator('#credentials-form');
    await form.locator('input[type="email"][name="email"]').waitFor({ state: 'visible', timeout: 30_000 });
    await page.waitForFunction(() => {
        const f = document.querySelector('#credentials-form');
        return !!f && Object.keys(f).some((k) => k.startsWith('__reactEvents') || k.startsWith('__reactFiber'));
    }, undefined, { timeout: 30_000 });
    await form.locator('input[type="email"][name="email"]').fill(user.email);
    await form.locator('input[type="password"]').fill(user.password);
    await form.locator('button[type="submit"]').click();
    await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 60_000 });
}

/** Sign `context` in as the tenant OWNER; returns the tenant slug it landed on. */
export async function signInTenantContext(context: BrowserContext): Promise<string> {
    const page = await context.newPage();
    try {
        return await loginAndGetTenant(page, TENANT_USER);
    } finally {
        await page.close();
    }
}

/** RFC 6238 TOTP (SHA-1, 6 digits, 30 s) for `step`, as an authenticator app computes it. */
export function totpAt(base32Secret: string, step: number): string {
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
    let bits = '';
    for (const ch of base32Secret.replace(/=+$/, '').toUpperCase()) {
        const v = alphabet.indexOf(ch);
        if (v < 0) throw new Error('the secret is not base32');
        bits += v.toString(2).padStart(5, '0');
    }
    const key = Buffer.from((bits.match(/.{8}/g) ?? []).map((b) => parseInt(b, 2)));
    const counter = Buffer.alloc(8);
    counter.writeUInt32BE(Math.floor(step / 0x100000000), 0);
    counter.writeUInt32BE(step % 0x100000000, 4);
    const hmac = createHmac('sha1', key).update(counter).digest();
    const offset = hmac[hmac.length - 1] & 0x0f;
    const code =
        ((hmac[offset] & 0x7f) << 24) | (hmac[offset + 1] << 16) | (hmac[offset + 2] << 8) | hmac[offset + 3];
    return String(code % 1_000_000).padStart(6, '0');
}

/**
 * Sign `context` in as the seed's Client and pass its MFA challenge (a Client
 * always owes a code, 2d), as a person does on a first sign-in: enrol an
 * authenticator, then answer the challenge with the next step's code. The
 * same steps as the nightly scan's `.zap/pass-mfa.mjs`, through the
 * context's own request client, which shares its cookies, so the refreshed
 * session cookie lands in the context. The secret is never printed.
 */
export async function signInClientContext(context: BrowserContext): Promise<void> {
    const page = await context.newPage();
    try {
        await signInAnywhere(page, CLIENT_USER);
    } finally {
        await page.close();
    }
    const api = `/api/t/${CLIENT_TENANT_SLUG}/security/mfa`;
    const headers = { 'Content-Type': 'application/json', 'Sec-Fetch-Site': 'same-origin' };
    const post = async (path: string, data: unknown) => {
        const res = await context.request.post(path, { data, headers });
        if (!res.ok()) throw new Error(`${path} → ${res.status()}`);
        return (await res.json()) as { secret?: unknown; success?: unknown };
    };
    const start = await post(`${api}/enroll/start`, {});
    if (typeof start.secret !== 'string' || !start.secret) throw new Error('MFA enrolment returned no secret');
    const step = Math.floor(Date.now() / 1000 / 30);
    const enrolled = await post(`${api}/enroll/verify`, { code: totpAt(start.secret, step) });
    if (enrolled.success !== true) throw new Error('MFA enrolment refused its code');
    const passed = await post(`${api}/challenge/verify`, { code: totpAt(start.secret, step + 1) });
    if (passed.success !== true) throw new Error('the MFA challenge refused its code');
    const session = await context.request.get('/api/auth/session');
    const body = (await session.json().catch(() => null)) as { user?: { mfaPending?: unknown } } | null;
    if (!session.ok() || body?.user?.mfaPending) throw new Error('the Client session is still held at its MFA challenge');
}

/** Sign `context` in as the org owner. */
export async function signInOrgContext(context: BrowserContext): Promise<void> {
    const page = await context.newPage();
    try {
        await signInAnywhere(page, ORG_USER);
    } finally {
        await page.close();
    }
}
