/**
 * An import's counts (Islestone module A39a; Islestone's owner decision 731):
 * the dry run's plan and the import's outcome are compared by them, exactly, and
 * they come back from a JSON column that anything may stand in.
 */
import { addCount, countOf, mergeCounts, normaliseCounts, parseCounts, sameCounts, type ImportCounts } from '@/lib/pm/import/counts';

it('adds up by kind and outcome, and a zero leaves no trace', () => {
    const counts: ImportCounts = {};
    addCount(counts, 'WORK_ITEM', 'CREATED');
    addCount(counts, 'WORK_ITEM', 'CREATED', 4);
    addCount(counts, 'LABEL', 'SKIPPED', 0);
    expect(counts).toEqual({ WORK_ITEM: { CREATED: 5 } });
    expect(mergeCounts(counts, { WORK_ITEM: { CREATED: 2, FAILED: 1 }, COMMENT: { CREATED: 3 } })).toEqual({ WORK_ITEM: { CREATED: 7, FAILED: 1 }, COMMENT: { CREATED: 3 } });
});

it('counts one outcome or all of a kind, zero where nothing is known', () => {
    const counts: ImportCounts = { WORK_ITEM: { CREATED: 5, KEPT_EDITED: 2 } };
    expect([countOf(counts, 'WORK_ITEM'), countOf(counts, 'WORK_ITEM', 'CREATED'), countOf(counts, 'WORK_ITEM', 'FAILED')]).toEqual([7, 5, 0]);
    expect([countOf(counts, 'LABEL'), countOf(null, 'LABEL'), countOf(undefined, 'LABEL', 'CREATED')]).toEqual([0, 0, 0]);
});

it('a plan and an outcome are the same only when every number is', () => {
    const plan: ImportCounts = { WORK_ITEM: { CREATED: 100, SKIPPED: 0 } };
    expect(sameCounts(plan, { WORK_ITEM: { CREATED: 100 }, LABEL: {} })).toBe(true);
    // One item of a hundred is a difference, and so is the same item under another outcome or kind.
    expect(sameCounts(plan, { WORK_ITEM: { CREATED: 99 } })).toBe(false);
    expect(sameCounts(plan, { WORK_ITEM: { CREATED: 99, FAILED: 1 } })).toBe(false);
    expect(sameCounts(plan, { COMMENT: { CREATED: 100 } })).toBe(false);
});

it('leaves out zeros and puts kinds and outcomes in one order, so equal counts are stored alike', () => {
    const mixed: ImportCounts = { COMMENT: { CREATED: 1 }, PROJECT: { FAILED: 2, CREATED: 1, SKIPPED: 0 } };
    expect(JSON.stringify(normaliseCounts(mixed))).toBe('{"PROJECT":{"CREATED":1,"FAILED":2},"COMMENT":{"CREATED":1}}');
});

it('reads stored counts back, and drops whatever is not one', () => {
    const counts: ImportCounts = { WORK_ITEM: { CREATED: 5 }, LABEL: { UNCHANGED: 1 } };
    expect(parseCounts(JSON.parse(JSON.stringify(counts)))).toEqual(counts);
    for (const none of [null, undefined, 'WORK_ITEM', 7, []]) expect(parseCounts(none)).toEqual({});
    expect(parseCounts({ WORK_ITEM: { CREATED: '5', UPDATED: 1.5, FAILED: -1, SKIPPED: 2, GUESSED: 9 }, LABEL: 3, COMMENT: null, PERSON: { CREATED: 1 } })).toEqual({ WORK_ITEM: { SKIPPED: 2 } });
});
