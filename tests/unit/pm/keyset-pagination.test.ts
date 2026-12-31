/**
 * The PM lists' cursors: a page boundary neither skips nor repeats a row, nulls
 * sort last in both directions, and a cursor that is not one of ours is refused
 * rather than read as the first page.
 */
import {
    buildKeysetWhere,
    buildSortWhere,
    clampLimit,
    computeKeysetPage,
    computeSortPage,
    decodeCursor,
    decodeSortCursor,
    DEFAULT_LIMIT,
    encodeCursor,
    encodeSortCursor,
    InvalidCursorError,
    keysetOrderBy,
    MAX_LIMIT,
    sortOrderBy,
    sortValuesOf,
    type KeysetOrder,
    type SortSpec,
} from '@/lib/pm/pagination';

const BY_SORT_KEY: KeysetOrder = { column: 'sortKey', direction: 'asc', kind: 'string' };
const BY_UPDATED: KeysetOrder = { column: 'updatedAt', direction: 'desc', kind: 'date' };
const DAY = '2026-03-01T00:00:00.000Z';

/** Any value as a cursor's bytes. */
const raw = (value: unknown) => Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');

describe('a page size', () => {
    it.each([
        [undefined, DEFAULT_LIMIT],
        [null, DEFAULT_LIMIT],
        [Number.NaN, DEFAULT_LIMIT],
        [0, 1],
        [-5, 1],
        [7.9, 7],
        [MAX_LIMIT + 1, MAX_LIMIT],
    ])('of %p is read as %p', (asked, given) => {
        expect(clampLimit(asked)).toBe(given);
    });
});

describe('a one-column cursor', () => {
    it('comes back as it was written', () => {
        expect(decodeCursor(encodeCursor({ k: 'а|1', id: 'wi_1' }), BY_SORT_KEY)).toEqual({ k: 'а|1', id: 'wi_1' });
        expect(decodeCursor(encodeCursor({ k: DAY, id: 'wi_1' }), BY_UPDATED)).toEqual({ k: DAY, id: 'wi_1' });
    });

    it.each([
        ['bytes that are not JSON', 'not json', BY_SORT_KEY],
        ['a JSON null', raw(null), BY_SORT_KEY],
        ['a JSON number', raw(5), BY_SORT_KEY],
        ['a key that is no string', raw({ k: 1, id: 'a' }), BY_SORT_KEY],
        ['an id that is no string', raw({ k: 'a', id: 1 }), BY_SORT_KEY],
        ['an empty id', raw({ k: 'a', id: '' }), BY_SORT_KEY],
        ['an id past 64 characters', raw({ k: 'a', id: 'x'.repeat(65) }), BY_SORT_KEY],
        ['a key past 512 characters', raw({ k: 'x'.repeat(513), id: 'a' }), BY_SORT_KEY],
        ['a date that is no date', raw({ k: 'soon', id: 'a' }), BY_UPDATED],
    ])('refuses %s', (_what, cursor, order) => {
        expect(() => decodeCursor(cursor, order)).toThrow(InvalidCursorError);
    });

    it('asks for the rows after it, by the column and then the id, in the direction of the order', () => {
        expect(buildKeysetWhere(BY_SORT_KEY, { k: 'm', id: 'wi_1' })).toEqual({ OR: [{ sortKey: { gt: 'm' } }, { sortKey: 'm', id: { gt: 'wi_1' } }] });
        const at = new Date(DAY);
        expect(buildKeysetWhere(BY_UPDATED, { k: DAY, id: 'wi_1' })).toEqual({ OR: [{ updatedAt: { lt: at } }, { updatedAt: at, id: { lt: 'wi_1' } }] });
        expect(keysetOrderBy(BY_UPDATED)).toEqual([{ updatedAt: 'desc' }, { id: 'desc' }]);
    });

    it('names the last row kept, and is absent on the last page', () => {
        const rows = [1, 2, 3].map((n) => ({ id: `wi_${n}`, sortKey: n, updatedAt: new Date(`2026-03-0${n}T00:00:00.000Z`) }));
        const first = computeKeysetPage(rows, 2, BY_UPDATED);
        expect(first.items.map((r) => r.id)).toEqual(['wi_1', 'wi_2']);
        expect(first.pageInfo.hasNextPage).toBe(true);
        expect(decodeCursor(first.pageInfo.nextCursor!, BY_UPDATED)).toEqual({ k: '2026-03-02T00:00:00.000Z', id: 'wi_2' });
        expect(decodeCursor(computeKeysetPage(rows, 2, BY_SORT_KEY).pageInfo.nextCursor!, BY_SORT_KEY)).toEqual({ k: '2', id: 'wi_2' });
        expect(computeKeysetPage(rows, 3, BY_UPDATED)).toEqual({ items: rows, pageInfo: { hasNextPage: false } });
        expect(computeKeysetPage([], 3, BY_UPDATED)).toEqual({ items: [], pageInfo: { hasNextPage: false } });
    });
});

/** Due date (may be missing), then the project's prefix, then a number that may be missing. */
const SPEC: SortSpec = {
    columns: [
        { path: ['dueDate'], direction: 'asc', kind: 'date', nullable: true },
        { path: ['project', 'keyPrefix'], direction: 'desc', kind: 'string' },
        { path: ['estimate'], direction: 'desc', kind: 'number', nullable: true },
    ],
};
const ONE_NUMBER: SortSpec = { columns: [{ path: ['estimate'], direction: 'asc', kind: 'number' }] };

describe('a cursor over several columns', () => {
    it('comes back as it was written, a missing value included', () => {
        const cursor = { v: [null, 'WEB', 3], id: 'wi_1' };
        expect(decodeSortCursor(encodeSortCursor(cursor), SPEC)).toEqual(cursor);
        expect(decodeSortCursor(encodeSortCursor({ v: [DAY, 'WEB', null], id: 'wi_1' }), SPEC).v).toEqual([DAY, 'WEB', null]);
    });

    it.each([
        ['bytes that are not JSON', 'not json'],
        ['a JSON null', raw(null)],
        ['a JSON string', raw('x')],
        ['no id', raw({ v: [DAY, 'WEB', 3] })],
        ['an empty id', raw({ v: [DAY, 'WEB', 3], id: '' })],
        ['an id past 64 characters', raw({ v: [DAY, 'WEB', 3], id: 'x'.repeat(65) })],
        ['values that are no list', raw({ v: 'WEB', id: 'a' })],
        ["another sort's number of values", raw({ v: [DAY, 'WEB'], id: 'a' })],
        ['a missing value of a column that has none', raw({ v: [DAY, null, 3], id: 'a' })],
        ['a number column given text', raw({ v: [DAY, 'WEB', '3'], id: 'a' })],
        ['a text column given a number', raw({ v: [DAY, 5, 3], id: 'a' })],
        ['a value past 512 characters', raw({ v: [DAY, 'x'.repeat(513), 3], id: 'a' })],
        ['a date that is no date', raw({ v: ['soon', 'WEB', 3], id: 'a' })],
    ])('refuses %s', (_what, cursor) => {
        expect(() => decodeSortCursor(cursor, SPEC)).toThrow(InvalidCursorError);
    });

    it('refuses a number too large to be one', () => {
        const overflow = Buffer.from('{"v":[1e999],"id":"a"}', 'utf8').toString('base64url');
        expect(() => decodeSortCursor(overflow, ONE_NUMBER)).toThrow(InvalidCursorError);
    });

    it('asks for the rows after it column by column, every missing value counting as after a present one', () => {
        const at = new Date(DAY);
        const due = { dueDate: at };
        const prefix = { project: { keyPrefix: 'WEB' } };
        expect(buildSortWhere(SPEC, { v: [DAY, 'WEB', 3], id: 'wi_1' })).toEqual({
            OR: [
                { AND: [{ OR: [{ dueDate: { gt: at } }, { dueDate: null }] }] },
                { AND: [due, { project: { keyPrefix: { lt: 'WEB' } } }] },
                { AND: [due, prefix, { OR: [{ estimate: { lt: 3 } }, { estimate: null }] }] },
                { AND: [due, prefix, { estimate: 3 }, { id: { lt: 'wi_1' } }] },
            ],
        });
    });

    it('continues among the missing values after a missing one', () => {
        expect(buildSortWhere(SPEC, { v: [null, 'WEB', null], id: 'wi_1' })).toEqual({
            OR: [
                { AND: [{ dueDate: null }, { project: { keyPrefix: { lt: 'WEB' } } }] },
                { AND: [{ dueDate: null }, { project: { keyPrefix: 'WEB' } }, { estimate: null }, { id: { lt: 'wi_1' } }] },
            ],
        });
        // A value the cursor does not carry is a missing one.
        expect(buildSortWhere(ONE_NUMBER, { v: [], id: 'wi_1' })).toEqual({ OR: [{ AND: [{ estimate: null }, { id: { gt: 'wi_1' } }] }] });
    });

    it('orders by the id alone, ascending, when the sort names no column', () => {
        expect(buildSortWhere({ columns: [] }, { v: [], id: 'wi_1' })).toEqual({ OR: [{ AND: [{ id: { gt: 'wi_1' } }] }] });
        expect(sortOrderBy({ columns: [] })).toEqual([{ id: 'asc' }]);
    });

    it('sorts missing values last in both directions, and the id in the last column’s direction', () => {
        expect(sortOrderBy(SPEC)).toEqual([
            { dueDate: { sort: 'asc', nulls: 'last' } },
            { project: { keyPrefix: 'desc' } },
            { estimate: { sort: 'desc', nulls: 'last' } },
            { id: 'desc' },
        ]);
    });

    it("reads a row's values along each path, a missing step on the way being a missing value", () => {
        expect(sortValuesOf(SPEC, { dueDate: new Date(DAY), project: { keyPrefix: 'WEB' }, estimate: '2.5' })).toEqual([DAY, 'WEB', 2.5]);
        expect(sortValuesOf(SPEC, { dueDate: null, project: null })).toEqual([null, null, null]);
        expect(sortValuesOf({ columns: [{ path: ['number'], direction: 'asc', kind: 'string' }] }, { number: 7 })).toEqual(['7']);
    });

    it('names the last row kept, and is absent on the last page', () => {
        const rows = [1, 2, 3].map((n) => ({ id: `wi_${n}`, estimate: n }));
        const page = computeSortPage(rows, 2, ONE_NUMBER);
        expect(page.items).toEqual(rows.slice(0, 2));
        expect(page.pageInfo.hasNextPage).toBe(true);
        expect(decodeSortCursor(page.pageInfo.nextCursor!, ONE_NUMBER)).toEqual({ v: [2], id: 'wi_2' });
        expect(computeSortPage(rows, 3, ONE_NUMBER)).toEqual({ items: rows, pageInfo: { hasNextPage: false } });
        expect(computeSortPage([], 3, ONE_NUMBER)).toEqual({ items: [], pageInfo: { hasNextPage: false } });
    });
});
