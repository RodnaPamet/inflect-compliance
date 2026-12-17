/**
 * RFC 6238 TOTP, as an authenticator app computes it, for the browser
 * journeys that must pass an MFA challenge (a Client always owes a code,
 * Infleqt Audit 2d). Shared by the E2E suite and the mobile audit
 * (`scripts/mobile-audit/auth.ts`).
 */
import { createHmac } from 'node:crypto';

/** The 6-digit code (SHA-1, 30 s steps) for `step`. */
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
