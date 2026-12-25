/**
 * The PM module's keyset pagination (Islestone module A2; Islestone's
 * `tests/unit/pagination.test.ts` and `pagination-sorts.test.ts`, same licensor):
 * a limit is clamped, a cursor over one column or several continues after the row
 * it names with `id` breaking ties, and a cursor that does not fit its order is
 * refused, never read as the first page.
 *
 * Paging is driven over random rows with tied and empty values: page by page it
 * gives exactly the whole order, no row twice and none left out, empty values last
 * in both directions. The `where` and `orderBy` the module builds are evaluated
 * here by a small interpreter of the shapes it emits, so the test reads what
 * Prisma is sent. The named sorts are `list-sorts.test.ts`.
 */
import fc from 'fast-check';

import {
    DEFAULT_LIMIT,
    InvalidCursorError,
    MAX_LIMIT,
    buildKeysetWhere,
    buildSortWhere,
    clampLimit,
    computeKeysetPage,
    computeSortPage,
    decodeCursor,
    decodeSortCursor,
    encodeCursor,
    encodeSortCursor,
    keysetOrderBy,
    sortOrderBy,
    type KeysetOrder,
    type SortSpec,
} from '@/lib/pm/pagination';

const BY_KEY: KeysetOrder = { column: 'sortKey', direction: 'asc', kind: 'string' };
const BY_UPDATED: KeysetOrder = { column: 'updatedAt', direction: 'desc', kind: 'date' };

describe('clampLimit', () => {
    it.each([
        [undefined, DEFAULT_LIMIT],
        [null, DEFAULT_LIMIT],
        [Number.NaN, DEFAULT_LIMIT],
        [0, 1],
        [-5, 1],
        [7, 7],
        [MAX_LIMIT + 50, MAX_LIMIT],
        [3.7, 3],
    ])('clampLimit(%p) = %p', (input, expected) => {
        expect(clampLimit(input as number | null | undefined)).toBe(expected);
    });
});

describe('cursors', () => {
    it('round-trip', () => {
        fc.assert(
            fc.property(fc.string({ maxLength: 100 }), fc.string({ minLength: 1, maxLength: 40 }), (k, id) => {
                expect(decodeCursor(encodeCursor({ k, id }), BY_KEY)).toEqual({ k, id });
            }),
        );
    });

    it('a forged cursor is refused, never read as the first page', () => {
        for (const bad of ['', 'not-base64!!', Buffer.from('{"k":1}').toString('base64url'), Buffer.from('[]').toString('base64url')]) {
            expect(() => decodeCursor(bad, BY_KEY)).toThrow(InvalidCursorError);
        }
        expect(() => decodeCursor(encodeCursor({ k: 'not a date', id: 'x' }), BY_UPDATED)).toThrow(InvalidCursorError);
        expect(() => decodeCursor(encodeCursor({ k: 'x'.repeat(513), id: 'x' }), BY_KEY)).toThrow(InvalidCursorError);
        expect(() => decodeCursor(encodeCursor({ k: 'x', id: 'y'.repeat(65) }), BY_KEY)).toThrow(InvalidCursorError);
    });

    it('the keyset where breaks a tie on the key by id, ascending and descending', () => {
        expect(buildKeysetWhere(BY_KEY, { k: 'V', id: 'c1' })).toEqual({
            OR: [{ sortKey: { gt: 'V' } }, { sortKey: 'V', id: { gt: 'c1' } }],
        });
        const at = '2030-01-01T00:00:00.000Z';
        expect(buildKeysetWhere(BY_UPDATED, { k: at, id: 'c1' })).toEqual({
            OR: [{ updatedAt: { lt: new Date(at) } }, { updatedAt: new Date(at), id: { lt: 'c1' } }],
        });
        expect(keysetOrderBy(BY_KEY)).toEqual([{ sortKey: 'asc' }, { id: 'asc' }]);
    });

    it('paging an in-memory list with the same rule visits every row once, ties included', () => {
        fc.assert(
            fc.property(fc.array(fc.constantFrom('a', 'b', 'c'), { maxLength: 40 }), fc.integer({ min: 1, max: 7 }), (keys, limit) => {
                const rows = keys.map((k, i) => ({ id: `id${String(i).padStart(3, '0')}`, sortKey: k }));
                const sorted = [...rows].sort((x, y) => (x.sortKey < y.sortKey ? -1 : x.sortKey > y.sortKey ? 1 : x.id < y.id ? -1 : 1));
                const seen: string[] = [];
                let cursor: string | undefined;
                for (let guard = 0; guard < 100; guard++) {
                    const c = cursor ? decodeCursor(cursor, BY_KEY) : undefined;
                    const after = c ? sorted.filter((r) => r.sortKey > c.k || (r.sortKey === c.k && r.id > c.id)) : sorted;
                    const page = computeKeysetPage(after.slice(0, limit + 1), limit, BY_KEY);
                    seen.push(...page.items.map((r) => r.id));
                    cursor = page.pageInfo.nextCursor;
                    if (!page.pageInfo.hasNextPage) break;
                }
                expect(seen).toEqual(sorted.map((r) => r.id));
            }),
        );
    });
});

// ─── Several columns ──────────────────────────────────────────────────────

type Row = { id: string; a: number | null; b: string; project: { keyPrefix: string } };

function get(row: Record<string, unknown>, key: string): unknown {
    return row[key];
}

/** Evaluate the where shapes `buildSortWhere` emits. */
function matches(row: Record<string, unknown>, where: Record<string, unknown>): boolean {
    return Object.entries(where).every(([key, cond]) => {
        if (key === 'OR') return (cond as Record<string, unknown>[]).some((w) => matches(row, w));
        if (key === 'AND') return (cond as Record<string, unknown>[]).every((w) => matches(row, w));
        const value = get(row, key);
        if (cond === null) return value === null || value === undefined;
        if (typeof cond === 'object' && !Array.isArray(cond)) {
            const c = cond as Record<string, unknown>;
            if ('gt' in c) return value !== null && value !== undefined && (value as number) > (c.gt as number);
            if ('lt' in c) return value !== null && value !== undefined && (value as number) < (c.lt as number);
            return matches(value as Record<string, unknown>, c);
        }
        return value === cond;
    });
}

function comparator(order: Array<Record<string, unknown>>) {
    return (x: Record<string, unknown>, y: Record<string, unknown>): number => {
        for (const term of order) {
            let [key, spec] = Object.entries(term)[0]!;
            let vx = get(x, key);
            let vy = get(y, key);
            while (spec && typeof spec === 'object' && !('sort' in (spec as object))) {
                [key, spec] = Object.entries(spec as Record<string, unknown>)[0]!;
                vx = get(vx as Record<string, unknown>, key);
                vy = get(vy as Record<string, unknown>, key);
            }
            const dir = typeof spec === 'string' ? spec : (spec as { sort: string }).sort;
            if (vx === vy) continue;
            if (vx === null) return 1;
            if (vy === null) return -1;
            const c = (vx as number) < (vy as number) ? -1 : 1;
            return dir === 'asc' ? c : -c;
        }
        return 0;
    };
}

function pageAll(rows: Row[], spec: SortSpec, limit: number): string[] {
    const order = sortOrderBy(spec);
    const sorted = [...rows].sort(comparator(order) as (a: Row, b: Row) => number);
    const out: string[] = [];
    let cursor: string | undefined;
    for (let guard = 0; guard < 500; guard += 1) {
        const candidates = cursor ? sorted.filter((r) => matches(r as unknown as Record<string, unknown>, buildSortWhere(spec, decodeSortCursor(cursor!, spec)))) : sorted;
        const page = computeSortPage(candidates.slice(0, limit + 1), limit, spec);
        out.push(...page.items.map((r) => r.id));
        if (!page.pageInfo.hasNextPage) break;
        cursor = page.pageInfo.nextCursor;
    }
    return out;
}

const rowsArb = fc
    .uniqueArray(fc.integer({ min: 0, max: 9999 }), { minLength: 0, maxLength: 30 })
    .chain((idNums) =>
        fc.tuple(
            ...idNums.map((n) =>
                fc.record({
                    id: fc.constant(`id${String(n).padStart(4, '0')}`),
                    a: fc.option(fc.integer({ min: 0, max: 3 }), { nil: null }),
                    b: fc.constantFrom('x', 'y'),
                    project: fc.record({ keyPrefix: fc.constantFrom('AAA', 'BBB') }),
                }),
            ),
        ),
    );

describe('multi-column keyset', () => {
    it.each(['asc', 'desc'] as const)('a nullable column, %s: pages concatenate to the full order, nulls last', (direction) => {
        const spec: SortSpec = { columns: [{ path: ['a'], direction, kind: 'number', nullable: true }] };
        fc.assert(
            fc.property(rowsArb, fc.integer({ min: 1, max: 5 }), (rows, limit) => {
                const full = [...(rows as Row[])].sort(comparator(sortOrderBy(spec)) as (a: Row, b: Row) => number).map((r) => r.id);
                const paged = pageAll(rows as Row[], spec, limit);
                expect(paged).toEqual(full);
                const firstNull = full.findIndex((id) => (rows as Row[]).find((r) => r.id === id)!.a === null);
                if (firstNull >= 0) expect(full.slice(firstNull).every((id) => (rows as Row[]).find((r) => r.id === id)!.a === null)).toBe(true);
            }),
            { numRuns: 150 },
        );
    });

    it('two columns, one through a relation (the key sort)', () => {
        const spec: SortSpec = {
            columns: [
                { path: ['project', 'keyPrefix'], direction: 'desc', kind: 'string' },
                { path: ['b'], direction: 'desc', kind: 'string' },
            ],
        };
        fc.assert(
            fc.property(rowsArb, fc.integer({ min: 1, max: 4 }), (rows, limit) => {
                const full = [...(rows as Row[])].sort(comparator(sortOrderBy(spec)) as (a: Row, b: Row) => number).map((r) => r.id);
                expect(pageAll(rows as Row[], spec, limit)).toEqual(full);
            }),
            { numRuns: 100 },
        );
    });

    it('a date column: pages concatenate to the full order, its cursor carrying the time', () => {
        const spec: SortSpec = { columns: [{ path: ['at'], direction: 'desc', kind: 'date', nullable: true }] };
        const day = (n: number) => new Date(Date.UTC(2030, 0, n));
        const rows = [
            { id: 'a', at: day(1) },
            { id: 'b', at: day(3) },
            { id: 'c', at: null },
            { id: 'd', at: day(3) },
        ];
        const first = computeSortPage(rows.slice(0, 3), 2, spec);
        expect(decodeSortCursor(first.pageInfo.nextCursor!, spec)).toEqual({ v: ['2030-01-03T00:00:00.000Z'], id: 'b' });
        expect(buildSortWhere(spec, { v: ['2030-01-03T00:00:00.000Z'], id: 'b' })).toEqual({
            OR: [{ AND: [{ OR: [{ at: { lt: day(3) } }, { at: null }] }] }, { AND: [{ at: day(3) }, { id: { lt: 'b' } }] }],
        });
        // After an empty value only the other empty ones are left.
        expect(buildSortWhere(spec, { v: [null], id: 'c' })).toEqual({ OR: [{ AND: [{ at: null }, { id: { lt: 'c' } }] }] });
    });

    it('a page that is not full, or holds nothing, has no next one', () => {
        const spec: SortSpec = { columns: [{ path: ['b'], direction: 'asc', kind: 'string' }] };
        expect(computeSortPage([], 5, spec)).toEqual({ items: [], pageInfo: { hasNextPage: false } });
        expect(computeSortPage([{ id: 'x', b: 'y' }], 1, spec)).toEqual({ items: [{ id: 'x', b: 'y' }], pageInfo: { hasNextPage: false } });
        expect(computeKeysetPage([], 5, BY_KEY)).toEqual({ items: [], pageInfo: { hasNextPage: false } });
    });

    it('a row with no such relation counts as empty', () => {
        const spec: SortSpec = { columns: [{ path: ['project', 'keyPrefix'], direction: 'asc', kind: 'string', nullable: true }] };
        const page = computeSortPage([{ id: 'x', project: null }, { id: 'y', project: null }], 1, spec);
        expect(decodeSortCursor(page.pageInfo.nextCursor!, spec)).toEqual({ v: [null], id: 'x' });
    });

    describe('a cursor that does not fit its order is refused', () => {
        const DUE: SortSpec = { columns: [{ path: ['dueDate'], direction: 'asc', kind: 'date', nullable: true }] };
        const RANK: SortSpec = { columns: [{ path: ['priorityRank'], direction: 'asc', kind: 'number' }] };
        const packed = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');

        it.each<[string, string, SortSpec]>([
            ['text that is not a cursor', 'garbage', DUE],
            ['a cursor that is no object', packed(7), DUE],
            ['no id', packed({ v: [null] }), DUE],
            ['an empty id', packed({ v: [null], id: '' }), DUE],
            ['an id longer than any', packed({ v: [null], id: 'x'.repeat(65) }), DUE],
            ['no values', packed({ id: 'a' }), DUE],
            ["another sort's number of values", packed({ v: ['x', 'y'], id: 'a' }), DUE],
            ['a date that is none', packed({ v: ['not a date'], id: 'a' }), DUE],
            ['a number for a date', packed({ v: [3], id: 'a' }), DUE],
            ['a value longer than any', packed({ v: ['x'.repeat(513)], id: 'a' }), DUE],
            ['an empty value in a column that holds none', packed({ v: [null], id: 'a' }), RANK],
            ['text for a number', packed({ v: ['3'], id: 'a' }), RANK],
        ])('%s', (_what, cursor, spec) => {
            expect(() => decodeSortCursor(cursor, spec)).toThrow(InvalidCursorError);
        });

        it('and one that fits is read', () => {
            expect(decodeSortCursor(encodeSortCursor({ v: [null], id: 'a' }), DUE)).toEqual({ v: [null], id: 'a' });
            expect(decodeSortCursor(encodeSortCursor({ v: [2], id: 'a' }), RANK)).toEqual({ v: [2], id: 'a' });
        });
    });
});
