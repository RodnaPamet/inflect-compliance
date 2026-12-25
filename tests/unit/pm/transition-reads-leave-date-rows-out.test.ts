/**
 * No figure counts a change of dates (Islestone module 7.0): the transition
 * record keeps a row when an item's dates alone changed (`datesOnly`), and
 * every read of the record leaves it out, a completion or creation by its own
 * predicate, but the one that asks what the dates did (`dueDateMoves`, 7.4a:
 * what slipped in a project). Whether the figures hold still is `tests/integration/pm-date-history.test.ts`;
 * this holds the next read somebody writes, which no history there would know.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';

const FILE = 'src/app-layer/repositories/pm/WorkItemTransitionRepository.ts';
const SOURCE = readFileSync(path.join(process.cwd(), FILE), 'utf8').replace(/^\s*(\/\*\*|\*|\/\/).*$/gm, '');

/** The reads that name neither: each with why a date row changes nothing there. */
const WITHOUT: Readonly<Record<string, string>> = {
    itemIdsEverInCycle: 'an item is in a cycle by a row that put it there, so a date row adds no id',
};

/** The reads that take the date rows because those rows are what they ask for: each with why. None counts work. */
const TAKES: Readonly<Record<string, { reads: number; why: string }>> = {
    dueDateMoves: { reads: 2, why: "a project's slipped items (7.4a): a due date moved alone is the commonest slip, and the date an item ends the window with may stand on such a row" },
};
const named = (method: string) => method in WITHOUT || method in TAKES;

interface Read {
    method: string;
    sql: string;
    alias: string | null;
    leavesOut: boolean;
}

/** Every place that names the table, with the text up to the next one: a read's own predicates stand there. */
function readsOf(source: string): Read[] {
    const method = (at: number) => [...source.slice(0, at).matchAll(/(?:static async|^function) (\w+)/gm)].at(-1)![1]!;
    const places = [...source.matchAll(/"pm"\."WorkItemTransition" (\w+)|\.workItemTransition\.\w+\(/g)];
    return places.map((m, i) => {
        const sql = source.slice(m.index, places[i + 1]?.index ?? source.length);
        const a = m[1] ?? null;
        const leavesOut =
            a === null
                ? /datesOnly: false/.test(sql)
                : sql.includes(`NOT ${a}."datesOnly"`) ||
                  sql.includes(`${a}."stateCategory" = 'DONE' AND ${a}."fromStateCategory" IS DISTINCT FROM 'DONE' AND ${a}."importId" IS NULL`) ||
                  sql.includes(`${a}."fromStateCategory" IS NULL AND ${a}."importId" IS NULL`);
        return { method: method(m.index), sql, alias: a, leavesOut };
    });
}

describe('the reads of the transition record', () => {
    const reads = readsOf(SOURCE);

    it('are found, each by its method', () => {
        expect(reads.length).toBeGreaterThanOrEqual(17);
        expect(new Set(reads.map((r) => r.method)).size).toBeGreaterThanOrEqual(10);
    });

    it('leave out the rows of a change of dates alone, or say why they need not', () => {
        expect(reads.filter((r) => !r.leavesOut && !named(r.method)).map((r) => `${r.method} (${r.alias ?? 'Prisma'})`)).toEqual([]);
    });

    it('that need not are still there and still name no such row', () => {
        for (const method of Object.keys(WITHOUT)) expect(reads.filter((r) => r.method === method).map((r) => r.leavesOut)).toEqual([false]);
    });

    it('that ask for those rows leave none out, and nothing else of theirs reads the record', () => {
        for (const [method, { reads: n }] of Object.entries(TAKES)) expect(reads.filter((r) => r.method === method).map((r) => r.leavesOut)).toEqual(Array(n).fill(false));
    });

    it('a read without the predicate is caught', () => {
        const bad = SOURCE.replace('AND NOT f."datesOnly"', '');
        expect(bad).not.toBe(SOURCE);
        expect(readsOf(bad).filter((r) => !r.leavesOut && !named(r.method))).toHaveLength(1);
    });
});
