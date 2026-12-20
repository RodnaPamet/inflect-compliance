/**
 * The erasure record's own rules, read directly: what an ERASURE_EXECUTED
 * entry must look like before it excuses a row's hash mismatch, and what two
 * entries disagreeing about one row do.
 *
 * The chain verifier's tests (`audit-trail-verify.test.ts`) exercise the
 * happy path end to end. These hold the refusals, each of which is a way a
 * forged or damaged entry could otherwise excuse a row: a payload of the wrong
 * shape grants nothing, a malformed named row is skipped rather than trusted,
 * and a row two entries name with different hashes is excused by neither.
 */
import {
    ERASURE_EXECUTED_ACTION,
    ERASURE_RECORD_SCHEMA,
    buildErasureRecordDetails,
    collectPseudonymizationTolerances,
    isToleratedPseudonymization,
    parseErasureRecordRows,
    type ChainRowForTolerance,
} from '@/lib/audit/erasure-record';

const record = (detailsJson: unknown, id = 'rec-1'): ChainRowForTolerance => ({
    id,
    userId: null,
    action: ERASURE_EXECUTED_ACTION,
    detailsJson,
});

const payload = (pseudonymizedRows: unknown) => ({
    category: 'custom',
    event: ERASURE_EXECUTED_ACTION,
    schema: ERASURE_RECORD_SCHEMA,
    auditRowsPseudonymized: 1,
    pseudonymizedRows,
    rowsWithoutTolerance: 0,
});

describe('buildErasureRecordDetails', () => {
    it('names the rows sorted by id, whatever order they were collected in', () => {
        const details = buildErasureRecordDetails(
            [
                { id: 'row-c', postErasureHash: 'h-c' },
                { id: 'row-a', postErasureHash: 'h-a' },
                { id: 'row-b', postErasureHash: 'h-b' },
                { id: 'row-a', postErasureHash: 'h-a' },
            ],
            { auditRowsPseudonymized: 4, rowsWithoutTolerance: 1 },
        );
        expect(details.pseudonymizedRows.map((r) => r.id)).toEqual(['row-a', 'row-a', 'row-b', 'row-c']);
        expect(details).toMatchObject({
            category: 'custom',
            event: ERASURE_EXECUTED_ACTION,
            schema: ERASURE_RECORD_SCHEMA,
            auditRowsPseudonymized: 4,
            rowsWithoutTolerance: 1,
        });
    });

    it('does not reorder the caller’s array', () => {
        const rows = [
            { id: 'row-b', postErasureHash: 'h-b' },
            { id: 'row-a', postErasureHash: 'h-a' },
        ];
        buildErasureRecordDetails(rows, { auditRowsPseudonymized: 2, rowsWithoutTolerance: 0 });
        expect(rows.map((r) => r.id)).toEqual(['row-b', 'row-a']);
    });

    it('a record it builds reads back as the rows it named', () => {
        const details = buildErasureRecordDetails([{ id: 'row-a', postErasureHash: 'h-a' }], {
            auditRowsPseudonymized: 1,
            rowsWithoutTolerance: 0,
        });
        expect(parseErasureRecordRows(record(details))).toEqual([{ id: 'row-a', postErasureHash: 'h-a' }]);
    });
});

describe('parseErasureRecordRows refuses a payload it does not understand', () => {
    it.each([
        ['no details', null],
        ['details that are text', 'ERASURE_EXECUTED'],
        ['details that are a list', [{ id: 'row-a', postErasureHash: 'h-a' }]],
        ['another event under the action', { ...payload([{ id: 'row-a', postErasureHash: 'h-a' }]), event: 'X' }],
        ['named rows that are not a list', payload({ 'row-a': 'h-a' })],
    ])('%s grants no tolerance', (_label, detailsJson) => {
        expect(parseErasureRecordRows(record(detailsJson))).toEqual([]);
    });

    it('a row that merely carries the action string under another action grants nothing', () => {
        const forged = { ...record(payload([{ id: 'row-a', postErasureHash: 'h-a' }])), action: 'UPDATE' };
        expect(parseErasureRecordRows(forged)).toEqual([]);
    });

    it('a malformed named row is skipped, and its well-formed neighbours still count', () => {
        const rows = parseErasureRecordRows(
            record(
                payload([
                    null,
                    'row-x',
                    ['row-y', 'h-y'],
                    { id: 42, postErasureHash: 'h-42' },
                    { id: '', postErasureHash: 'h-empty-id' },
                    { id: 'row-no-hash' },
                    { id: 'row-empty-hash', postErasureHash: '' },
                    { id: 'row-a', postErasureHash: 'h-a' },
                ]),
            ),
        );
        expect(rows).toEqual([{ id: 'row-a', postErasureHash: 'h-a' }]);
    });
});

describe('collectPseudonymizationTolerances', () => {
    it('two records naming one row with the same hash agree, and the row is excused', () => {
        const tolerances = collectPseudonymizationTolerances([
            record(payload([{ id: 'row-a', postErasureHash: 'h-a' }]), 'rec-1'),
            record(payload([{ id: 'row-a', postErasureHash: 'h-a' }]), 'rec-2'),
        ]);
        expect([...tolerances]).toEqual([['row-a', 'h-a']]);
    });

    it('two records naming one row with different hashes excuse it in neither, even a third time', () => {
        const tolerances = collectPseudonymizationTolerances([
            record(payload([{ id: 'row-a', postErasureHash: 'h-honest' }, { id: 'row-b', postErasureHash: 'h-b' }]), 'rec-1'),
            record(payload([{ id: 'row-a', postErasureHash: 'h-forged' }]), 'rec-2'),
            // A third entry repeating the first hash must not bring the row back.
            record(payload([{ id: 'row-a', postErasureHash: 'h-honest' }]), 'rec-3'),
        ]);
        expect(tolerances.has('row-a')).toBe(false);
        expect(tolerances.get('row-b')).toBe('h-b');
    });

    it('rows that are not erasure records contribute nothing', () => {
        const tolerances = collectPseudonymizationTolerances([
            { id: 'r1', userId: 'u1', action: 'CREATE', detailsJson: payload([{ id: 'row-a', postErasureHash: 'h' }]) },
        ]);
        expect(tolerances.size).toBe(0);
    });
});

describe('isToleratedPseudonymization', () => {
    const tolerances = new Map([['row-a', 'h-a']]);

    it('excuses a de-attributed, named row whose hash is the recorded one', () => {
        expect(isToleratedPseudonymization({ id: 'row-a', userId: null }, 'h-a', tolerances)).toBe(true);
    });

    it('does not excuse a row that still names somebody', () => {
        expect(isToleratedPseudonymization({ id: 'row-a', userId: 'u1' }, 'h-a', tolerances)).toBe(false);
    });

    it('does not excuse a row no record names', () => {
        expect(isToleratedPseudonymization({ id: 'row-z', userId: null }, 'h-a', tolerances)).toBe(false);
    });

    it('does not excuse a named row edited after the erasure', () => {
        expect(isToleratedPseudonymization({ id: 'row-a', userId: null }, 'h-edited', tolerances)).toBe(false);
    });
});
