/**
 * Whom CRM and ERP give work to where they are bought by the seat (#6939).
 *
 * The module gate refuses somebody without a seat every page and request of the module.
 * The places that choose people asked only for an active membership and a key, so such a
 * person could be made the owner of a deal, the approver of a payment or the one who
 * answers for a filing, and open none of it. Those places ask here as well.
 *
 * What is theirs already stays theirs: a seat can be given back at any time, and nothing
 * here moves work away. A decision they took while they had one stands too.
 *
 * Empty, and read from nothing, while no subscription governs the module or where its
 * seats are not counted (`peopleWithoutSeatInTx`). Islestone asks in its own words
 * (`usecases/pm/person-refusal.ts`).
 */
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { badRequest, type AppError } from '@/lib/errors/types';

import { peopleWithoutSeatInTx } from './module-grants.server';

export type SeatModule = 'CRM' | 'ERP';

/** One sentence a module, so that whoever reads it learns what helps. */
const refusalFor: Readonly<Record<SeatModule, (details: Readonly<Record<string, unknown>>) => AppError>> = {
    CRM: (details) => badRequest('Somebody chosen here has no seat in CRM. Only people with a seat can be chosen.', details),
    ERP: (details) => badRequest('Somebody chosen here has no seat in ERP. Only people with a seat can be chosen.', details),
};

/** Of `userIds`, those with a seat in the module, in the order given. */
export async function seatedOf(db: PrismaTx, tenantId: string, seatModule: SeatModule, userIds: readonly string[]): Promise<string[]> {
    const without = await peopleWithoutSeatInTx(db, tenantId, seatModule, userIds);
    return userIds.filter((id) => !without.has(id));
}

/**
 * Refuse to give work to somebody without a seat. `own` is what the caller says of
 * whoever else it may not choose: a key and an agent hear that instead, because who
 * holds a seat is the workspace's own business.
 */
export async function assertSeatsInTx(
    db: PrismaTx,
    ctx: RequestContext,
    seatModule: SeatModule,
    userIds: readonly string[],
    own: AppError,
): Promise<void> {
    if ((await peopleWithoutSeatInTx(db, ctx.tenantId, seatModule, userIds)).size === 0) return;
    if (ctx.apiKeyId !== undefined || ctx.agentId !== undefined) throw own;
    const field = (own.details as { field?: unknown } | undefined)?.field;
    throw refusalFor[seatModule]({ reason: `${seatModule}_PERSON_WITHOUT_SEAT`, ...(typeof field === 'string' ? { field } : {}) });
}
