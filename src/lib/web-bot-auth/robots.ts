/**
 * WEB BOT AUTH — robots.txt, read the way RFC 9309 says a crawler reads it
 * (Phase 2, D-L1-6: robots.txt honoured).
 *
 * Pure: text in, verdict out. Fetching is the caller's, through `botFetch`.
 *
 *   - Groups start at one or more consecutive `user-agent` lines; the rules
 *     that follow belong to every agent the group names.
 *   - The crawler obeys EVERY group whose `user-agent` equals its product
 *     token, compared case-insensitively, merged; only when none does, every
 *     `*` group, merged (RFC 9309 §2.2.1).
 *   - The longest matching rule wins; on a tie between `allow` and
 *     `disallow`, `allow` wins. An empty `disallow:` is no rule. `*` matches
 *     any run of characters and a trailing `$` anchors the end (§2.2.2-3).
 *   - Only the first `ROBOTS_MAX_BYTES` are read (§2.5 asks for at least
 *     500 KiB); the caller stops reading there.
 *   - `crawl-delay` is not in RFC 9309, but sites use it and Cloudflare's
 *     Verified Bots policy asks for it, so it is honoured (D-L1-13): seconds
 *     between two requests to the origin, read from the same groups as the
 *     rules. Two values in those groups: the longer one. A value that is not a
 *     plain number is no delay.
 *
 * Every other line is ignored.
 */

/** RFC 9309 §2.5: a crawler MUST parse at least 500 KiB. */
export const ROBOTS_MAX_BYTES = 500 * 1024;

interface Rule {
    readonly allow: boolean;
    readonly pattern: string;
}

interface Group {
    readonly agents: string[];
    readonly rules: Rule[];
    /** Seconds, one per `crawl-delay` line. */
    readonly crawlDelays: number[];
}

export function parseRobots(text: string): Group[] {
    const groups: Group[] = [];
    let current: Group | null = null;
    let lastWasAgent = false;
    for (const rawLine of text.split(/\r\n|\r|\n/)) {
        const line = rawLine.replace(/#.*$/, '').trim();
        if (!line) continue;
        const colon = line.indexOf(':');
        if (colon <= 0) continue;
        const field = line.slice(0, colon).trim().toLowerCase();
        const value = line.slice(colon + 1).trim();
        if (field === 'user-agent') {
            if (!current || !lastWasAgent) {
                current = { agents: [], rules: [], crawlDelays: [] };
                groups.push(current);
            }
            current.agents.push(value.toLowerCase());
            lastWasAgent = true;
            continue;
        }
        lastWasAgent = false;
        if (!current) continue; // a rule before any user-agent line belongs to no group
        if (field === 'allow' || field === 'disallow') {
            if (value === '') continue; // `disallow:` with no path is no rule
            current.rules.push({ allow: field === 'allow', pattern: value });
        } else if (field === 'crawl-delay' && /^\d+(\.\d+)?$/.test(value)) {
            current.crawlDelays.push(Number(value));
        }
    }
    return groups;
}

/**
 * Percent-encode what RFC 3986 does not allow in a path, so a pattern and a
 * path compare in the same spelling; existing `%XX` escapes are upper-cased.
 */
function normalisePath(p: string): string {
    return p
        .replace(/%[0-9a-fA-F]{2}/g, (m) => m.toUpperCase())
        .replace(/[^A-Za-z0-9\-._~!$&'()*+,;=:@/%?]/g, (c) =>
            Array.from(new TextEncoder().encode(c))
                .map((b) => `%${b.toString(16).toUpperCase().padStart(2, '0')}`)
                .join(''),
        );
}

function patternMatches(pattern: string, path: string): boolean {
    const anchored = pattern.endsWith('$');
    const body = normalisePath(anchored ? pattern.slice(0, -1) : pattern);
    const re = new RegExp(
        `^${body
            .split('*')
            .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
            .join('.*')}${anchored ? '$' : ''}`,
    );
    return re.test(path);
}

/** The groups that bind `token`: every one naming it, or else every `*` group. */
function groupsFor(text: string, token: string): Group[] {
    const groups = parseRobots(text);
    const wanted = token.toLowerCase();
    const named = groups.filter((g) => g.agents.includes(wanted));
    return named.length > 0 ? named : groups.filter((g) => g.agents.includes('*'));
}

/** Milliseconds the origin asks `token` to leave between two requests; 0 when it asks for none. */
export function robotsCrawlDelayMs(text: string | null, token: string): number {
    if (text === null) return 0;
    return groupsFor(text, token).flatMap((g) => g.crawlDelays).reduce((longest, s) => Math.max(longest, s), 0) * 1000;
}

/**
 * May the crawler whose product token is `token` request `path` (path plus
 * query, as sent)? `null` text — no robots.txt, or one that is "unavailable"
 * in RFC 9309's sense — allows everything.
 */
export function robotsAllows(text: string | null, token: string, path: string): boolean {
    if (text === null) return true;
    const target = normalisePath(path || '/');
    let best: Rule | null = null;
    for (const rule of groupsFor(text, token).flatMap((g) => g.rules)) {
        if (!patternMatches(rule.pattern, target)) continue;
        if (
            !best ||
            rule.pattern.length > best.pattern.length ||
            (rule.pattern.length === best.pattern.length && rule.allow && !best.allow)
        ) {
            best = rule;
        }
    }
    return best ? best.allow : true;
}
