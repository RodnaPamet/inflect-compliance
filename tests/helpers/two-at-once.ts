/**
 * Two or three acts at once in an order a suite chooses: one is stopped inside its
 * transaction at the repository function the suite names, the next is seen to wait for
 * what it holds, and it goes on.
 */
import type { PrismaClient } from '@prisma/client';

/** A place where one call of a repository function stops. */
export interface Stop {
    /** Somebody is there. */
    readonly reached: Promise<void>;
    /** They may go on. */
    goOn(): void;
}

/** What an act came to: `done`, or why not; a deadlock by PostgreSQL's code, however it was wrapped. */
export const outcomeOf = (act: Promise<unknown>): Promise<string> =>
    act.then(
        () => 'done',
        (e: { details?: { reason?: string }; code?: string; message: string }) => (/40P01|deadlock/i.test(`${e.code} ${e.message}`) ? 'deadlock' : (e.details?.reason ?? e.message)),
    );

/**
 * Stop the calls of one repository function that `stops` names, by their number from
 * one: `before` it asks the database, or `after` it was answered. `jest.restoreAllMocks`
 * takes the stops away.
 */
export function stopAt<T extends object>(of: T, at: keyof T & string, stops: ReadonlyArray<'before' | 'after'>): Stop[] {
    const real = (of[at] as unknown as (...args: unknown[]) => Promise<unknown>).bind(of);
    const gates = stops.map((when) => {
        let arrive!: () => void;
        let goOn!: () => void;
        const reached = new Promise<void>((resolve) => (arrive = resolve));
        const open = new Promise<void>((resolve) => (goOn = resolve));
        const stop = async () => {
            arrive();
            await open;
        };
        return { when, stop, reached, goOn };
    });
    let calls = 0;
    jest.spyOn(of as never, at as never).mockImplementation((async (...args: unknown[]) => {
        const gate = gates[calls++];
        if (gate?.when === 'before') await gate.stop();
        const answer = await real(...args);
        if (gate?.when === 'after') await gate.stop();
        return answer;
    }) as never);
    return gates;
}

/** Until the act stands there; an act that ended without getting there says what it came to. */
export async function reaches(stop: Stop, act: Promise<string>): Promise<void> {
    const ended = await Promise.race([stop.reached.then(() => null), act]);
    if (ended !== null) throw new Error(`never got there: ${ended}`);
}

/**
 * Until `count` transactions of this database wait for a lock another one holds, or until
 * `orOver` has ended, for an act that may also pass without waiting. Say so here, never
 * with a race around this call: what lost the race went on asking the database for ten
 * seconds, past the end of its test file, and Jest ended the whole run red for it (#6941).
 */
export async function untilWaiting(prisma: PrismaClient, count: number, orOver?: Promise<string>): Promise<void> {
    let over = false;
    void orOver?.then(() => (over = true));
    for (let i = 0; i < 400 && !over; i += 1) {
        const [row] = await prisma.$queryRaw<Array<{ waiting: number }>>`
            SELECT count(*)::int AS waiting FROM pg_stat_activity
             WHERE datname = current_database() AND cardinality(pg_blocking_pids(pid)) > 0`;
        if (row!.waiting >= count) return;
        await new Promise((resolve) => setTimeout(resolve, 25));
    }
    if (!over) throw new Error(`never saw ${count} transaction(s) wait`);
}
