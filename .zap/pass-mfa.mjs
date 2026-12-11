#!/usr/bin/env node
/**
 * Pass the MFA challenge for a freshly signed-in scan user, through the app's
 * own API, and print the refreshed session token (Infleqt Audit 2H, #6235).
 *
 * A Client always owes an MFA code (2d), so the nightly scan's Client session
 * is held at its workspace's challenge until it passes one. Without this the
 * Client's scan would cover nothing but the MFA pages. The seed gives the
 * Client no authenticator, so this does what a person does on first sign-in:
 *
 *   1. POST …/security/mfa/enroll/start   → a fresh TOTP secret
 *   2. POST …/security/mfa/enroll/verify  → a code for the current step
 *   3. POST …/security/mfa/challenge/verify → a code for the NEXT step (a
 *      code is accepted once, for a later step than the last accepted one)
 *   4. GET  /api/auth/session              → the jwt callback reads the pass
 *      recorded on this session's row and re-issues the cookie without it
 *
 * Usage: node .zap/pass-mfa.mjs <baseUrl> <tenantSlug> <sessionToken>
 * Prints the new session token on stdout and nothing else; fails loudly.
 * The secret is never printed.
 */
import { createHmac } from 'node:crypto';

const [baseUrl, slug, token] = process.argv.slice(2);
if (!baseUrl || !slug || !token) {
    console.error('usage: pass-mfa.mjs <baseUrl> <tenantSlug> <sessionToken>');
    process.exit(2);
}
const COOKIE = 'next-auth.session-token';

/** RFC 6238 TOTP (SHA-1, 6 digits, 30 s) for `step`, as an authenticator app computes it. */
function totpAt(base32Secret, step) {
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
    let bits = '';
    for (const c of base32Secret.replace(/=+$/, '').toUpperCase()) {
        const v = alphabet.indexOf(c);
        if (v < 0) throw new Error('the secret is not base32');
        bits += v.toString(2).padStart(5, '0');
    }
    const key = Buffer.from((bits.match(/.{8}/g) ?? []).map((b) => parseInt(b, 2)));
    const counter = Buffer.alloc(8);
    counter.writeUInt32BE(Math.floor(step / 0x100000000), 0);
    counter.writeUInt32BE(step % 0x100000000, 4);
    const hmac = createHmac('sha1', key).update(counter).digest();
    const offset = hmac[hmac.length - 1] & 0x0f;
    const code = ((hmac[offset] & 0x7f) << 24) | (hmac[offset + 1] << 16) | (hmac[offset + 2] << 8) | hmac[offset + 3];
    return String(code % 1_000_000).padStart(6, '0');
}

async function call(method, path, body) {
    const res = await fetch(`${baseUrl}${path}`, {
        method,
        redirect: 'manual',
        headers: {
            Cookie: `${COOKIE}=${token}`,
            'Sec-Fetch-Site': 'same-origin',
            ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
    });
    return res;
}

async function json(method, path, body, label) {
    const res = await call(method, path, body);
    const text = await res.text();
    let parsed;
    try {
        parsed = JSON.parse(text);
    } catch {
        throw new Error(`${label}: HTTP ${res.status}, not JSON`);
    }
    if (!res.ok) throw new Error(`${label}: HTTP ${res.status} ${parsed.error ?? ''}`.trim());
    return parsed;
}

const api = `/api/t/${encodeURIComponent(slug)}/security/mfa`;
const start = await json('POST', `${api}/enroll/start`, undefined, 'enrolment start');
if (typeof start.secret !== 'string' || !start.secret) throw new Error('enrolment start: no secret returned');
const step = Math.floor(Date.now() / 1000 / 30);

const enrolled = await json('POST', `${api}/enroll/verify`, { code: totpAt(start.secret, step) }, 'enrolment verify');
if (enrolled.success !== true) throw new Error('enrolment verify: the code was refused');

const passed = await json('POST', `${api}/challenge/verify`, { code: totpAt(start.secret, step + 1) }, 'challenge');
if (passed.success !== true) throw new Error('challenge: the code was refused');

const session = await call('GET', '/api/auth/session');
if (!session.ok) throw new Error(`session refresh: HTTP ${session.status}`);
const cookies = typeof session.headers.getSetCookie === 'function' ? session.headers.getSetCookie() : [];
const fresh = cookies
    .map((c) => c.split(';')[0])
    .find((c) => c.startsWith(`${COOKIE}=`));
const body = await session.json();
if (!fresh) throw new Error('session refresh: no new session cookie was issued');
if (body?.user?.mfaPending) throw new Error('session refresh: the session is still pending its challenge');
process.stdout.write(fresh.slice(COOKIE.length + 1));
