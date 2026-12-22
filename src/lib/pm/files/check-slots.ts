/**
 * At most `FILE_CHECK_CONCURRENCY` file checks at once in one process
 * (Islestone module A31a). Islestone gives its check a queue of its own with
 * that concurrency; every job here shares one worker, so the bound is kept in
 * the process: a check past it waits its turn and holds nothing in memory while
 * it does.
 */
import { FILE_CHECK_CONCURRENCY } from './config';

let running = 0;
const waiting: Array<() => void> = [];

export async function fileCheckSlot<T>(run: () => Promise<T>): Promise<T> {
    if (running >= FILE_CHECK_CONCURRENCY) await new Promise<void>((resolve) => waiting.push(resolve));
    else running += 1;
    try {
        return await run();
    } finally {
        // A waiting check takes this one's slot; the count stays as it is.
        const next = waiting.shift();
        if (next) next();
        else running -= 1;
    }
}
