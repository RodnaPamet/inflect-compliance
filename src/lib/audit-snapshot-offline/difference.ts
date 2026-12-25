/**
 * THE DIFFERENCE BETWEEN A BOOK AND AN INDEPENDENT COUNT, on FICTIONAL data
 * only (reasoning roadmap F3.2). Not a feature and not advice: see
 * `validate.ts`, whose guard covers this file too.
 *
 * For each sampled line it says how many units the book has over the count
 * (below zero: the count found more), and what that is worth, in two parts that
 * are never added up silently:
 *
 *   - the QUANTITY part: the units that differ, at the book's own unit cost;
 *   - the PRICING part: what the book's line value holds over its own units
 *     times cost, which no count can explain.
 *
 * Whole units and cents, as `bigint`: no figure is ever a float. A line nobody
 * counted is UNKNOWN: it has no difference, it is never zero, and it keeps the
 * totals from being read as the whole sample's. Every line carries the revision
 * of the snapshot, of the count and of each document it rests on, so a later
 * revision of any of them is a different answer and not a silent change of this
 * one. Nothing here decides, records or proposes anything: what a difference
 * means is the engagement reviewer's to say.
 */
import type { OfflineEvidence, ValidatedSnapshot } from './validate';
import { wholeNumber } from './validate';

/** One line the auditor chose, with their own count of it. */
export interface OfflineSampleLine {
    lineId: string;
    /** Null while nobody has counted it. `units` is whole and written in digits. */
    count: { units: string; revision: number } | null;
    /** The documents it rests on. */
    evidenceIds: readonly string[];
}

export interface OfflineSample {
    /** The revision of the reviewer's own working paper. */
    reviewerRevision: number;
    lines: readonly OfflineSampleLine[];
}

interface LineBasis {
    lineId: string;
    itemCode: string;
    bookUnits: bigint;
    bookValueCents: bigint;
    snapshotRevision: number;
    reviewerRevision: number;
    evidence: readonly { id: string; revision: number }[];
}

export type OfflineLineDifference = LineBasis &
    (
        | { status: 'UNKNOWN' }
        | {
              status: 'COUNTED';
              countRevision: number;
              countedUnits: bigint;
              /** Book units less counted units. */
              quantityDifference: bigint;
              /** Those units at the book's unit cost. */
              quantityValueCents: bigint;
              /** The book's line value less its own units times cost. */
              pricingValueCents: bigint;
          }
    );

/** Why a sample cannot be compared with the snapshot. */
export type OfflineSampleRefusal = {
    code: 'SAMPLE_EMPTY' | 'LINE_NOT_IN_SNAPSHOT' | 'LINE_SAMPLED_TWICE' | 'COUNT_UNREADABLE' | 'EVIDENCE_NOT_IN_SET';
    subject: string;
};

export type OfflineComparison =
    | { ok: false; refusals: OfflineSampleRefusal[] }
    | {
          ok: true;
          lines: OfflineLineDifference[];
          /** Lines nobody counted. While there is one, the totals are of the counted lines only. */
          unknown: number;
          /** Null while nothing was counted: no figure, never a zero. */
          totals: { quantityValueCents: bigint; pricingValueCents: bigint } | null;
      };

const ZERO = BigInt(0);

/** The count as whole units; null when nobody counted, undefined when it cannot be read. */
function countOf({ count }: OfflineSampleLine): { units: bigint; revision: number } | null | undefined {
    if (count === null) return null;
    const units = wholeNumber(count.units);
    return units === null || units < ZERO ? undefined : { units, revision: count.revision };
}

/** Compare every sampled line of a validated snapshot with its count. */
export function compareOfflineCounts(snapshot: ValidatedSnapshot, sample: OfflineSample): OfflineComparison {
    const refusals: OfflineSampleRefusal[] = [];
    if (sample.lines.length === 0) refusals.push({ code: 'SAMPLE_EMPTY', subject: snapshot.snapshotId });
    const seen = new Set<string>();
    const lines: OfflineLineDifference[] = [];
    for (const sampled of sample.lines) {
        const { lineId } = sampled;
        const book = snapshot.lines.get(lineId);
        const counted = countOf(sampled);
        const found = sampled.evidenceIds.map((id) => snapshot.evidence.get(id));
        if (seen.has(lineId)) refusals.push({ code: 'LINE_SAMPLED_TWICE', subject: lineId });
        seen.add(lineId);
        if (!book) refusals.push({ code: 'LINE_NOT_IN_SNAPSHOT', subject: lineId });
        if (counted === undefined) refusals.push({ code: 'COUNT_UNREADABLE', subject: lineId });
        found.forEach((e, i) => {
            if (!e) refusals.push({ code: 'EVIDENCE_NOT_IN_SET', subject: sampled.evidenceIds[i] });
        });
        if (!book || counted === undefined) continue;

        const basis: LineBasis = {
            lineId,
            itemCode: book.itemCode,
            bookUnits: book.units,
            bookValueCents: book.valueCents,
            snapshotRevision: snapshot.revision,
            reviewerRevision: sample.reviewerRevision,
            evidence: found.filter((e): e is OfflineEvidence => e !== undefined).map((e) => ({ id: e.id, revision: e.revision })),
        };
        if (counted === null) {
            lines.push({ ...basis, status: 'UNKNOWN' });
            continue;
        }
        const quantityDifference = book.units - counted.units;
        lines.push({
            ...basis,
            status: 'COUNTED',
            countRevision: counted.revision,
            countedUnits: counted.units,
            quantityDifference,
            quantityValueCents: quantityDifference * book.unitCostCents,
            pricingValueCents: book.valueCents - book.units * book.unitCostCents,
        });
    }
    if (refusals.length > 0) return { ok: false, refusals };
    const known = lines.filter((l) => l.status === 'COUNTED');
    return {
        ok: true,
        lines,
        unknown: lines.length - known.length,
        totals:
            known.length === 0
                ? null
                : {
                      quantityValueCents: known.reduce((sum, l) => sum + l.quantityValueCents, ZERO),
                      pricingValueCents: known.reduce((sum, l) => sum + l.pricingValueCents, ZERO),
                  },
    };
}
