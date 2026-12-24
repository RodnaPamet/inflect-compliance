/**
 * WEB BOT AUTH — the pace a site asks for (`Crawl-delay`, D-L1-13).
 *
 * One entry per origin that asked for a delay: when its next request may
 * leave. Kept for the process, not for one grade, because two organisations
 * may monitor one vendor and the sweep grades it once for each, back to back.
 *
 * An entry is worth keeping only until its time has passed, so every write
 * drops the ones that have. No timer, and no more entries than origins asked
 * within the longest delay honoured.
 */

/** The longest delay honoured. A site that asks for more is not requested further. */
export const MAX_CRAWL_DELAY_MS = 30_000;

export class CrawlPace {
    private readonly nextAt = new Map<string, number>();

    /**
     * Take the origin's next turn: how long to wait before the request, or
     * null when that is more than `budgetMs`, and then nothing is taken. The
     * turn after it starts `delayMs` later, so two grades running at once do
     * not take the same one.
     */
    take(origin: string, delayMs: number, budgetMs: number, now: number = Date.now()): number | null {
        const at = Math.max(now, this.nextAt.get(origin) ?? 0);
        if (at - now > budgetMs) return null;
        this.hold(origin, delayMs, now, at);
        return at - now;
    }

    /** The next request to `origin` waits `delayMs` from `from`. */
    hold(origin: string, delayMs: number, now: number = Date.now(), from: number = now): void {
        if (delayMs <= 0) return;
        for (const [key, at] of this.nextAt) if (at <= now) this.nextAt.delete(key);
        this.nextAt.set(origin, from + delayMs);
    }

    /** Origins held right now. For tests. */
    get size(): number {
        return this.nextAt.size;
    }
}
