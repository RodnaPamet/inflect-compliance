/**
 * A CSV row's plan and the write order (Islestone module A39a; Islestone's
 * `tests/unit/import/csv-plan.test.ts`, sub-phase 5.5a, same licensor; its
 * owner decisions 726, 731 and 738).
 */
import { csvRowIdentity, IMPORT_MAX_DEPTH, orderCsvRows, parentNames, planCsvRow, type CsvPlanContext, type OrderInput } from '@/app-layer/usecases/pm/import-csv-plan';
import { CsvMappingSchema, type CsvColumnMapping } from '@/lib/pm/import/csv-mapping';
import { resolveFieldSet } from '@/lib/pm/work-items/field-sets';

import { holds } from '../../helpers/pm-seeded-random';

const HEADERS = ['Issue id', 'Issue key', 'Summary', 'Status', 'Priority', 'Assignee', 'Due date', 'Start date', 'Story points', 'Comment', 'Labels', 'Parent'] as const;
const COLUMNS: CsvColumnMapping[] = [
    { target: 'sourceId' },
    { target: 'sourceKey' },
    { target: 'title' },
    { target: 'status' },
    { target: 'priority' },
    { target: 'assignee' },
    { target: 'dueDate' },
    { target: 'startDate' },
    { target: 'estimate' },
    { target: 'comment' },
    { target: 'labels' },
    { target: 'parent' },
];
const mapping = CsvMappingSchema.parse({
    version: 1,
    target: { kind: 'new', teamId: 'team1', name: 'Imported', keyPrefix: 'ABC' },
    columns: COLUMNS,
    statuses: { done: 'sDone' },
    defaultTypeId: 'type1',
});

function ctx(over: Partial<CsvPlanContext> = {}): CsvPlanContext {
    return {
        states: new Map([
            ['sTodo', { category: 'UNSTARTED' }],
            ['sDone', { category: 'DONE' }],
        ]),
        defaultStateId: 'sTodo',
        typeIds: new Set(['type1']),
        estimateUnit: 'POINTS',
        people: new Map([['ana@example.com', 'user-ana']]),
        customFields: new Map(),
        fieldSets: new Map(),
        ...over,
    };
}

function row(cells: Partial<Record<(typeof HEADERS)[number], string>>): string[] {
    return HEADERS.map((h) => cells[h] ?? '');
}

describe('planCsvRow', () => {
    it('plans a row: its status by the mapping, its person by the decision, its dates and estimate', () => {
        const plan = planCsvRow(
            row({ Summary: '  Fix   the  pump ', Status: 'Done', Priority: 'High', Assignee: 'Ana@Example.com', 'Due date': '2025-03-10', 'Start date': '04/Mar/25', 'Story points': '3', Labels: 'pump, Pump, site', Comment: '2025-03-04;Ana@Example.com;Looked at it' }),
            HEADERS.length,
            mapping,
            ctx(),
            'id:1',
        );
        expect(plan.ok).toBe(true);
        if (!plan.ok) return;
        expect(plan.item).toMatchObject({
            title: 'Fix the pump',
            stateId: 'sDone',
            category: 'DONE',
            priority: 'HIGH',
            assigneeId: 'user-ana',
            startDate: '2025-03-04',
            dueDate: '2025-03-10',
            estimate: 3,
            labels: ['pump', 'site'],
        });
        expect(plan.item.comments).toEqual([expect.objectContaining({ text: 'Looked at it', authorUserId: 'user-ana', authorName: 'Ana@Example.com' })]);
        expect(plan.item.comments[0]!.sourceEntityId.startsWith('id:1#')).toBe(true);
    });

    it('takes the default state for an unmapped status and Nobody for a person decided so', () => {
        const plan = planCsvRow(row({ Summary: 'x', Status: 'Weird', Assignee: 'bob' }), HEADERS.length, mapping, ctx({ people: new Map([['bob', null]]) }), 'id:2');
        expect(plan.ok && plan.item).toMatchObject({ stateId: 'sTodo', assigneeId: null });
    });

    it.each([
        ['TITLE_MISSING', row({ Summary: '   ' })],
        ['TITLE_TOO_LONG', row({ Summary: 'x'.repeat(501) })],
        ['DATE_INVALID', row({ Summary: 'x', 'Due date': '2025-02-30' })],
        ['START_AFTER_DUE', row({ Summary: 'x', 'Start date': '2025-03-10', 'Due date': '2025-03-01' })],
        ['ESTIMATE_INVALID', row({ Summary: 'x', 'Story points': 'lots' })],
        ['IMPORT_CSV_ROW_TOO_WIDE', [...row({ Summary: 'x' }), 'extra']],
    ])('refuses %s', (code, cells) => {
        expect(planCsvRow(cells, HEADERS.length, mapping, ctx(), 'id:3')).toEqual({ ok: false, code });
    });

    it('refuses a row whose default state or type is gone (VALUE_INVALID)', () => {
        expect(planCsvRow(row({ Summary: 'x' }), HEADERS.length, mapping, ctx({ defaultStateId: null }), 'r')).toEqual({ ok: false, code: 'VALUE_INVALID' });
        expect(planCsvRow(row({ Summary: 'x' }), HEADERS.length, mapping, ctx({ typeIds: new Set() }), 'r')).toEqual({ ok: false, code: 'VALUE_INVALID' });
    });

    it('does not import an estimate for a team that does not estimate', () => {
        const plan = planCsvRow(row({ Summary: 'x', 'Story points': 'lots' }), HEADERS.length, mapping, ctx({ estimateUnit: null }), 'r');
        expect(plan.ok && plan.item.estimate).toBeNull();
    });

    describe('an estimate in seconds, as Jira writes its Original Estimate', () => {
        const both = { ...mapping, columns: [{ target: 'title' }, { target: 'estimateSeconds' }, { target: 'estimate' }] } as typeof mapping;
        const estimateOf = (seconds: string, points: string, estimateUnit: 'HOURS' | 'POINTS' | null) => {
            const plan = planCsvRow(['x', seconds, points], 3, both, ctx({ estimateUnit }), 'r');
            return plan.ok ? plan.item.estimate : plan.code;
        };
        const leftOf = (seconds: string, points: string, estimateUnit: 'HOURS' | 'POINTS' | null) => {
            const plan = planCsvRow(['x', seconds, points], 3, both, ctx({ estimateUnit }), 'r');
            return plan.ok && plan.item.leftOut?.estimate;
        };

        it('is hours on a team that estimates in hours, never sixty times sixty of them', () => {
            // 3 days and 4 hours of eight-hour days: Atlassian's own example.
            expect(estimateOf('100800', '', 'HOURS')).toBe(28 * 60);
            expect(estimateOf('5400', '3', 'HOURS')).toBe(90);
            expect(estimateOf('2h 30m', '', 'HOURS')).toBe(150);
            expect([estimateOf('soon', '', 'HOURS'), estimateOf('360000000', '', 'HOURS')]).toEqual(['ESTIMATE_INVALID', 'ESTIMATE_INVALID']);
        });

        it('is no points: a team that counts points takes the other column', () => {
            expect([estimateOf('5400', '3', 'POINTS'), estimateOf('5400', '', 'POINTS'), estimateOf('5400', '3', null)]).toEqual([3, null, null]);
            // Nor are points hours, on a row that has only them.
            expect(estimateOf('', '3', 'HOURS')).toBeNull();
        });

        it('says of a row that one of its estimates was left', () => {
            expect([leftOf('5400', '', 'HOURS'), leftOf('5400', '3', 'HOURS'), leftOf('', '3', 'HOURS')]).toEqual([false, true, true]);
            expect([leftOf('', '3', 'POINTS'), leftOf('5400', '', 'POINTS'), leftOf('', '', 'POINTS'), leftOf('', '3', null)]).toEqual([false, true, false, true]);
        });
    });

    it('refuses an open item missing a required field unless the mapping gives a default (decision 738), and never a closed one', () => {
        const required = resolveFieldSet([{ typeId: 'type1', projectId: null, builtInField: 'dueDate', customFieldId: null, requirement: 'REQUIRED' }], 'type1');
        const fieldSets = new Map([['type1', { set: required, names: new Map<string, string>() }]]);
        expect(planCsvRow(row({ Summary: 'x' }), HEADERS.length, mapping, ctx({ fieldSets }), 'r')).toEqual({ ok: false, code: 'FIELD_SET_UNMET' });
        expect(planCsvRow(row({ Summary: 'x', Status: 'done' }), HEADERS.length, mapping, ctx({ fieldSets }), 'r').ok).toBe(true);
        const withDefault = { ...mapping, defaults: { dueDate: '2025-06-30' } };
        const plan = planCsvRow(row({ Summary: 'x' }), HEADERS.length, withDefault, ctx({ fieldSets }), 'r');
        expect(plan.ok && plan.item.dueDate).toBe('2025-06-30');
    });

    it('hashes only the fields an import again compares', () => {
        const a = planCsvRow(row({ Summary: 'x', Labels: 'a' }), HEADERS.length, mapping, ctx(), 'r');
        const b = planCsvRow(row({ Summary: 'x', Labels: 'b' }), HEADERS.length, mapping, ctx(), 'r');
        const c = planCsvRow(row({ Summary: 'y', Labels: 'a' }), HEADERS.length, mapping, ctx(), 'r');
        expect(a.ok && b.ok && a.item.contentHash === b.item.contentHash).toBe(true);
        expect(a.ok && c.ok && a.item.contentHash !== c.item.contentHash).toBe(true);
    });
});

describe('csvRowIdentity', () => {
    it('is the id column, else the key, else the mapped cells', () => {
        expect(csvRowIdentity(row({ 'Issue id': '10001', 'Issue key': 'abc-7', Summary: 'x' }), mapping)).toMatchObject({ sourceEntityId: 'id:10001', sourceKey: 'ABC-7', keyNumber: 7, names: ['id:10001', 'key:ABC-7'] });
        expect(csvRowIdentity(row({ 'Issue key': 'ABC-7', Summary: 'x' }), mapping).sourceEntityId).toBe('key:ABC-7');
        const a = csvRowIdentity(row({ Summary: ' Same  row ' }), mapping);
        const b = csvRowIdentity(row({ Summary: 'same row' }), mapping);
        expect(a.sourceEntityId).toMatch(/^row:[0-9a-f]{64}$/);
        expect(a.sourceEntityId).toBe(b.sourceEntityId);
    });

    it('names a parent by its key or its id', () => {
        expect(parentNames('ABC-1')).toEqual(['key:ABC-1', 'id:ABC-1']);
        expect(parentNames('10001')).toEqual(['id:10001']);
    });
});

function input(id: string, parentRef: string | null = null, over: Partial<OrderInput> = {}): OrderInput {
    return { sourceEntityId: `id:${id}`, names: [`id:${id}`], parentRef, refused: false, ...over };
}

describe('orderCsvRows', () => {
    it('writes parents first, then by source key number, then file order', () => {
        const rows = [input('c', 'a', { keyNumber: 1 }), input('a', null, { keyNumber: 3 }), input('b', null, { keyNumber: 2 }), input('d')];
        const r = orderCsvRows(rows);
        expect(r.order).toEqual([2, 1, 0, 3]);
        expect(r.parentOf).toEqual([1, null, null, null]);
    });

    it('notes a parent not found, refused, in a loop or too deep, and still writes every row', () => {
        const chain = Array.from({ length: IMPORT_MAX_DEPTH + 2 }, (_, i) => input(`n${i}`, i === 0 ? null : `n${i - 1}`));
        const rows = [input('x', 'missing'), input('r', null, { refused: true }), input('y', 'r'), input('p', 'q'), input('q', 'p'), input('x', null), ...chain];
        const r = orderCsvRows(rows);
        expect(r.notes.slice(0, 5)).toEqual(['PARENT_NOT_FOUND', null, 'PARENT_REFUSED', null, 'PARENT_CYCLE']);
        expect(r.duplicate[5]).toBe(true);
        expect(r.notes[6 + IMPORT_MAX_DEPTH + 1]).toBe('PARENT_TOO_DEEP');
        expect([...r.order].sort((a, b) => a - b)).toEqual(rows.map((_, i) => i));
    });

    it('takes a parent named by its title, as Asana writes it, when one row alone has it', () => {
        const titled = (id: string, title: string, parentRef: string | null = null) => ({ ...input(id, parentRef), title });
        const rows = [titled('1', 'Launch'), titled('2', 'Write the text', '  launch '), titled('3', 'Launch party', 'Party'), titled('4', 'Design'), titled('5', 'Design', 'Launch'), titled('6', 'Colours', 'Design'), titled('7', 'Design system', 'Design system'), titled('8', '1', null), titled('9', 'By its id', '1')];
        const r = orderCsvRows(rows);
        expect(r.parentOf).toEqual([null, 0, null, null, 0, null, null, null, 0]);
        expect(r.notes).toEqual([null, null, 'PARENT_NOT_FOUND', null, null, 'PARENT_NOT_UNIQUE', 'PARENT_NOT_FOUND', null, null]);
        // Two rows of one title: the one under it means the other.
        expect(orderCsvRows([titled('1', 'Design'), titled('2', 'Design', 'Design')]).parentOf).toEqual([null, 0]);
    });

    it('orders any forest: a permutation, parents before children, no nesting past the limit, top rows by key number', () => {
        holds(100, (d) => {
            const n = d.int(1, 40);
            const rows = Array.from({ length: n }, (_, i) =>
                input(String(i), d.chance(0.4) ? null : String(d.int(0, n + 2)), { keyNumber: d.chance(0.3) ? null : d.int(0, 50), refused: i % 3 === 0 && d.chance(0.5) }),
            );
            const { order, parentOf } = orderCsvRows(rows);
            const at = new Map(order.map((row, k) => [row, k]));
            const depth = (i: number) => {
                let levels = 0;
                for (let c = parentOf[i]; c !== null && c !== undefined; c = parentOf[c]) levels++;
                return levels;
            };
            const wrong = rows.map((_, i) => i).filter((i) => {
                const p = parentOf[i];
                return p !== null && p !== undefined && (at.get(p)! >= at.get(i)! || rows[p]!.refused || depth(i) > IMPORT_MAX_DEPTH);
            });
            const tops = order.filter((i) => parentOf[i] === null && rows[i]!.keyNumber != null).map((i) => rows[i]!.keyNumber!);
            expect({ order: [...order].sort((a, b) => a - b), wrong, tops }).toEqual({ order: rows.map((_, i) => i), wrong: [], tops: [...tops].sort((a, b) => a - b) });
        });
    });
});
