/**
 * The Slack events taken in the last two hours, by their id (Islestone module
 * A38b; Islestone's `firstDelivery`, sub-phase 5.4a, same licensor). Slack
 * delivers an event again for about an hour when it had no answer in three
 * seconds, and a captured request verifies again for five minutes. Remembered
 * only once its job is queued, so a delivery that failed is taken when Slack
 * repeats it. Without Redis nothing is remembered: the job's id, and each job
 * changing nothing the second time, still hold. Server-only.
 */
import { getRedis } from '@/lib/redis';

const REMEMBER_MS = 2 * 60 * 60 * 1000;
const key = (eventId: string) => `pm-chat-event:${eventId}`;

async function within<T>(work: Promise<T>, otherwise: T): Promise<T> {
    try {
        return await Promise.race([work, new Promise<T>((resolve) => setTimeout(() => resolve(otherwise), 1000).unref())]);
    } catch {
        return otherwise;
    }
}

export async function wasSlackEventSeen(eventId: string): Promise<boolean> {
    const redis = getRedis();
    return redis ? (await within(redis.exists(key(eventId)), 0)) === 1 : false;
}

export async function rememberSlackEvent(eventId: string): Promise<void> {
    const redis = getRedis();
    if (redis) await within<unknown>(redis.set(key(eventId), '1', 'PX', REMEMBER_MS), null);
}
