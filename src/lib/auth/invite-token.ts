/**
 * The token of an invitation link: `/invite/<token>` for a workspace,
 * `/invite/org/<token>` for an organization.
 *
 * It is a credential, so it exists only in the link. `TenantInvite` and
 * `OrgInvite` hold its SHA-256 and are looked up by it, as
 * `PasswordResetToken` is. 256 random bits need no salt, no key and no slow
 * hash. A stored hash is not a link: presenting it is hashed again and matches
 * no row. The link cannot be shown a second time either; inviting the address
 * again makes a new one.
 */
import { createHash, randomBytes } from 'crypto';

/** What the database holds for an invitation token. */
export function hashInviteToken(token: string): string {
    return createHash('sha256').update(token, 'utf8').digest('hex');
}

/** A new token for the link, and the hash to store. */
export function mintInviteToken(): { token: string; tokenHash: string } {
    const token = randomBytes(32).toString('base64url');
    return { token, tokenHash: hashInviteToken(token) };
}
