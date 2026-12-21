/**
 * The keyed lookup hash of an outside requester's address (Islestone module
 * A9b). The address itself is stored encrypted
 * (`IntakeRequest.requesterAddress`), so it is matched only by this hash:
 * whether it was confirmed on a form before, and which of its requests one
 * confirmation covers. The purpose is part of what is hashed, so the value
 * matches no other table's hash of the same address.
 *
 * Server-only.
 */
import { hashForLookup } from '@/lib/security/encryption';

export function requesterAddressHash(address: string): string {
    return hashForLookup(`pm-intake:email:${address.trim()}`);
}
