/**
 * THE NUMBERS OF A TEST COUNT THAT WAIT ON THE PHONE (Infleqt Audit 7b).
 *
 * A phone may throw a page away when a call comes or the screen locks, and a store
 * room may have no signal. So each number is kept on the phone from the moment it
 * is typed until the server has saved it, and goes out again with the same key.
 *
 *   - Only these are kept: ids, codes, the figures as typed, the day and the time.
 *     Never an item's code or name, a place, a figure of the book, or words that
 *     somebody wrote: a note and a spot stay in the page, and a number that had them
 *     says so.
 *   - Each is one storage entry under the workspace, the person and the count, so two
 *     open pages cannot overwrite each other, and nobody else's are ever read.
 *   - It leaves the phone when the server has saved it, when the person discards it,
 *     and when they sign out by hand after being asked (`lib/auth/use-sign-out.ts`).
 *   - Those of one line go out in the order they were typed, one after another. One
 *     that is refused holds back the later ones of its line, and no others.
 *
 * Where the phone allows no storage they live in the page, and `isOnlyInPage` says so.
 *
 * Browser only, no React.
 */
import { uiStorageKey } from '@/lib/ui-storage';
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
    refused: { reason: string; round: number | null; parts: number | null } | null;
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

const NAME = 'stock-count-waiting';
const prefixOf = (...of: string[]) => `${uiStorageKey(NAME, ...of)}:`;
/** Of those the storage did not take. */
const inPage = new Map<string, string>();
const words = new Map<string, WaitingWords>();
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((tell) => tell());

function storage(): Storage | null {
    try {
        return typeof window === 'undefined' ? null : window.localStorage;
    } catch {
        return null;
    }
}

function keysUnder(prefix: string): string[] {
    const kept: string[] = [];
    try {
        const store = storage();
        for (let i = 0; store && i < store.length; i++) kept.push(store.key(i) ?? '');
    } catch {
        // Nothing can be read, so nothing is kept there.
    }
    return [...new Set([...kept, ...inPage.keys()])].filter((key) => key.startsWith(prefix));
}

function read(key: string): WaitingNumber | null {
    try {
        const kept: unknown = JSON.parse(inPage.get(key) ?? storage()?.getItem(key) ?? 'null');
        return typeof kept === 'object' && kept !== null && typeof (kept as WaitingNumber).lineId === 'string' && key.endsWith(`:${(kept as WaitingNumber).commandKey}`) ? (kept as WaitingNumber) : null;
    } catch {
        return null;
    }
}

function drop(key: string): void {
    inPage.delete(key);
    words.delete(key);
    try {
        storage()?.removeItem(key);
    } catch {
        // It was not there.
    }
}

/** Of one person in one count, in the order they were typed. */
export function waitingIn(scope: WaitingScope): WaitingNumber[] {
    return keysUnder(prefixOf(scope.tenantId, scope.userId, scope.countId))
        .flatMap((key) => read(key) ?? [])
        .sort((a, b) => a.typedAt - b.typedAt || (a.commandKey < b.commandKey ? -1 : 1));
}

const keyOf = (scope: WaitingScope, commandKey: string) => prefixOf(scope.tenantId, scope.userId, scope.countId) + commandKey;

/** Keep it, or what became of it. The words with it stay in the page. */
export function keepWaiting(scope: WaitingScope, number: WaitingNumber, said?: WaitingWords): void {
    const key = keyOf(scope, number.commandKey);
    if (said) words.set(key, said);
    const text = JSON.stringify(number);
    try {
        const store = storage();
        if (!store) throw new Error('no storage');
        store.setItem(key, text);
        inPage.delete(key);
    } catch {
        inPage.set(key, text);
    }
    changed();
}

export function dropWaiting(scope: WaitingScope, commandKey: string): void {
    drop(keyOf(scope, commandKey));
    changed();
}

/** The note and the spot of a number. Null: it had some and the page that held them is gone. */
export function wordsOf(scope: WaitingScope, number: WaitingNumber): WaitingWords | null {
    return words.get(keyOf(scope, number.commandKey)) ?? (number.hadWords ? null : { note: null, spot: null });
}

/** Whether some of these are in the page only: closing it loses them. */
export const isOnlyInPage = (scope: WaitingScope) => [...inPage.keys()].some((key) => key.startsWith(prefixOf(scope.tenantId, scope.userId, scope.countId)));

export function onWaitingChange(tell: () => void): () => void {
    listeners.add(tell);
    window.addEventListener('storage', tell);
    return () => {
        listeners.delete(tell);
        window.removeEventListener('storage', tell);
    };
}

// ─── For signing out ───

/** Whether anything waits here, whoever's: asked before it is asked who is signed in. */
export const isAnythingWaiting = () => keysUnder(prefixOf()).length > 0;
const keysOfPerson = (userId: string) => keysUnder(prefixOf()).filter((key) => key.slice(prefixOf().length).split(':')[1] === userId);
export const howManyWaitFor = (userId: string) => keysOfPerson(userId).length;
export function clearWaitingOf(userId: string): void {
    keysOfPerson(userId).forEach(drop);
    changed();
}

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
    }, line);
}

// ─── Sending ───

export type SendResult =
    /** Saved. The line as it is now. */
    | { saved: KnownLine }
    /** No signal, a sign-in that ran out, a server that is busy: it goes on waiting. */
    | { later: 'NO_ANSWER' | 'SIGNED_OUT' | 'ANOTHER_PERSON' }
    | { refused: NonNullable<WaitingNumber['refused']> };

/** What a failed request means for the number it carried. */
export function resultOfFailure(err: unknown): Exclude<SendResult, { saved: KnownLine }> {
    const { status, details } = (err ?? {}) as { status?: number; details?: { reason?: unknown; round?: unknown; parts?: unknown } };
    if (status === undefined || status === 0 || status === 408 || status === 425 || status === 429 || status >= 500) return { later: 'NO_ANSWER' };
    if (status === 401) return { later: 'SIGNED_OUT' };
    const reason = typeof details?.reason === 'string' ? details.reason : status === 404 ? 'NOT_FOUND' : 'OTHER';
    if (reason === 'TYPED_BY_ANOTHER_PERSON') return { later: 'ANOTHER_PERSON' };
    return { refused: { reason, round: typeof details?.round === 'number' ? details.round : null, parts: Array.isArray(details?.parts) ? details.parts.length : null } };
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
    const key = prefixOf(scope.tenantId, scope.userId, scope.countId);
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
                rebase(scope, next.lineId, result.saved);
            } else if (waitingIn(scope).some(({ commandKey }) => commandKey === next.commandKey)) {
                // Not one that was discarded, or cleared on signing out, while it was on its way.
                keepWaiting(scope, { ...next, refused: result.refused });
            }
        }
    })().finally(() => sending.delete(key));
    sending.set(key, run);
    return run;
}
