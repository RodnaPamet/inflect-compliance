/** What a list and every page of a test count say of it at a glance (Infleqt Audit 7b). */
import type { PrismaTx } from '@/lib/db-context';
import type { CountMoment, SetAsideCode } from '@/lib/audit-inventory/count';
import type { CountMethod } from '@/lib/audit-inventory/draw';
import { AuditInventoryCountRepository, type CountProgress, type StoredCount, type StoredDraw } from '../repositories/AuditInventoryCountRepository';
import { AuditInventoryJudgementRepository } from '../repositories/AuditInventoryJudgementRepository';
import { AuditInventoryReadRepository } from '../repositories/AuditInventoryReadRepository';
import type { RequestContext } from '../types';
import { drawsLike, markOfDraw, peopleNamed, type Person } from './audit-inventory-records';
import { signOffStanding, standingOn } from './audit-inventory-sign-off';

const isoDay = (day: Date) => day.toISOString().slice(0, 10);

/** Amounts are decimal text, days `YYYY-MM-DD`. */
export interface CountSummary {
    id: string;
    number: number;
    label: string;
    method: CountMethod;
    /** The list it was drawn from; null for a count without one. */
    list: null | { datasetId: string; label: string; day: string; currency: string | null; contentHash: string; deleted: boolean; fileKey: string };
    /** The places chosen; empty is all of them. */
    places: string[];
    countedOn: string;
    countMoment: CountMoment;
    progress: CountProgress;
    /** Every draw of this audit from the same rows or the same file of the client, this one included; 0 without a list. */
    drawsFromList: number;
    /** The last conclusion about it. Null: none was given. */
    conclusion: null | {
        at: string;
        by: Person;
        /** Given before the last change. */
        outOfDate: boolean;
        /** By another person. */
        reviewed: null | { at: string; by: Person };
    };
    setAside: null | { at: string; by: Person; code: SetAsideCode; note: string | null };
    drawnAt: string;
    drawnBy: Person;
    version: number;
}

const NONE: CountProgress = { all: 0, toCount: 0, counted: 0, notCounted: 0, withdrawn: 0 };

/** `draws`: every one of the audit. */
export async function toSummaries(db: PrismaTx, ctx: RequestContext, counts: readonly StoredCount[], draws: readonly StoredDraw[]): Promise<CountSummary[]> {
    const progress = await AuditInventoryCountRepository.progressOf(db, ctx, counts.map(({ id }) => id));
    const called = await AuditInventoryReadRepository.namesOf(db, ctx, [...new Set(counts.flatMap(({ datasetId }) => datasetId ?? []))]);
    const standsOn = await standingOn(db, ctx, counts.map(({ id }) => id));
    const signOffs = Map.groupBy(await AuditInventoryJudgementRepository.signOffMarks(db, ctx, counts.map(({ id }) => id)), ({ countId }) => countId!);
    const signed = new Map(counts.map(({ id }) => [id, signOffStanding(signOffs.get(id) ?? [], standsOn.get(id)!)]));
    const people = [...signed.values()].flatMap(({ conclusion, review }) => [conclusion && conclusion.concludedByUserId, review && review.reviewedByUserId]);
    const named = await peopleNamed(db, [...counts.flatMap(({ drawnByUserId, setAsideByUserId }) => [drawnByUserId, setAsideByUserId]), ...people]);
    const conclusionOf = (id: string): CountSummary['conclusion'] => {
        const { conclusion, outOfDate, review } = signed.get(id)!;
        return conclusion && { at: conclusion.signedAt.toISOString(), by: named(conclusion.concludedByUserId), outOfDate, reviewed: review && { at: review.signedAt.toISOString(), by: named(review.reviewedByUserId!) } };
    };
    return counts.map((count) => ({
        id: count.id,
        number: count.number,
        label: count.label,
        method: count.method as CountMethod,
        list: count.datasetId === null ? null : {
            datasetId: count.datasetId,
            label: called.get(count.datasetId)?.label ?? '',
            day: isoDay(count.listDay!),
            currency: count.currency,
            contentHash: count.datasetHash!,
            deleted: called.get(count.datasetId)?.deleted ?? true,
            fileKey: markOfDraw(draws.find(({ id }) => id === count.id)!).fileKey,
        },
        places: count.places,
        countedOn: isoDay(count.countedOn),
        countMoment: count.countMoment as CountMoment,
        progress: progress.get(count.id) ?? NONE,
        drawsFromList: drawsLike(count.id, draws).length,
        conclusion: conclusionOf(count.id),
        setAside: count.setAsideAt && { at: count.setAsideAt.toISOString(), by: named(count.setAsideByUserId!), code: count.setAsideCode as SetAsideCode, note: count.setAsideNote },
        drawnAt: count.createdAt.toISOString(),
        drawnBy: named(count.drawnByUserId),
        version: count.version,
    }));
}
