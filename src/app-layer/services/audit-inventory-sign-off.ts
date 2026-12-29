/** What the conclusions and reviews of test counts say now (Infleqt Audit 7b-2). */
import { createHash } from 'crypto';
import type { PrismaTx } from '@/lib/db-context';
import { AuditInventoryCountRepository } from '../repositories/AuditInventoryCountRepository';
import { AuditInventoryJudgementRepository, type SignOffMark } from '../repositories/AuditInventoryJudgementRepository';
import type { RequestContext } from '../types';

/**
 * What a conclusion about each of these counts would stand on: every line, number,
 * record of a place and decision. Another one as soon as anything is added. The rules
 * they are judged by are no part of it: a new version of those is nothing that somebody
 * recorded, and is said apart (`rulesVersion`). Read before the results it goes with: what is added between
 * the two then refuses a conclusion rather than slipping into it.
 */
export async function standingOn(db: PrismaTx, ctx: Pick<RequestContext, 'tenantId'>, countIds: readonly string[]): Promise<Map<string, string>> {
    const records = await AuditInventoryCountRepository.markOfRecords(db, ctx, countIds);
    const decisions = await AuditInventoryJudgementRepository.markOfDecisions(db, ctx, countIds);
    return new Map(countIds.map((id) => [id, createHash('sha256').update(JSON.stringify([records.get(id) ?? '', decisions.get(id) ?? ''])).digest('hex')]));
}

export interface SignOffStanding<T extends SignOffMark> {
    /** The last one. */
    conclusion: T | null;
    /** Something it stands on was added since. */
    outOfDate: boolean;
    /** Of that conclusion, never of one before it. */
    review: T | null;
}

/** `signOffs`: of one count, the first one first. */
export function signOffStanding<T extends SignOffMark>(signOffs: readonly T[], standsOn: string): SignOffStanding<T> {
    const conclusion = signOffs.findLast(({ step }) => step === 'CONCLUDED') ?? null;
    const review = conclusion && (signOffs.find(({ step, ordinal }) => step === 'REVIEWED' && ordinal > conclusion.ordinal) ?? null);
    return { conclusion, outOfDate: conclusion !== null && conclusion.standsOn !== standsOn, review };
}
