/**
 * A CSV import's mapping and its value readers (Islestone module A39a;
 * Islestone's `tests/unit/import/csv-mapping.test.ts`, sub-phase 5.5a, same
 * licensor; its owner decisions 738 and 739).
 */
import {
    CsvMappingSchema,
    foldValue,
    readComment,
    readDateOnly,
    readInstant,
    readLabels,
    readPriority,
    readSourceKey,
    sourcePersonId,
    suggestColumns,
} from '@/lib/pm/import/csv-mapping';

const base = { version: 1, target: { kind: 'new', teamId: 'team1', name: 'Imported', keyPrefix: 'ABC' }, defaultTypeId: 'type1' } as const;

describe('CsvMappingSchema', () => {
    it('takes a mapping with a title and fills its defaults', () => {
        const parsed = CsvMappingSchema.parse({ ...base, columns: [{ target: 'title' }, { target: 'comment' }, { target: 'comment' }, { target: 'ignore' }] });
        expect(parsed).toMatchObject({ statuses: {}, types: {}, priorities: {}, defaults: {} });
    });

    it('refuses a mapping with no title column', () => {
        expect(CsvMappingSchema.safeParse({ ...base, columns: [{ target: 'description' }] }).success).toBe(false);
    });

    it('refuses a field mapped twice, but repeats comments, labels and ignore', () => {
        expect(CsvMappingSchema.safeParse({ ...base, columns: [{ target: 'title' }, { target: 'status' }, { target: 'status' }] }).success).toBe(false);
        expect(CsvMappingSchema.safeParse({ ...base, columns: [{ target: 'title' }, { target: 'labels' }, { target: 'labels' }, { target: 'ignore' }, { target: 'ignore' }] }).success).toBe(true);
    });

    it('refuses a custom field for a new project, which has none', () => {
        expect(CsvMappingSchema.safeParse({ ...base, columns: [{ target: 'title' }, { target: 'customField', customFieldId: 'f1' }] }).success).toBe(false);
        expect(
            CsvMappingSchema.safeParse({ ...base, target: { kind: 'existing', projectId: 'p1' }, columns: [{ target: 'title' }, { target: 'customField', customFieldId: 'f1' }] }).success,
        ).toBe(true);
    });

    it('refuses a key prefix a project cannot take, and unknown members', () => {
        expect(CsvMappingSchema.safeParse({ ...base, target: { ...base.target, keyPrefix: 'a-b' }, columns: [{ target: 'title' }] }).success).toBe(false);
        expect(CsvMappingSchema.safeParse({ ...base, columns: [{ target: 'title' }], extra: 1 }).success).toBe(false);
        expect(CsvMappingSchema.safeParse({ ...base, columns: [{ target: 'title' }], defaults: { dueDate: '04/03/2025' } }).success).toBe(false);
    });
});

describe('suggestColumns', () => {
    it("suggests Jira's and Linear's export headers, English and Bulgarian, each target once", () => {
        expect(suggestColumns(['Issue key', 'Summary', 'Status', 'Comment', 'Comment', 'Заглавие', 'Краен срок', 'Something else']).map((c) => c.target)).toEqual([
            'sourceKey',
            'title',
            'status',
            'comment',
            'comment',
            'ignore',
            'dueDate',
            'ignore',
        ]);
    });
});

describe('the value readers', () => {
    it('folds a value by trimming, collapsing spaces and lower-casing', () => {
        expect(foldValue('  In   Progress ')).toBe('in progress');
        expect(foldValue('ГОТОВО')).toBe('готово');
    });

    it('reads a priority by the mapping, else a known word, else None', () => {
        expect(readPriority('Blocker', {})).toBe('URGENT');
        expect(readPriority('висок', {})).toBe('HIGH');
        expect(readPriority('P2', { p2: 'HIGH' })).toBe('HIGH');
        expect(readPriority('whatever', {})).toBe('NONE');
        expect(readPriority('  ', {})).toBe('NONE');
    });

    it.each([
        ['2025-03-04', '2025-03-04T00:00:00.000Z'],
        ['2025-03-04T10:15:00Z', '2025-03-04T10:15:00.000Z'],
        ['2025-03-04 10:15+02:00', '2025-03-04T08:15:00.000Z'],
        ['04/Mar/25 10:00 PM', '2025-03-04T22:00:00.000Z'],
        ['04/Mar/25 12:30 AM', '2025-03-04T00:30:00.000Z'],
        ['4.3.2025', '2025-03-04T00:00:00.000Z'],
        ['2025/3/4', '2025-03-04T00:00:00.000Z'],
    ])('reads %s in UTC', (cell, iso) => {
        expect(readInstant(cell)?.toISOString()).toBe(iso);
    });

    it.each(['2025-02-30', '31.04.2025', '04/Foo/25', '2025-03-04T24:00', '13/Mar/25 13:00 PM', 'tomorrow', '2025-03-04T10:00+15:00'])('refuses %s as a date', (cell) => {
        expect(readInstant(cell)).toBeUndefined();
    });

    it('reads an empty date cell as none', () => {
        expect(readInstant('  ')).toBeNull();
        expect(readDateOnly('')).toBeNull();
        expect(readDateOnly('04/Mar/25 11:00 PM')).toBe('2025-03-04');
    });

    it("reads a Jira comment's date and author, and any other cell as text alone", () => {
        expect(readComment('04/Mar/25 10:00 AM;ana@example.com;Fixed; deployed')).toEqual({
            author: 'ana@example.com',
            authorName: 'ana@example.com',
            at: new Date('2025-03-04T10:00:00Z'),
            text: 'Fixed; deployed',
        });
        expect(readComment('not a date;x;y')).toEqual({ author: null, authorName: null, at: null, text: 'not a date;x;y' });
        expect(readComment('   ')).toBeNull();
        expect(readComment('2025-03-04;Ana;   ')).toBeNull();
    });

    it('reads labels, a source person and a source key', () => {
        expect(readLabels(' a , b,,  c d ,' + 'x'.repeat(51))).toEqual(['a', 'b', 'c d']);
        expect(sourcePersonId('  Ana   Ivanova ')).toBe('ana ivanova');
        expect(sourcePersonId('   ')).toBeNull();
        expect(readSourceKey(' abc-12 ')).toEqual({ prefix: 'ABC', number: 12 });
        expect(readSourceKey('ABC-0')).toBeNull();
        expect(readSourceKey('A-1')).toBeNull();
        expect(readSourceKey('12')).toBeNull();
    });
});
