/**
 * Which real bank transaction a statement line is (Inflect Business P20.1a),
 * pure.
 *
 * The same transaction reaches the books through more than one statement: a
 * file and a feed over the same days, or two files that overlap. Two real
 * receipts can also look alike: the same payer, day and amount. So a line is
 * settled only on STABLE evidence, and anything less waits for a person:
 *
 * - the bank's own transaction id already on the account, with the same
 *   amount and booking day: the SAME movement;
 * - that id with another amount or day: REVIEW (`ID_REUSED`);
 * - an unknown id from the source that gave the other's id: a NEW movement,
 *   because one source gives one transaction one id;
 * - otherwise a movement of the same amount and day is a possible duplicate
 *   (a file and a feed may book one transaction up to three days apart). Two
 *   different references settle it as NEW; an equal or missing reference does
 *   not, and it is REVIEW (`POSSIBLE_DUPLICATE`).
 *
 * Two lines of ONE statement are never one movement: its closing balance
 * counts both.
 *
 * @module lib/erp/bank-identity
 */

import { daysBetween } from './open-items';

export type BankSource = 'FILE' | 'FEED';

/** How far apart a file and a feed may book one transaction, in days. */
export const CROSS_SOURCE_DAYS = 3;

export interface LineFacts {
    readonly bookingDay: string;
    readonly signedMinor: number;
    readonly externalId: string | null;
    readonly reference: string | null;
    readonly source: BankSource;
}

export interface MovementFacts extends LineFacts {
    readonly id: string;
}

export type LineIdentity =
    | { readonly state: 'NEW' }
    | { readonly state: 'SAME'; readonly movementId: string }
    | { readonly state: 'REVIEW'; readonly code: 'POSSIBLE_DUPLICATE' | 'ID_REUSED'; readonly candidateMovementId: string };

/** A payment reference as compared: capitals and digits only, or null. */
export function referenceKey(reference: string | null): string | null {
    const key = (reference ?? '').normalize('NFKC').toUpperCase().replace(/[^\p{L}\p{N}]/gu, '');
    return key.length === 0 ? null : key;
}

/** Two references that name two payments. A missing one names nothing. */
export function referencesDiffer(a: string | null, b: string | null): boolean {
    const x = referenceKey(a);
    const y = referenceKey(b);
    return x !== null && y !== null && x !== y;
}

/**
 * Settle every line of one statement against the movements the account
 * already holds. A movement answers for at most one line of the statement.
 */
export function identifyLines(lines: readonly LineFacts[], known: readonly MovementFacts[]): LineIdentity[] {
    const byId = new Map(known.filter((m) => m.externalId !== null).map((m) => [m.externalId as string, m]));
    const taken = new Set<string>();
    const out: Array<LineIdentity | null> = lines.map(() => null);
    // The bank's own ids first, so a look-alike never takes a movement
    // another line of the statement names.
    lines.forEach((line, i) => {
        const same = line.externalId === null ? undefined : byId.get(line.externalId);
        if (!same) return;
        if (same.signedMinor === line.signedMinor && same.bookingDay === line.bookingDay && !taken.has(same.id)) {
            taken.add(same.id);
            out[i] = { state: 'SAME', movementId: same.id };
        } else {
            out[i] = { state: 'REVIEW', code: 'ID_REUSED', candidateMovementId: same.id };
        }
    });
    lines.forEach((line, i) => {
        if (out[i]) return;
        const alike = known.filter((m) =>
            !taken.has(m.id) && m.signedMinor === line.signedMinor
            && Math.abs(daysBetween(m.bookingDay, line.bookingDay)) <= (m.source === line.source ? 0 : CROSS_SOURCE_DAYS)
            && !(line.externalId !== null && m.externalId !== null && m.source === line.source)
            && !referencesDiffer(line.reference, m.reference));
        if (alike.length === 0) {
            out[i] = { state: 'NEW' };
            return;
        }
        const key = referenceKey(line.reference);
        const candidate = alike.find((m) => key !== null && referenceKey(m.reference) === key)
            ?? alike.find((m) => m.bookingDay === line.bookingDay) ?? alike[0];
        taken.add(candidate.id);
        out[i] = { state: 'REVIEW', code: 'POSSIBLE_DUPLICATE', candidateMovementId: candidate.id };
    });
    return out as LineIdentity[];
}

/** Ids given twice inside one statement: the statement is refused. */
export function repeatedIds(lines: readonly { readonly externalId: string | null }[]): string[] {
    const seen = new Set<string>();
    const twice = new Set<string>();
    for (const l of lines) {
        if (l.externalId === null) continue;
        if (seen.has(l.externalId)) twice.add(l.externalId);
        seen.add(l.externalId);
    }
    return [...twice].sort();
}

export interface StatementSpan {
    readonly id: string;
    readonly periodFrom: string;
    readonly periodTo: string;
    readonly openingMinor: number;
    readonly closingMinor: number;
}

export interface StatementGap {
    readonly afterStatementId: string;
    readonly beforeStatementId: string;
    readonly fromDay: string;
    readonly toDay: string;
    /** The later opening less the earlier closing: what moved unseen. */
    readonly differenceMinor: number;
}

/**
 * Where an account's statements do not follow each other. Balances are the
 * evidence: a later statement opens on the closing balance of the one before
 * it, or money moved that no statement shows. A statement that overlaps the
 * chain (the same days again) extends it only when it ends later.
 */
export function statementGaps(statements: readonly StatementSpan[]): StatementGap[] {
    const sorted = [...statements].sort((a, b) =>
        a.periodFrom < b.periodFrom ? -1 : a.periodFrom > b.periodFrom ? 1 : a.periodTo < b.periodTo ? -1 : a.periodTo > b.periodTo ? 1 : a.id < b.id ? -1 : 1);
    const gaps: StatementGap[] = [];
    let last: StatementSpan | null = null;
    for (const s of sorted) {
        if (last && s.periodFrom > last.periodTo && s.openingMinor !== last.closingMinor) {
            gaps.push({
                afterStatementId: last.id, beforeStatementId: s.id, fromDay: last.periodTo, toDay: s.periodFrom,
                differenceMinor: s.openingMinor - last.closingMinor,
            });
        }
        if (!last || s.periodTo > last.periodTo) last = s;
    }
    return gaps;
}
