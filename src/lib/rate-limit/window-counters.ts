/**
 * Bounded in-process window counters for the edge rate limiters.
 *
 * One entry per key, and a key can come from a request nobody has verified yet,
 * so the store is bounded twice: entries whose window has passed are dropped on
 * a caller's turn, and once `maxKeys` live entries are held the least recently
 * used one makes room for the next. There is no timer: a module-scope interval
 * that nothing clears holds the module graph for the life of the process.
 */

export interface WindowVerdict {
    ok: boolean;
    limit: number;
    remaining: number;
    /** Unix-ms timestamp at which the window resets. */
    reset: number;
    /** Seconds until the window resets: 0 when allowed, at least 1 when refused. */
    retryAfter: number;
}

export interface WindowBudget {
    limit: number;
    windowMs: number;
}

export interface WindowCounters {
    /** Count one request against `key` and say whether it fits the budget. */
    hit(key: string, budget: WindowBudget): WindowVerdict;
    /** How many keys are held. */
    size(): number;
    clear(): void;
}

/** Live keys one limiter holds. An entry is a short key and two numbers, so this is a few MB. */
export const MAX_WINDOW_KEYS = 20_000;

/** How often a caller's turn may also sweep. */
const SWEEP_INTERVAL_MS = 10_000;

export function createWindowCounters(maxKeys: number = MAX_WINDOW_KEYS): WindowCounters {
    // Insertion order is use order: every hit re-inserts its key at the end.
    const entries = new Map<string, { count: number; resetAt: number }>();
    let lastSweepAt = 0;

    function sweep(now: number): void {
        if (now - lastSweepAt < SWEEP_INTERVAL_MS) return;
        lastSweepAt = now;
        for (const [key, entry] of entries) {
            if (now > entry.resetAt) entries.delete(key);
        }
    }

    return {
        hit(key, budget) {
            const now = Date.now();
            sweep(now);

            const held = entries.get(key);
            entries.delete(key);
            const entry = held && now <= held.resetAt ? held : { count: 0, resetAt: now + budget.windowMs };
            entry.count += 1;

            while (entries.size >= maxKeys) {
                const oldest = entries.keys().next().value;
                if (oldest === undefined) break;
                entries.delete(oldest);
            }
            entries.set(key, entry);

            const ok = entry.count <= budget.limit;
            return {
                ok,
                limit: budget.limit,
                remaining: Math.max(0, budget.limit - entry.count),
                reset: entry.resetAt,
                retryAfter: ok ? 0 : Math.max(1, Math.ceil((entry.resetAt - now) / 1000)),
            };
        },
        size: () => entries.size,
        clear() {
            entries.clear();
            lastSweepAt = 0;
        },
    };
}

/** No textual IP address is longer; a longer header value is not an address. */
const MAX_ADDRESS_LENGTH = 64;

/** The client address as the proxy reports it, cut to an address's length. */
export function edgeClientIp(headers: { get(name: string): string | null }): string {
    const first = headers.get('x-forwarded-for')?.split(',')[0]?.trim();
    const ip = first || headers.get('x-real-ip')?.trim() || '127.0.0.1';
    return ip.slice(0, MAX_ADDRESS_LENGTH);
}
