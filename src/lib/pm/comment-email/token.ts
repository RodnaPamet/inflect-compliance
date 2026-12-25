/**
 * A comment address's token (Islestone module A38a; Islestone's
 * `src/lib/comment-email/token.ts`, sub-phase 5.4d, same licensor):
 *
 *   token     = 20 characters of TOKEN_ALPHABET from
 *               HMAC-SHA256(deriveSubkey('islestone-comment-address-v1'), <address row id>)
 *   tokenHash = SHA-256(token), hex: the only form the database holds
 *
 * Derived, not stored, so a later email to the same member about the same item
 * carries the same address while its row lives, and neither the database nor a
 * backup holds an address that works. A row purged takes its token with it: the
 * next email makes a new row, so a new token. The purpose string is a one-way
 * literal: changing it retires every address in every email already sent.
 * `deriveSubkey` reads `DERIVED_SUBKEY_KEY`, which a master-key rotation keeps.
 * Server-only.
 */
import { createHash, createHmac, randomBytes } from 'node:crypto';

import { COMMENT_TOKEN_LENGTH, TOKEN_ALPHABET } from '@/lib/pm/intake/email/address';
import { deriveSubkey } from '@/lib/security/encryption';

const PURPOSE = 'islestone-comment-address-v1';

/** A new address row's id: 128 random bits. */
export function mintCommentAddressId(): string {
    return randomBytes(16).toString('base64url');
}

/** The address's token, from its row's id: 256 bits read base 31, a bias below 2^-150. */
export function commentTokenFor(addressId: string): string {
    let n = BigInt(`0x${createHmac('sha256', deriveSubkey(PURPOSE)).update(addressId).digest('hex')}`);
    const base = BigInt(TOKEN_ALPHABET.length);
    let out = '';
    for (let i = 0; i < COMMENT_TOKEN_LENGTH; i++) {
        out += TOKEN_ALPHABET[Number(n % base)];
        n /= base;
    }
    return out;
}

/** The form the database keeps and the webhook looks up. */
export function commentTokenHash(token: string): string {
    return createHash('sha256').update(token).digest('hex');
}
