/**
 * Whether one of the module's emails to a member may still leave (Islestone module
 * 8.1d). An email is written when something happens and leaves when the outbox comes to
 * it, minutes or, after failures, hours later. Whoever has lost their seat in between can
 * open nothing it speaks of, and it may carry what was written there, so it is asked
 * again as it leaves, by the module's one last word on its emails (`outgoing-email.ts`).
 *
 * Found by the address it is for, which is all an email of any kind has. An address that
 * is no member's is nobody's who needs a seat: an outside requester's, a guest's.
 */
import { buildTenantSystemJobContext } from '@/app-layer/context-system';
import { PmMemberRepository } from '@/app-layer/repositories/pm/PmMemberRepository';
import { isCommerciallyGoverned } from '@/lib/billing/module-plans';
import type { OutgoingModuleEmail } from '@/lib/modules/email-templates';
import { runInPmReadContext } from '@/lib/pm/db-context';
import { hashForLookup } from '@/lib/security/encryption';

/** Why the email does not leave, or null. Nothing is read while Islestone is not sold by the seat. */
export async function whyNotToMember(row: Pick<OutgoingModuleEmail, 'tenantId' | 'toEmail'>): Promise<string | null> {
    if (!isCommerciallyGoverned('PM')) return null;
    const ctx = await buildTenantSystemJobContext({ tenantId: row.tenantId, job: 'pm-email-at-send' });
    return (await runInPmReadContext(ctx, (db) => PmMemberRepository.lacksOnlyASeatAt(db, ctx, hashForLookup(row.toEmail)))) ? 'its reader has no seat in Islestone' : null;
}
