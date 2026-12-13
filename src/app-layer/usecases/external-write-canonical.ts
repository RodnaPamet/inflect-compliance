/**
 * The comparison form of a far end's record: recursively key-sorted JSON.
 *
 * Its own module so that the approval path (`external-write-approval.ts`) can
 * compare a record without importing the dispatch pass, whose graph reaches
 * the A2A sender and the MCP tool registry.
 */

/**
 * Recursively key-sorted JSON, so an unchanged record compares equal whatever
 * order the far end serialised it in.
 */
export function canonical(value: unknown): string {
    const walk = (v: unknown): unknown => {
        if (Array.isArray(v)) return v.map(walk);
        // `Object.prototype.toString` rather than `typeof`: a Date, Map or RegExp
        // is `typeof object` with no own entries, and a walker blind to those
        // silently canonicalises them all to `{}` — which would make two
        // different timestamps compare equal.
        if (v === null || typeof v !== 'object') return v;
        if (Object.prototype.toString.call(v) !== '[object Object]') return String(v);
        const o = v as Record<string, unknown>;
        return Object.fromEntries(Object.keys(o).sort().map((k) => [k, walk(o[k])]));
    };
    return JSON.stringify(walk(value));
}
