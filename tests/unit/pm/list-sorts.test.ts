/**
 * The PM work-item list's sorts and field filters (Islestone module A5b):
 * each named sort's columns and default direction, the field sort's value
 * columns, each field condition's relation filter, the query's `cf.<fieldId>`
 * split and the orders a saved view stores. Behaviour against the database is
 * `tests/integration/pm-list-sorts.test.ts`.
 */
import { customFieldValueSortSpec, customFieldWhere, listSortSpec } from '@/app-layer/repositories/pm/WorkItemRepository';
import { splitListQuery, WorkItemQuerySchema } from '@/app-layer/schemas/pm/work-item.schemas';
import { resolveListCustomFields } from '@/app-layer/usecases/pm/list-custom-fields';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { DEFAULT_SORT_DIRECTION, isListOrder, isListSort, LIST_SORTS } from '@/lib/pm/work-items/list-sorts';
import { PmSavedViewConfigSchema } from '@/lib/pm/work-items/saved-view';

const ctx = { tenantId: 't1' };

describe('listSortSpec', () => {
    it('reads each named sort in its default direction', () => {
        for (const sort of LIST_SORTS) {
            const spec = listSortSpec(sort);
            for (const col of spec.columns) expect(col.direction).toBe(DEFAULT_SORT_DIRECTION[sort]);
        }
        expect(DEFAULT_SORT_DIRECTION).toMatchObject({ manual: 'asc', updated: 'desc', created: 'desc', due: 'asc', priority: 'asc', key: 'asc' });
    });

    it('names the columns each sort reads; only the due date is nullable', () => {
        expect(listSortSpec('manual').columns).toEqual([{ path: ['sortKey'], direction: 'asc', kind: 'string', nullable: false }]);
        expect(listSortSpec('created').columns[0]).toMatchObject({ path: ['createdAt'], kind: 'date', nullable: false });
        expect(listSortSpec('due').columns[0]).toMatchObject({ path: ['dueDate'], kind: 'date', nullable: true });
        expect(listSortSpec('priority').columns[0]).toMatchObject({ path: ['priorityRank'], kind: 'number', nullable: false });
        expect(listSortSpec('key').columns.map((c) => c.path)).toEqual([['project', 'keyPrefix'], ['number']]);
    });

    it('takes a direction, except for the manual order', () => {
        expect(listSortSpec('due', 'desc').columns[0]!.direction).toBe('desc');
        expect(listSortSpec('key', 'desc').columns.every((c) => c.direction === 'desc')).toBe(true);
        expect(listSortSpec('manual', 'desc').columns[0]!.direction).toBe('asc');
    });
});

describe('customFieldValueSortSpec', () => {
    it('sorts a value by its own column, a select by its option order and a checkbox by its constant type', () => {
        expect(customFieldValueSortSpec('TEXT', 'asc').columns[0]).toMatchObject({ path: ['textValue'], kind: 'string' });
        expect(customFieldValueSortSpec('NUMBER', 'desc').columns[0]).toMatchObject({ path: ['numberValue'], direction: 'desc' });
        expect(customFieldValueSortSpec('DATE', 'asc').columns[0]).toMatchObject({ path: ['dateValue'], kind: 'date' });
        expect(customFieldValueSortSpec('SELECT', 'asc').columns[0]).toMatchObject({ path: ['option', 'sortKey'] });
        expect(customFieldValueSortSpec('CHECKBOX', 'asc').columns[0]).toMatchObject({ path: ['fieldType'] });
    });
});

describe('customFieldWhere', () => {
    const base = { tenantId: 't1', fieldId: 'f1' };
    const field = (type: Parameters<typeof customFieldWhere>[1]['type']) => ({ id: 'f1', type });

    it('reads empty, an unchecked box and every "or empty" as no value row', () => {
        expect(customFieldWhere(ctx, field('TEXT'), { op: 'empty' })).toEqual({ customFieldValues: { none: base } });
        expect(customFieldWhere(ctx, field('CHECKBOX'), { op: 'is', checked: false })).toEqual({ customFieldValues: { none: base } });
        expect(customFieldWhere(ctx, field('CHECKBOX'), { op: 'is', checked: true })).toEqual({ customFieldValues: { some: base } });
        expect(customFieldWhere(ctx, field('SELECT'), { op: 'any', ids: ['o1'], orEmpty: true })).toEqual({
            OR: [{ customFieldValues: { some: { ...base, optionId: { in: ['o1'] } } } }, { customFieldValues: { none: base } }],
        });
    });

    it('filters a value by its type column, scoped to the workspace and the field', () => {
        expect(customFieldWhere(ctx, field('PERSON'), { op: 'any', ids: ['u1'], orEmpty: false })).toEqual({
            OR: [{ customFieldValues: { some: { ...base, userId: { in: ['u1'] } } } }],
        });
        expect(customFieldWhere(ctx, field('NUMBER'), { op: 'gte', number: '3' })).toEqual({ customFieldValues: { some: { ...base, numberValue: { gte: '3' } } } });
        expect(customFieldWhere(ctx, field('NUMBER'), { op: 'eq', number: '3' })).toEqual({ customFieldValues: { some: { ...base, numberValue: '3' } } });
        expect(customFieldWhere(ctx, field('DATE'), { op: 'onOrBefore', date: '2026-12-01' })).toEqual({
            customFieldValues: { some: { ...base, dateValue: { lte: new Date('2026-12-01T00:00:00.000Z') } } },
        });
        expect(customFieldWhere(ctx, field('TEXT'), { op: 'contains', text: 'Ab' })).toEqual({
            customFieldValues: { some: { ...base, textValue: { contains: 'Ab', mode: 'insensitive' } } },
        });
        // A wildcard stands for itself in "contains"; an exact value is compared as it is.
        expect(customFieldWhere(ctx, field('TEXT'), { op: 'contains', text: '5%_\\' })).toEqual({
            customFieldValues: { some: { ...base, textValue: { contains: '5\\%\\_\\\\', mode: 'insensitive' } } },
        });
        expect(customFieldWhere(ctx, field('URL'), { op: 'eq', text: 'https://e.com/a_b' })).toEqual({
            customFieldValues: { some: { ...base, textValue: 'https://e.com/a_b' } },
        });
    });
});

describe('the list query', () => {
    it('reads cf.<fieldId> apart and leaves the rest to the strict schema', () => {
        const params = new URLSearchParams('order=cf:f1&dir=desc&cf.f1=set&cf.f2=any:o1&priority=HIGH');
        const { rest, customFields } = splitListQuery(params);
        expect(customFields).toEqual({ f1: 'set', f2: 'any:o1' });
        expect(WorkItemQuerySchema.parse(rest)).toMatchObject({ order: 'cf:f1', dir: 'desc', priority: 'HIGH' });
    });

    it('refuses a malformed field key, an oversized value, an unknown order and an unknown parameter', () => {
        expect(() => splitListQuery(new URLSearchParams('cf.=set'))).toThrow(expect.objectContaining({ status: 400 }));
        expect(() => splitListQuery(new URLSearchParams(`cf.f1=${'x'.repeat(2001)}`))).toThrow(expect.objectContaining({ status: 400 }));
        expect(() => WorkItemQuerySchema.parse({ order: 'title' })).toThrow();
        expect(() => WorkItemQuerySchema.parse({ dir: 'up' })).toThrow();
        expect(() => WorkItemQuerySchema.parse({ cfx: '1' })).toThrow();
    });

    it('takes every named sort and a field sort', () => {
        for (const order of LIST_SORTS) expect(WorkItemQuerySchema.parse({ order }).order).toBe(order);
        expect(isListOrder('cf:abc_1')).toBe(true);
        expect(isListOrder('cf:')).toBe(false);
        expect(isListSort('cf:abc')).toBe(false);
    });
});

describe('a saved view stores the list sorts', () => {
    it('accepts every named sort and a field sort, and refuses anything else', () => {
        for (const sort of [...LIST_SORTS, 'cf:f1']) expect(PmSavedViewConfigSchema.parse({ sort }).sort).toBe(sort);
        expect(() => PmSavedViewConfigSchema.parse({ sort: 'title' })).toThrow();
        expect(PmSavedViewConfigSchema.parse({}).sort).toBe('manual');
    });
});

describe('resolveListCustomFields', () => {
    // A transaction that refuses every read: these cases are decided before any.
    const noReads = new Proxy({}, { get: () => { throw new Error('read'); } }) as unknown as PrismaTx;
    const caller = { tenantId: 't1', userId: 'u1' } as RequestContext;

    it('reads nothing when the query names no field', async () => {
        await expect(resolveListCustomFields(noReads, caller, {}, null)).resolves.toEqual({ conditions: [], sortField: null });
    });

    it('refuses more than ten field filters before reading a field', async () => {
        const raw = Object.fromEntries(Array.from({ length: 11 }, (_, i) => [`f${i}`, 'set']));
        await expect(resolveListCustomFields(noReads, caller, raw, null)).rejects.toMatchObject({ status: 400, details: { reason: 'TOO_MANY_FIELD_FILTERS' } });
    });
});
