/**
 * Whose turn it is to do long work. A file of many gigabytes holds one of the
 * worker's five places for minutes, so each kind of long work has a pool: so
 * many at once in the whole deployment. The others go back to the queue and ask
 * again, and the places left keep every other job running.
 *
 * A turn is a time on the work's own row, moved on while its job works, so a
 * worker that died gives its turn back within two minutes.
 *
 * @module app-layer/services/work-turn
 */
import type { PrismaTx } from '@/lib/db-context';
import { failureCode } from '@/lib/errors/failure-code';
import { logger } from '@/lib/observability/logger';
import { prisma } from '@/lib/prisma';

const HOLD_MS = 2 * 60_000;
const RENEW_EVERY_MS = 30_000;
const ASK_AGAIN_MS = 30_000;
/** The more that wait, the longer each does: together they ask six times a minute, whatever their number. */
const ASK_AGAIN_PER_WAITING_MS = 10_000;
/** But never so long that a waiting one looks forgotten. */
const ASK_AGAIN_AT_MOST_MS = 15 * 60_000;

/** The rows of one kind of long work. */
export interface WorkPool {
    readonly name: string;
    /** Whether this row may start beside the ones being worked on now. */
    mayStart(db: PrismaTx, now: Date): Promise<boolean>;
    /** The rows that wait for a turn. */
    waiting(db: PrismaTx, now: Date): Promise<number>;
    /** Say on the row that a job still has it, each time it is told to wait. */
    markWaiting?(db: PrismaTx, now: Date): Promise<void>;
    /** Give this row the turn; false when it no longer waits for one. */
    start(db: PrismaTx, until: Date): Promise<boolean>;
    /** Move the turn on, or give it back, if it is still the one that ends at `from`. */
    move(from: Date, to: Date | null): Promise<boolean>;
}

export interface WorkTurn {
    /** Give the turn back. Never throws: one that stays held lapses. */
    release(): Promise<void>;
}

/** A turn, how long to wait before asking again, or `null` when there is nothing to do any more. */
export async function takeTurn(pool: WorkPool): Promise<WorkTurn | { waitMs: number } | null> {
    const taken = await prisma.$transaction(async (tx): Promise<{ until: Date } | { waitMs: number } | null> => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${pool.name}))`;
        const now = new Date();
        if (!(await pool.mayStart(tx, now))) {
            const wait = (await pool.waiting(tx, now)) * ASK_AGAIN_PER_WAITING_MS;
            await pool.markWaiting?.(tx, now);
            return { waitMs: Math.min(ASK_AGAIN_AT_MOST_MS, Math.max(ASK_AGAIN_MS, wait)) };
        }
        const until = new Date(now.getTime() + HOLD_MS);
        return (await pool.start(tx, until)) ? { until } : null;
    });
    return taken && 'until' in taken ? holdTurn(pool, taken.until) : taken;
}

function holdTurn(pool: WorkPool, first: Date): WorkTurn {
    let until = first;
    let moving = Promise.resolve();
    /** Only the turn this run holds: one that lapsed may be another's by now. */
    const move = async (next: Date | null) => {
        try {
            if ((await pool.move(until, next)) && next) until = next;
        } catch (err) {
            logger.warn('A turn at long work could not be moved; it lapses by itself', {
                component: 'work-turn', pool: pool.name, code: failureCode(err),
            });
        }
    };
    const timer = setInterval(() => { moving = moving.then(() => move(new Date(Date.now() + HOLD_MS))); }, RENEW_EVERY_MS);
    timer.unref();
    return {
        release: async () => {
            clearInterval(timer);
            await moving;
            await move(null);
        },
    };
}
