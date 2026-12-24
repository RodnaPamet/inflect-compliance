/**
 * WHO A REMEMBERED FACT NAMES (agent memory, Step 6; owner decision D-MEM-8).
 *
 * A fact may name a person only by e-mail address, and is kept only when that
 * address is exactly one ACTIVE member of this workspace: the memory then
 * carries the member's user id as `subjectUserId`, so a data subject's erasure
 * finds it (Step 8). Every other address (somebody outside the workspace, a
 * former member, a typo) drops the fact; the caller decides that.
 *
 * Addresses are matched the way a sign-in or an invitation matches them:
 * lower-cased and trimmed, then by the keyed lookup hash on `User.emailHash`,
 * so no address is compared in plaintext or leaves this function. One query
 * for every address of the pass.
 */
import type { RequestContext } from '../types';
import { runInTenantContext } from '@/lib/db-context';
import { hashForLookup } from '@/lib/security/encryption';

/** The most addresses one pass looks up: one per fact, and one write carries at most 50 (`AGENT_MEMORY_MAX_PER_WRITE`). */
export const MAX_ADDRESSES = 50;

/**
 * The ACTIVE member each address belongs to in this workspace, keyed by the
 * address as given (lower-cased). An address with no ACTIVE member here is
 * absent from the map.
 */
export async function membersByEmail(
    ctx: RequestContext,
    emails: readonly string[],
): Promise<ReadonlyMap<string, string>> {
    const normalised = [...new Set(emails.map((e) => e.toLowerCase().trim()).filter((e) => e.length > 0))];
    if (normalised.length === 0) return new Map();
    // Refused rather than cut: an address left out would read as nobody's here.
    if (normalised.length > MAX_ADDRESSES) throw new Error('membersByEmail: more addresses than one pass carries');
    const hashOf = new Map(normalised.map((e) => [hashForLookup(e), e]));
    const rows = await runInTenantContext(ctx, (db) =>
        db.tenantMembership.findMany({
            where: {
                tenantId: ctx.tenantId,
                status: 'ACTIVE',
                user: { emailHash: { in: [...hashOf.keys()] } },
            },
            select: { userId: true, user: { select: { emailHash: true } } },
            take: MAX_ADDRESSES + 1,
        }),
    );
    const found = new Map<string, string>();
    for (const row of rows) {
        const email = row.user.emailHash ? hashOf.get(row.user.emailHash) : undefined;
        if (email !== undefined) found.set(email, row.userId);
    }
    return found;
}
