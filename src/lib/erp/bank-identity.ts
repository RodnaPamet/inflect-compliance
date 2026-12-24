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
 * - otherwise every movement of the same amount, booked within three days,
 *   is one the line may be, unless ONE ORIGIN tells them apart (below). With
 *   any left the line is REVIEW (`POSSIBLE_DUPLICATE`), with none it is NEW.
 *
 * An ORIGIN is one way of reading one source: files read by one mapping, or
 * one feed connection. It writes a transaction the same way each time, so two
 * different ids, references or days from one origin are two transactions.
 * Between origins they are not evidence at all: a file may put the payer's
 * words where a feed puts its own number, so that pair is a person's to
 * settle, never two receipts counted by themselves.
 *
 * Two lines of ONE statement are never one movement: its closing balance
 * counts both.
 *
 * @module lib/erp/bank-identity
 */

import { daysBetween } from './open-items';

export type BankSource = 'FILE' | 'FEED';

/** How far apart two origins may book one transaction, in days. */
export const CROSS_SOURCE_DAYS = 3;

/** One telling of a transaction: a statement line, and where it came from. */
export interface Sighting {
    readonly bookingDay: string;
    readonly externalId: string | null;
    readonly reference: string | null;
    readonly origin: string;
}

export interface LineFacts extends Sighting {
    readonly signedMinor: number;
}

/** A movement with every line that told of it. */
export interface MovementFacts {
    readonly id: string;
    readonly signedMinor: number;
    readonly sightings: readonly Sighting[];
}

export type LineIdentity =
    | { readonly state: 'NEW' }
    | { readonly state: 'SAME'; readonly movementId: string }
    | { readonly state: 'REVIEW'; readonly code: 'POSSIBLE_DUPLICATE' | 'ID_REUSED'; readonly candidateMovementId: string };

/** The origin of a statement: its mapping, or its feed connection. */
export function statementOrigin(s: { readonly mappingHash: string | null; readonly feedConnectionId: string | null }): string {
    return s.feedConnectionId !== null ? `FEED:${s.feedConnectionId}` : `FILE:${s.mappingHash ?? ''}`;
}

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
 * What the comparisons read, worked out once: a statement of five thousand
 * equal amounts is compared with as many transactions.
 */
interface Told {
    readonly day: number;
    readonly externalId: string | null;
    readonly key: string | null;
    readonly origin: string;
}
interface Prepared {
    readonly id: string;
    readonly signedMinor: number;
    readonly told: readonly Told[];
}
const prepare = (s: Sighting): Told => ({ day: Date.parse(s.bookingDay) / 86_400_000, externalId: s.externalId, key: referenceKey(s.reference), origin: s.origin });
const prepareMovement = (m: MovementFacts): Prepared => ({ id: m.id, signedMinor: m.signedMinor, told: m.sightings.map(prepare) });

/**
 * One origin wrote both, and wrote them as two transactions. Another day
 * alone says so only when no reference says otherwise: a bank may book again
 * what it dated a day earlier.
 */
function toldApart(line: Told, seen: Told): boolean {
    if (seen.origin !== line.origin) return false;
    if (seen.externalId !== null && line.externalId !== null && seen.externalId !== line.externalId) return true;
    if (line.key !== null && seen.key !== null) return line.key !== seen.key;
    return seen.day !== line.day;
}

function mayBe(line: Told, m: Prepared): boolean {
    if (line.externalId !== null && m.told.some((s) => s.externalId === line.externalId)) return true;
    return m.told.some((s) => Math.abs(s.day - line.day) <= CROSS_SOURCE_DAYS) && !m.told.some((s) => toldApart(line, s));
}

/** Whether a movement may be the transaction a line tells of. */
export function couldBeSame(line: LineFacts, movement: MovementFacts): boolean {
    return movement.signedMinor === line.signedMinor && mayBe(prepare(line), prepareMovement(movement));
}

/**
 * Settle every line of one statement against the movements the account
 * already holds. A movement answers for at most one line of the statement;
 * while a person has not said which, every line it may be waits.
 */
export function identifyLines(lines: readonly LineFacts[], known: readonly MovementFacts[]): LineIdentity[] {
    const byId = new Map<string, Prepared[]>();
    const byAmount = new Map<number, Prepared[]>();
    const add = <K>(map: Map<K, Prepared[]>, key: K, m: Prepared) => {
        const at = map.get(key);
        if (!at) map.set(key, [m]);
        else if (at[at.length - 1] !== m) at.push(m);
    };
    for (const m of known.map(prepareMovement)) {
        add(byAmount, m.signedMinor, m);
        for (const s of m.told) if (s.externalId !== null) add(byId, s.externalId, m);
    }
    const facts = lines.map(prepare);
    const settled = new Set<string>();
    const out: Array<LineIdentity | null> = lines.map(() => null);
    // The bank's own ids first, so a look-alike never takes a movement
    // another line of the statement names.
    lines.forEach((line, i) => {
        const named = line.externalId === null ? undefined : byId.get(line.externalId);
        if (!named) return;
        const same = named.find((m) => !settled.has(m.id) && m.signedMinor === line.signedMinor
            && m.told.some((s) => s.externalId === line.externalId && s.day === facts[i].day));
        if (same) {
            settled.add(same.id);
            out[i] = { state: 'SAME', movementId: same.id };
        } else {
            out[i] = { state: 'REVIEW', code: 'ID_REUSED', candidateMovementId: named[0].id };
        }
    });
    const offered = new Set<string>();
    // Lines told alike may be the same movements, so they are compared once.
    const compared = new Map<string, Prepared[]>();
    lines.forEach((line, i) => {
        if (out[i]) return;
        const told = facts[i];
        const as = JSON.stringify([line.signedMinor, told.day, told.externalId, told.key, told.origin]);
        const alike = compared.get(as) ?? (byAmount.get(line.signedMinor) ?? []).filter((m) => !settled.has(m.id) && mayBe(told, m));
        compared.set(as, alike);
        if (alike.length === 0) {
            out[i] = { state: 'NEW' };
            return;
        }
        // One no other line was offered yet, before one that was; of those
        // the one of its reference, then of its day.
        const free = alike.filter((m) => !offered.has(m.id));
        const from = free.length > 0 ? free : alike;
        const candidate = from.find((m) => told.key !== null && m.told.some((s) => s.key === told.key))
            ?? from.find((m) => m.told.some((s) => s.day === told.day)) ?? from[0];
        offered.add(candidate.id);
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
    /** What its last day moved, when a later statement begins on that day. */
    readonly lastDayMinor?: number;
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
 * it, or money moved that no statement shows. One beginning on the day the
 * last one ended may carry that day again, so it may also open on the closing
 * balance less that day. A statement reaching further back overlaps the
 * chain: its lines are settled one by one, and it extends the chain only when
 * it ends later.
 */
export function statementFollows(last: StatementSpan, next: StatementSpan): boolean {
    if (next.periodFrom < last.periodTo) return true;
    if (next.openingMinor === last.closingMinor) return true;
    return next.periodFrom === last.periodTo && next.openingMinor === last.closingMinor - (last.lastDayMinor ?? 0);
}

export function statementGaps(statements: readonly StatementSpan[]): StatementGap[] {
    const sorted = [...statements].sort((a, b) =>
        a.periodFrom < b.periodFrom ? -1 : a.periodFrom > b.periodFrom ? 1 : a.periodTo < b.periodTo ? -1 : a.periodTo > b.periodTo ? 1 : a.id < b.id ? -1 : 1);
    const gaps: StatementGap[] = [];
    let last: StatementSpan | null = null;
    for (const s of sorted) {
        if (last && !statementFollows(last, s)) {
            gaps.push({
                afterStatementId: last.id, beforeStatementId: s.id, fromDay: last.periodTo, toDay: s.periodFrom,
                differenceMinor: s.openingMinor - last.closingMinor,
            });
        }
        if (!last || s.periodTo > last.periodTo) last = s;
    }
    return gaps;
}
