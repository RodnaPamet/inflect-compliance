/**
 * One run of the module's knowledge index at a time in the whole deployment
 * (Islestone module 6.5b2). The embedding service is one process on one CPU
 * that every search and every other index waits behind; the worker takes five
 * jobs at once, and the quarter hour queues one for each workspace.
 *
 * A workspace that finds the turn taken stands in line, and the run that ends
 * hands the turn to the first of the line by queueing its job. So the
 * workspaces are served one after another within one quarter of an hour, none
 * polls, and none is always first.
 *
 * The turn lapses by itself (`TURN_MS`) and is renewed while the run works, so
 * a worker that dies holds it for two minutes at most. The line it leaves waits
 * for the next quarter hour, which queues every workspace again. The turn
 * spares the service and nothing else: two runs at once would store the same
 * passages, since a run settles only the text it read.
 *
 * Without Redis (a test, a development machine with no queue) every run has its
 * turn.
 */
import { randomUUID } from 'node:crypto';

import { logger } from '@/lib/observability/logger';
import { getRedis } from '@/lib/redis';

const TURN_KEY = 'pm-knowledge-index:turn';
const LINE_KEY = 'pm-knowledge-index:line';

/** How long an unrenewed turn holds, and how often a run renews it. */
export const TURN_MS = 2 * 60_000;
const RENEW_MS = 30_000;

/**
 * Only the holder's own token renews or ends a turn: a run that lost it must not
 * end another's. Two scripts Redis runs, sent by `call`: the guard of the
 * Content-Security-Policy reads a method named `eval` as the browser's.
 */
const RENEW = `if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('pexpire', KEYS[1], ARGV[2]) else return 0 end`;
const END = `if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end`;

/** Queue a workspace's run. */
export type WakeRun = (tenantId: string) => Promise<void>;

export interface KnowledgeTurn {
    /** End the turn; `again`: the workspace has more to do and goes to the end of the line. */
    end(again: boolean): Promise<void>;
}

/**
 * Take the turn, or stand in line and answer `null`. In line before the turn is
 * asked for: a run that ends in between then finds this workspace there.
 */
export async function takeKnowledgeTurn(tenantId: string, wake: WakeRun): Promise<KnowledgeTurn | null> {
    const redis = getRedis();
    if (!redis) return { end: async (again) => (again ? wake(tenantId) : undefined) };
    await redis.zadd(LINE_KEY, 'NX', Date.now(), tenantId);
    const token = randomUUID();
    if ((await redis.set(TURN_KEY, token, 'PX', TURN_MS, 'NX')) !== 'OK') return null;
    await redis.zrem(LINE_KEY, tenantId);
    const renewal = setInterval(() => {
        redis.call('EVAL', RENEW, 1, TURN_KEY, token, TURN_MS).catch((err: unknown) => {
            logger.warn('the knowledge index turn was not renewed', { component: 'pm-knowledge-index', error: err instanceof Error ? err.name : 'unknown' });
        });
    }, RENEW_MS);
    renewal.unref();
    return {
        end: async (again) => {
            clearInterval(renewal);
            if (again) await redis.zadd(LINE_KEY, 'NX', Date.now(), tenantId);
            await redis.call('EVAL', END, 1, TURN_KEY, token);
            await callNextInLine(wake);
        },
    };
}

/**
 * Queue the run of the first workspace in line, unless a run has the turn: that
 * one calls the next when it ends. Also asked by a run that had nothing to do
 * and took no turn, since it may be the one that was called.
 */
export async function callNextInLine(wake: WakeRun): Promise<void> {
    const redis = getRedis();
    if (!redis || (await redis.exists(TURN_KEY)) === 1) return;
    const [tenantId] = await redis.zpopmin(LINE_KEY);
    if (tenantId) await wake(tenantId);
}
