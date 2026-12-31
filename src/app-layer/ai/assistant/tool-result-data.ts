/**
 * A read tool's result as data, and what one turn's reads returned.
 *
 * Only a result the funnel returned and the content guard let through is noted
 * (`tools.ts` calls `note` after `run` resolves), and only for the length of
 * one turn: nothing here is stored or sent anywhere by itself.
 *
 * @module ai/assistant/tool-result-data
 */
import { provenanceContentBlock } from '@/lib/agentic/content-provenance';

/** The funnel's text without the provenance label it ends with (`runReadTool`), or null where it is no data. */
export function dataOfToolResult(tool: string, raw: string): unknown {
    const label = `\n${provenanceContentBlock(tool).text}`;
    try {
        return JSON.parse(raw.endsWith(label) ? raw.slice(0, -label.length) : raw);
    } catch {
        return null;
    }
}

/** One read of this turn. */
export interface TurnResult {
    readonly tool: string;
    readonly args: Readonly<Record<string, unknown>>;
    readonly data: unknown;
    /** Whether the workspace has more of these than the read returned, or may have. */
    readonly mayBeMore: boolean;
    /** Whether the read was narrowed by anything but its length. */
    readonly filtered: boolean;
}

/** What `mayBeMore` asks of a tool's own words: how many it returns when not told. */
export interface ReadToolShape {
    readonly name: string;
    readonly description: string;
    readonly inputSchema: unknown;
}

/** The arguments that say how much to return and from where, not which records. */
const PAGING_ARGS: ReadonlySet<string> = new Set(['limit', 'cursor', 'take', 'offset']);

const DEFAULT_LIMIT = /\bdefault\b\D{0,4}(\d{1,4})/i;

/** How many a tool returns when no `limit` is given, by its own description; `null` where it says none. */
export function defaultLimitOf(tool: ReadToolShape): number | null {
    const limit = (tool.inputSchema as { properties?: Record<string, { description?: unknown }> } | null)?.properties?.limit;
    if (limit === undefined) return null;
    const said = [typeof limit.description === 'string' ? limit.description : '', tool.description];
    for (const text of said) {
        const found = DEFAULT_LIMIT.exec(text);
        if (found !== null) return Number(found[1]);
    }
    return null;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The longest list a result holds: a tool that returns several lists has cut the one that is full. */
function longestList(data: unknown): number {
    if (Array.isArray(data)) return data.length;
    if (!isRecord(data)) return 0;
    return Math.max(0, ...Object.values(data).map((v) => (Array.isArray(v) ? v.length : 0)));
}

/**
 * Whether there may be more than the result holds. A tool that says so is
 * believed. Otherwise a list as long as its limit may have been cut there, and
 * a tool with a limit nobody can read is taken to have cut it: a figure called
 * partial that was whole costs a sentence, and one called whole that was not
 * is a wrong count.
 */
export function mayHaveMore(tool: ReadToolShape, args: Readonly<Record<string, unknown>>, data: unknown): boolean {
    if (args.cursor !== undefined || args.offset !== undefined) return true;
    const page = isRecord(data) ? [data, data.pageInfo].filter(isRecord) : [];
    if (page.some((p) => p.truncated === true || p.hasMore === true || p.hasNextPage === true)) return true;
    if (page.some((p) => typeof p.nextCursor === 'string' && p.nextCursor !== '')) return true;
    if (page.some((p) => p.nextCursor === null || p.truncated === false || p.hasMore === false || p.hasNextPage === false)) return false;
    const takesLimit = isRecord((tool.inputSchema as { properties?: unknown } | null)?.properties)
        && 'limit' in (tool.inputSchema as { properties: Record<string, unknown> }).properties;
    if (!takesLimit) return false;
    const limit = typeof args.limit === 'number' ? args.limit : defaultLimitOf(tool);
    return limit === null || longestList(data) >= limit;
}

export interface TurnResults {
    note(tool: ReadToolShape, args: unknown, raw: string): void;
    all(): readonly TurnResult[];
}

export function turnResults(): TurnResults {
    const results: TurnResult[] = [];
    return {
        note(tool, given, raw) {
            const args = isRecord(given) ? given : {};
            const data = dataOfToolResult(tool.name, raw);
            results.push({
                tool: tool.name,
                args,
                data,
                mayBeMore: mayHaveMore(tool, args, data),
                filtered: Object.entries(args).some(([name, value]) => !PAGING_ARGS.has(name) && value !== undefined && value !== null && value !== ''),
            });
        },
        all: () => results,
    };
}
