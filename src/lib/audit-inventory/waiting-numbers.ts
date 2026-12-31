/**
 * THE NUMBERS OF A TEST COUNT THAT WAIT ON THE PHONE (Infleqt Audit 7b).
 *
 * A phone may throw a page away when a call comes or the screen locks, and a store
 * room may have no signal. So each number is kept on the phone from its Save until
 * the server has it, and goes out again with the same key. What is typed and has no
 * Save yet is kept beside these (`typing-numbers.ts`).
 *
 *   - Only these are kept: ids, codes, the figures as typed, the day and the time.
 *     Never an item's code or name, a place, a figure of the book, or words that
 *     somebody wrote: a note and a spot stay in the page, and a number that had them
 *     says so.
 *   - Each is one storage entry under the workspace, the person and the count, so two
 *     open pages cannot overwrite each other, and nobody else's are ever read.
 *   - It leaves the phone when the server has saved it, when the person discards it,
 *     and when they sign out by hand after being asked (`lib/hooks/use-sign-out.ts`).
 *   - Those of one line go out in the order they were typed, one after another. One
 *     that is refused holds back the later ones of its line, and no others.
 *
 * Where the phone allows no storage they live in the page, and `areOnlyInPage` says so.
 *
 * Browser only, no React.
 */
import { dropUnsent, isOnlyInPage, keepUnsent, readUnsent, unsentKeys, unsentPrefix } from '@/lib/hooks/unsent-work';
import type { EntryKind, RemarkCode } from './count';

export interface WaitingNumber {
    commandKey: string;
    lineId: string;
    kind: EntryKind;
    /** As typed. Null for a kind without a quantity. */
    typed: string | null;
    notClients: string;
    damaged: string;
    cameIn: string;
    wentOut: string;
    countedOn: string;
    countedAt: string | null;
    fromPaper: boolean;
    remarkCode: RemarkCode | null;
    round: number;
    again: boolean;
    knownParts: number;
    replacesEntryId: string | null;
    /** A note or a spot was typed with it. It is not kept here. */
    hadWords: boolean;
    /** What orders those of one line. */
    typedAt: number;
    /** Why the server did not take it. Null: it was not answered yet. */
    refused: {
        reason: string;
        round: number | null;
        parts: number | null;
        /** The parts it did not know of are this person's own: an earlier number of theirs was saved and its answer lost. */
        areMine: boolean;
    } | null;
}

/** What is only in the page: gone with it. */
export interface WaitingWords {
    note: string | null;
    spot: string | null;
}

export interface WaitingScope {
    tenantId: string;
    userId: string;
    countId: string;
}

const prefixOf = (scope: WaitingScope) => unsentPrefix(scope, 'stock-count', scope.countId);
const keyOf = (scope: WaitingScope, commandKey: string) => prefixOf(scope) + commandKey;
const words = new Map<string, WaitingWords>();

function read(key: string): WaitingNumber | null {
    try {
        const kept: unknown = JSON.parse(readUnsent(key) ?? 'null');
        return typeof kept === 'object' && kept !== null && typeof (kept as WaitingNumber).lineId === 'string' && key.endsWith(`:${(kept as WaitingNumber).commandKey}`) ? (kept as WaitingNumber) : null;
    } catch {
        return null;
    }
}

/** Of one person in one count, in the order they were typed. */
export function waitingIn(scope: WaitingScope): WaitingNumber[] {
    return unsentKeys(prefixOf(scope))
        .flatMap((key) => read(key) ?? [])
        .sort((a, b) => a.typedAt - b.typedAt || (a.commandKey < b.commandKey ? -1 : 1));
}

/** Keep it, or what became of it. The words with it stay in the page. */
export function keepWaiting(scope: WaitingScope, number: WaitingNumber, said?: WaitingWords): void {
    const key = keyOf(scope, number.commandKey);
    if (said) words.set(key, said);
    keepUnsent(key, JSON.stringify(number));
}

export function dropWaiting(scope: WaitingScope, commandKey: string): void {
    words.delete(keyOf(scope, commandKey));
    dropUnsent(keyOf(scope, commandKey));
}

/** The note and the spot of a number. Null: it had some and the page that held them is gone. */
export function wordsOf(scope: WaitingScope, number: WaitingNumber): WaitingWords | null {
    return words.get(keyOf(scope, number.commandKey)) ?? (number.hadWords ? null : { note: null, spot: null });
}

/** Whether some of these are in the page only: closing it loses them. */
export const areOnlyInPage = (scope: WaitingScope) => isOnlyInPage(prefixOf(scope));

// ─── What the line is, with what waits ───

/** What the server says of a line, as far as this needs it. */
export interface KnownLine {
    round: number;
    /** Everybody's parts of this round. */
    parts: number;
}

/** The round the next number goes into and how many parts of it this person knows of, their own waiting ones counted. */
export function knownWith(line: KnownLine, waiting: readonly WaitingNumber[]): KnownLine {
    return waiting.reduce<KnownLine>(({ round, parts }, { kind, replacesEntryId, again }) => {
        if (kind === 'ASKED_AGAIN') return { round: round + 1, parts: 0 };
        if (again) return { round: round + 1, parts: 1 };
        const isPart = (kind === 'COUNTED' || kind === 'CHECKED_OTHERWISE') && replacesEntryId === null;
        return { round, parts: parts + (isPart ? 1 : 0) };
        // These two and nothing else of the line: it is kept on the phone.
    }, { round: line.round, parts: line.parts });
}

// ─── Sending ───

export type SendResult =
    | { saved: true }
    /** No signal, a server that is busy, a sign-in that ran out: it goes on waiting. */
    | { later: 'NO_ANSWER' | 'BUSY' | 'SIGNED_OUT' | 'ANOTHER_PERSON' }
    | { refused: NonNullable<WaitingNumber['refused']> };

/** What a failed request means for the number it carried. */
export function resultOfFailure(err: unknown, { userId, knownParts }: { userId: string; knownParts: number }): Exclude<SendResult, { saved: true }> {
    const { status, details } = (err ?? {}) as { status?: number; details?: { reason?: unknown; round?: unknown; parts?: unknown } };
    if (status === undefined || status === 0 || status === 408) return { later: 'NO_ANSWER' };
    if (status === 425 || status === 429 || status >= 500) return { later: 'BUSY' };
    if (status === 401) return { later: 'SIGNED_OUT' };
    const reason = typeof details?.reason === 'string' ? details.reason : status === 404 ? 'NOT_FOUND' : 'OTHER';
    if (reason === 'TYPED_BY_ANOTHER_PERSON') return { later: 'ANOTHER_PERSON' };
    const parts = Array.isArray(details?.parts) ? (details.parts as { by?: { id?: unknown } }[]) : null;
    // They come in the order they were saved, so those it did not know of are the last.
    const areMine = parts !== null && parts.length > knownParts && parts.slice(knownParts).every(({ by }) => by?.id === userId);
    return { refused: { reason, round: typeof details?.round === 'number' ? details.round : null, parts: parts && parts.length, areMine } };
}

/** What the later numbers of a line are measured against, once the one before them is saved or gone. */
function rebase(scope: WaitingScope, lineId: string, line: KnownLine): void {
    const later = waitingIn(scope).filter((number) => number.lineId === lineId);
    later.forEach((number, i) => {
        if (number.refused !== null) return;
        const { round, parts } = knownWith(line, later.slice(0, i));
        if (number.round !== round || number.knownParts !== parts) keepWaiting(scope, { ...number, round, knownParts: parts });
    });
}

/** Discard one. The later ones of its line no longer count it, and learn nothing of anybody else's from its refusal: they are asked themselves. */
export function discardWaiting(scope: WaitingScope, number: WaitingNumber): void {
    dropWaiting(scope, number.commandKey);
    rebase(scope, number.lineId, { round: number.round, parts: number.knownParts });
}

const sending = new Map<string, Promise<SendOutcome>>();
export type SendOutcome = 'DONE' | Extract<SendResult, { later: unknown }>['later'];

/**
 * Send what waits, one after another, until nothing is left that can go. It stops at
 * the first that gets no answer: the rest would not either. Two calls at once are one.
 */
export function sendWaiting(scope: WaitingScope, send: (number: WaitingNumber, said: WaitingWords) => Promise<SendResult>): Promise<SendOutcome> {
    const key = prefixOf(scope);
    const under = sending.get(key);
    if (under) return under;
    const run = (async (): Promise<SendOutcome> => {
        for (;;) {
            const waiting = waitingIn(scope);
            const held = new Set<string>();
            // The first of each line; one that is refused, or whose words are gone, holds its line back.
            const next = waiting.find((number) => {
                if (held.has(number.lineId)) return false;
                held.add(number.lineId);
                return number.refused === null && wordsOf(scope, number) !== null;
            });
            if (!next) return 'DONE';
            const result = await send(next, wordsOf(scope, next)!);
            if ('later' in result) return result.later;
            if ('saved' in result) {
                dropWaiting(scope, next.commandKey);
                // Itself and what it knew, not the total of the answer: a part that somebody saved just after it is asked about.
                rebase(scope, next.lineId, knownWith({ round: next.round, parts: next.knownParts }, [next]));
            } else if (waitingIn(scope).some(({ commandKey }) => commandKey === next.commandKey)) {
                // Not one that was discarded, or cleared on signing out, while it was on its way.
                keepWaiting(scope, { ...next, refused: result.refused });
            }
        }
    })().finally(() => sending.delete(key));
    sending.set(key, run);
    return run;
}
