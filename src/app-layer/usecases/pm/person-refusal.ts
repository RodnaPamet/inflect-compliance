/**
 * Why somebody may not be chosen, where the reason is a seat (Islestone module
 * 8.1d). Each write that names a person has its own refusal, which says who may be
 * named there. It asks here first: of somebody who only lacks a seat those words
 * would be untrue ("must be an active member"), and nobody would learn what helps.
 *
 * One sentence for all of them, with the caller's own `reason`, so whatever
 * reads the reason goes on as before. `withoutSeat` beside it says the cause. A
 * guest, a key and an agent are told the caller's words: who has a seat is the
 * workspace's own business.
 */
import { PmMemberRepository } from '@/app-layer/repositories/pm/PmMemberRepository';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { AppError, badRequest } from '@/lib/errors/types';

/** Whether this caller may be told that somebody has no seat. */
export const mayKnowOfSeats = (ctx: RequestContext): boolean => !ctx.projectGuest && ctx.apiKeyId === undefined && ctx.agentId === undefined;

/** Refuse, when one of `refused` is an active member who only lacks a seat; else nothing, and the caller refuses in its own words. */
export async function refuseForSeat(db: PrismaTx, ctx: RequestContext, refused: readonly string[], details: Readonly<Record<string, unknown>> = {}): Promise<void> {
    if (!mayKnowOfSeats(ctx)) return;
    if ((await PmMemberRepository.lackOnlyASeat(db, ctx, refused)).size === 0) return;
    throw badRequest('Somebody chosen here has no seat in Islestone. They can be chosen again once they have one.', { ...details, withoutSeat: true });
}

/** Whether a refusal was for want of a seat. */
export const isForSeat = (err: unknown): boolean => err instanceof AppError && (err.details as { withoutSeat?: unknown } | undefined)?.withoutSeat === true;
