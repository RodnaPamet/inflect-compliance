/**
 * What the reads of one request share when they come one after another.
 *
 * A screen's request carries up to a dozen reads (`GET pm/together`), and each one opened a
 * read-only transaction of its own, bound it to the workspace and the person, found out again
 * which projects are private and whether the item may be seen, and closed it. Half of what a
 * screen asked the database was that. Inside `readsInTurn` the reads that bind the SAME
 * workspace, person and modules go through one transaction, and `onceInRead` keeps an answer
 * for as long as that transaction lives. A read outside of it has its own, as before.
 *
 * ONE AFTER ANOTHER, never two at a time: a second read that starts while one is running has a
 * transaction of its own, so no read waits for another, and none fails because another did. A
 * read that failed ends the shared transaction (Postgres refuses every statement after a
 * failed one), and the next read opens a new one.
 *
 * It is short-lived: what was withdrawn meanwhile must count soon, so a read never joins one
 * older than a second. A transaction may live five seconds (`TENANT_TX_TIMEOUT_MS`), and a
 * shared one that second longer, so that a read that joins last still has its five.
 *
 * ONE CONNECTION AT A TIME. The shared transaction stays open between two reads. What asks the
 * database by another way there (an audit entry, a check of the session) calls `endSharedRead`
 * first: requests that each hold one connection and wait for a second can hold all there are.
 */
import { AsyncLocalStorage } from 'node:async_hooks';

import type { PrismaTx } from '@/lib/db-context';

/** The oldest shared transaction that a read still joins. */
export const JOIN_WITHIN_MS = 1_000;

/** Opens a read-only transaction bound to the workspace and runs `use` in it; a shared one may live `JOIN_WITHIN_MS` longer. */
type Open = (use: (tx: PrismaTx) => Promise<unknown>, shared: boolean) => Promise<unknown>;

interface Held {
    /** Workspace, person and modules, as text: whom the transaction is bound to. */
    readonly bound: string;
    readonly tx: PrismaTx;
    readonly since: number;
    readonly end: () => Promise<void>;
}

interface Turn {
    held: Held | null;
    /** A read of this request is running, in the shared transaction or about to open it. */
    busy: boolean;
    /** The request has its answer. Work it did not wait for shares nothing any more. */
    over: boolean;
}

const turnOfNow = new AsyncLocalStorage<Turn>();

/** Per read-only transaction, what was asked in it already. */
const answersIn = new WeakMap<object, Map<string, Promise<unknown>>>();

/** Run the reads of one request, which come one after another. */
export function readsInTurn<T>(reads: () => Promise<T>): Promise<T> {
    const turn: Turn = { held: null, busy: false, over: false };
    return turnOfNow.run(turn, async () => {
        try {
            return await reads();
        } finally {
            turn.over = true;
            await letGoOf(turn);
        }
    });
}

async function hold(bound: string, open: Open): Promise<Held> {
    let letGo: () => void = () => undefined;
    const over = new Promise<void>((resolve) => (letGo = resolve));
    return new Promise<Held>((resolve, reject) => {
        const done = open(async (tx) => {
            answersIn.set(tx, new Map());
            // The reads have their answers when it ends, and a read-only transaction leaves
            // nothing behind, so how it ends is nobody's news.
            resolve({ bound, tx, since: Date.now(), end: () => (letGo(), done.then(() => undefined, () => undefined)) });
            await over;
        }, true);
        done.catch(reject);
    });
}

/** `read` in the request's shared transaction where it may join one, or in its own. */
export async function inReadTransaction<T>(bound: string, open: Open, read: (tx: PrismaTx) => Promise<T>): Promise<T> {
    const turn = turnOfNow.getStore();
    if (!turn || turn.busy || turn.over) {
        return (await open((tx) => {
            answersIn.set(tx, new Map());
            return read(tx);
        }, false)) as T;
    }
    turn.busy = true;
    try {
        if (turn.held && (turn.held.bound !== bound || Date.now() - turn.held.since > JOIN_WITHIN_MS)) await leave(turn);
        turn.held ??= await hold(bound, open);
        return await read(turn.held.tx);
    } catch (err) {
        await leave(turn);
        throw err;
    } finally {
        turn.busy = false;
        // A read nobody waited for, that ends after its request.
        if (turn.over) await leave(turn);
    }
}

async function leave(turn: Turn): Promise<void> {
    const held = turn.held;
    turn.held = null;
    await held?.end();
}

/** Let go of the shared transaction, unless a read is running in it: that read lets go itself. */
async function letGoOf(turn: Turn): Promise<void> {
    if (!turn.busy) await leave(turn);
}

/** Before the request asks the database by another way: it lets go of the shared transaction, so that it holds one connection at a time. */
export async function endSharedRead(): Promise<void> {
    const turn = turnOfNow.getStore();
    if (turn) await letGoOf(turn);
}

/**
 * `make`'s answer to `asked`, made once in one read-only transaction. In any other `db` it is
 * made at every call: a transaction that writes may have changed the answer itself.
 */
export function onceInRead<T>(db: PrismaTx, asked: string, make: () => Promise<T>): Promise<T> {
    const answers = answersIn.get(db);
    if (!answers) return make();
    let answer = answers.get(asked) as Promise<T> | undefined;
    if (!answer) answers.set(asked, (answer = make()));
    return answer;
}
