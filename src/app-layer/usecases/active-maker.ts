/**
 * The question at MAKING something that ends with its maker's membership
 * (`usecases/leaver-access.ts`): are they an active member of this workspace,
 * now, held until this transaction ends?
 *
 * `FOR SHARE` waits for whoever is ending the membership and makes them wait
 * for us. `FOR KEY SHARE` would not do: it conflicts with a delete and not with
 * a change of status, so a deactivation at the same moment would go unseen. So a key made at the same moment as a removal is either seen and
 * stopped by it, or refused here. Take it before the row is written, and
 * before any row a colleague could be holding (an invitation's).
 *
 * It is the MAKER who is asked about, whoever's credential asks: a key acts
 * for the person who made it, so one left behind by somebody who has gone
 * makes nothing new in their name.
 */
import type { PrismaTx } from '@/lib/db-context';
import { forbidden } from '@/lib/errors/types';

/** The refusal's reason. */
export const MAKER_NOT_A_MEMBER = 'MAKER_NOT_A_MEMBER' as const;

export async function lockActiveMaker(db: Pick<PrismaTx, '$queryRawUnsafe'>, maker: { tenantId: string; userId: string }): Promise<void> {
    const rows = await db.$queryRawUnsafe<unknown[]>(
        `SELECT 1 FROM "TenantMembership" WHERE "tenantId" = $1 AND "userId" = $2 AND "status" = 'ACTIVE' FOR SHARE`,
        maker.tenantId,
        maker.userId,
    );
    if (rows.length === 0) {
        throw forbidden('A key, link or invitation is made only for an active member of this workspace. The person this one is for is no longer one.', { reason: MAKER_NOT_A_MEMBER });
    }
}
