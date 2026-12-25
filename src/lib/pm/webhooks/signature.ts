/**
 * How a delivery is signed (Islestone module A37c; Islestone's
 * `src/lib/webhooks/standard-signature.ts`, same licensor; its owner decision
 * 655): Standard Webhooks, the construction `intake/email/svix.ts` verifies an
 * inbound email by. Over `id.timestamp.body`, HMAC-SHA256, base64, one
 * `v1,<value>` a secret: two while a replaced secret still signs. Server-only.
 */
import { randomBytes } from 'node:crypto';

import { svixSignature } from '@/lib/pm/intake/email/svix';

/** The bytes of a new signing secret (Standard Webhooks allows 24 to 64). */
const SIGNING_SECRET_BYTES = 32;

/** A new signing secret: `whsec_` and the base64 of 32 random bytes. */
export function generateSigningSecret(): string {
    return `whsec_${randomBytes(SIGNING_SECRET_BYTES).toString('base64')}`;
}

/** The `webhook-signature` header: `v1,<value>` for each secret, the current one first. */
export function signatureHeader(secrets: readonly string[], id: string, timestamp: string, body: string): string {
    if (secrets.length === 0) throw new Error('signatureHeader: no secret');
    return secrets.map((s) => `v1,${svixSignature(s, id, timestamp, body)}`).join(' ');
}
