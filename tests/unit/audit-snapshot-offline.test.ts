/**
 * The offline snapshot check and the count difference (reasoning roadmap F3.1,
 * F3.2 and F3.H), on a fictional client's fictional stock. Nothing here is tax,
 * audit or accounting advice, and nothing in the product reaches the code
 * (`tests/guards/audit-snapshot-offline-is-unreachable.test.ts`).
 *
 * The worked example is the roadmap's own: six units in the book at EUR 60,
 * five counted, so one unit and EUR 60, with the snapshot as it was. The
 * hardening cases are its four: a file replaced after approval, engagement ids
 * swapped, evidence withdrawn after review and two snapshot revisions.
 */
import { compareOfflineCounts, type OfflineSample } from '@/lib/audit-snapshot-offline/difference';
import {
    OFFLINE_FILE_HEADER,
    OFFLINE_REFUSAL_CODES,
    OFFLINE_SNAPSHOT_CONTRACT,
    sha256OfFile,
    validateOfflineSnapshot,
    wholeNumber,
    type OfflineEvidenceSet,
    type OfflineManifest,
} from '@/lib/audit-snapshot-offline/validate';

/** A chair at EUR 60, six in the book; a desk whose line value holds EUR 5 no price explains. */
const BOOK = `${OFFLINE_FILE_HEADER}\nL1,CHAIR,6,6000,36000\nL2,DESK,2,15000,30500\n`;
const OTHER_STORE = `${OFFLINE_FILE_HEADER}\nL3,LAMP,10,1250,12500\n`;

type Changes = { engagement?: Partial<OfflineEvidenceSet['engagement']>; manifest?: Partial<OfflineManifest>; files?: Record<string, string> } & Partial<Pick<OfflineEvidenceSet, 'manifests' | 'evidence'>>;

function evidenceSet(changes: Changes = {}): OfflineEvidenceSet {
    const manifest: OfflineManifest = {
        contract: OFFLINE_SNAPSHOT_CONTRACT,
        snapshotId: 'snap-stock',
        revision: 3,
        status: 'RELEASED',
        engagementId: 'cycle-2026',
        clientId: 'client-fictional',
        periodStart: '2026-01-01',
        periodEnd: '2026-12-31',
        files: [
            { name: 'main.csv', sha256: sha256OfFile(BOOK) },
            { name: 'store.csv', sha256: sha256OfFile(OTHER_STORE) },
        ],
        totals: { lines: 3, units: '18', valueCents: '79000' },
        ...changes.manifest,
    };
    return {
        engagement: {
            id: 'cycle-2026', clientId: 'client-fictional', status: 'IN_PROGRESS', periodStart: '2026-01-01', periodEnd: '2026-12-31', ...changes.engagement,
        },
        manifests: changes.manifests ?? [manifest],
        files: changes.files ?? { 'main.csv': BOOK, 'store.csv': OTHER_STORE },
        evidence: changes.evidence ?? [{ id: 'count-sheet', revision: 2, status: 'ACCEPTED' }, { id: 'price-list', revision: 1, status: 'ACCEPTED' }],
    };
}

const refusalsOf = (set: OfflineEvidenceSet) => {
    const v = validateOfflineSnapshot(set);
    return v.ok ? [] : v.refusals.map((r) => `${r.code} ${r.subject}`);
};
const snapshotOf = (set = evidenceSet()) => {
    const v = validateOfflineSnapshot(set);
    if (!v.ok) throw new Error(JSON.stringify(v.refusals));
    return v.snapshot;
};
/** One file holding `content`, with a manifest that vouches for it: totals as given. */
const oneFile = (content: string, totals: OfflineManifest['totals']) =>
    evidenceSet({ files: { 'main.csv': content }, manifest: { files: [{ name: 'main.csv', sha256: sha256OfFile(content) }], totals } });

function deepFreeze<T>(value: T): T {
    if (value && typeof value === 'object') Object.values(value).forEach(deepFreeze);
    return Object.freeze(value);
}

describe('the evidence set', () => {
    it('is accepted when the engagement, the manifest, the files and the totals agree', () => {
        const snapshot = snapshotOf();
        expect(snapshot).toMatchObject({ snapshotId: 'snap-stock', revision: 3, engagementId: 'cycle-2026' });
        expect([...snapshot.lines.keys()]).toEqual(['L1', 'L2', 'L3']);
        expect(refusalsOf(evidenceSet({ engagement: { status: 'READY' } }))).toEqual([]);
    });

    const main = [{ name: 'main.csv', sha256: sha256OfFile(BOOK) }];
    const cases: [string, OfflineEvidenceSet, string[]][] = [
        ['an engagement not started', evidenceSet({ engagement: { status: 'PLANNING' } }), ['ENGAGEMENT_NOT_ACTIVE PLANNING']],
        ['an engagement closed', evidenceSet({ engagement: { status: 'COMPLETE' } }), ['ENGAGEMENT_NOT_ACTIVE COMPLETE']],
        ['a manifest nobody released', evidenceSet({ manifest: { status: 'DRAFT' } }), ['NO_RELEASED_MANIFEST cycle-2026']],
        ['a manifest taken back', evidenceSet({ manifest: { status: 'WITHDRAWN' } }), ['NO_RELEASED_MANIFEST cycle-2026']],
        ['another contract version', evidenceSet({ manifest: { contract: 'audit-snapshot-offline/2' } }), ['UNKNOWN_CONTRACT snap-stock@3']],
        ['another client’s snapshot', evidenceSet({ manifest: { clientId: 'client-other' } }), ['WRONG_CLIENT snap-stock@3']],
        ['a period that starts elsewhere', evidenceSet({ manifest: { periodStart: '2025-01-01' } }), ['WRONG_PERIOD snap-stock@3']],
        ['a period that ends elsewhere', evidenceSet({ manifest: { periodEnd: '2026-11-30' } }), ['WRONG_PERIOD snap-stock@3']],
        ['a file missing', evidenceSet({ files: { 'main.csv': BOOK } }), ['FILE_MISSING store.csv']],
        ['a file nobody listed', evidenceSet({ files: { 'main.csv': BOOK, 'store.csv': OTHER_STORE, 'late.csv': BOOK } }), ['FILE_NOT_IN_MANIFEST late.csv']],
        ['a line count that differs', evidenceSet({ manifest: { totals: { lines: 4, units: '18', valueCents: '79000' } } }), ['TOTALS_DIFFER lines']],
        ['units that differ by one', evidenceSet({ manifest: { totals: { lines: 3, units: '19', valueCents: '79000' } } }), ['TOTALS_DIFFER units']],
        ['a value that differs by one cent', evidenceSet({ manifest: { totals: { lines: 3, units: '18', valueCents: '79001' } } }), ['TOTALS_DIFFER value']],
        ['three totals that all differ', evidenceSet({ manifest: { totals: { lines: 2, units: '1', valueCents: '1' } } }), ['TOTALS_DIFFER lines', 'TOTALS_DIFFER units', 'TOTALS_DIFFER value']],
        ['a snapshot of nothing', oneFile(`${OFFLINE_FILE_HEADER}\n`, { lines: 0, units: '0', valueCents: '0' }), ['NO_LINES snap-stock']],
        ['a manifest of no files', evidenceSet({ files: {}, manifest: { files: [], totals: { lines: 0, units: '0', valueCents: '0' } } }), ['NO_LINES snap-stock']],
        ['another header', oneFile('id,units\nL1,6\n', { lines: 1, units: '6', valueCents: '0' }), ['LINE_UNREADABLE main.csv:1']],
        ['the same line twice', oneFile(`${BOOK}L1,CHAIR,6,6000,36000\n`, { lines: 3, units: '14', valueCents: '102500' }), ['LINE_TWICE L1']],
        [
            'figures that are no whole number, and empty cells',
            oneFile([OFFLINE_FILE_HEADER, 'L1,CHAIR,6.5,6000,36000', 'L2,DESK,2,1e3,30500', 'L3,LAMP,1,1,', ',LAMP,1,1,1', 'L5,,1,1,1', 'L6,LAMP,1'].join('\n'), { lines: 6, units: '0', valueCents: '0' }),
            ['LINE_UNREADABLE main.csv:2', 'LINE_UNREADABLE main.csv:3', 'LINE_UNREADABLE main.csv:4', 'LINE_UNREADABLE main.csv:5', 'LINE_UNREADABLE main.csv:6', 'LINE_UNREADABLE main.csv:7'],
        ],
        [
            'a line after a blank one, by its place in the file',
            oneFile(`${OFFLINE_FILE_HEADER}\n\nL1,CHAIR,6,6000,36000\n\nbad\n`, { lines: 1, units: '6', valueCents: '36000' }),
            ['LINE_UNREADABLE main.csv:5'],
        ],
        [
            'a header that is wrong, after a blank line',
            oneFile('\nid,units\nL1,6\n', { lines: 1, units: '6', valueCents: '0' }),
            ['LINE_UNREADABLE main.csv:2'],
        ],
        [
            'two accepted revisions of one document, whichever is listed last',
            evidenceSet({ evidence: [{ id: 'count-sheet', revision: 2, status: 'ACCEPTED' }, { id: 'price-list', revision: 1, status: 'ACCEPTED' }, { id: 'count-sheet', revision: 1, status: 'ACCEPTED' }] }),
            ['TWO_EVIDENCE_REVISIONS count-sheet@2, count-sheet@1'],
        ],
        // ── The four of F3.H ────────────────────────────────────────────────
        [
            'one file replaced after approval',
            evidenceSet({ files: { 'main.csv': BOOK.replace('L1,CHAIR,6,', 'L1,CHAIR,5,'), 'store.csv': OTHER_STORE } }),
            ['FILE_CHANGED main.csv'],
        ],
        ['engagement ids swapped', evidenceSet({ manifest: { engagementId: 'cycle-2025' } }), ['WRONG_ENGAGEMENT snap-stock@3']],
        [
            'evidence withdrawn after review',
            evidenceSet({ evidence: [{ id: 'count-sheet', revision: 2, status: 'WITHDRAWN' }, { id: 'price-list', revision: 1, status: 'ACCEPTED' }] }),
            ['EVIDENCE_WITHDRAWN count-sheet@2'],
        ],
        [
            'two snapshot revisions',
            evidenceSet({ manifests: [evidenceSet().manifests[0], { ...evidenceSet().manifests[0], revision: 4 }] }),
            ['TWO_SNAPSHOT_REVISIONS snap-stock@3, snap-stock@4'],
        ],
    ];
    it.each(cases)('refuses %s, by name', (_name, set, expected) => {
        expect(refusalsOf(set)).toEqual(expected);
    });

    it('names every reason at once, and every code it can give is tested above', () => {
        const all = refusalsOf(evidenceSet({
            engagement: { status: 'COMPLETE' },
            manifest: { clientId: 'client-other', files: main },
            files: { 'main.csv': OTHER_STORE },
            evidence: [{ id: 'count-sheet', revision: 2, status: 'WITHDRAWN' }],
        }));
        expect(all).toEqual(['ENGAGEMENT_NOT_ACTIVE COMPLETE', 'EVIDENCE_WITHDRAWN count-sheet@2', 'WRONG_CLIENT snap-stock@3', 'FILE_CHANGED main.csv']);
        const tested = new Set(cases.flatMap(([, , refusals]) => refusals.map((r) => r.split(' ')[0])));
        expect([...tested].sort()).toEqual([...OFFLINE_REFUSAL_CODES].sort());
    });

    it('takes a superseded draft beside the released revision for what it is', () => {
        const [released] = evidenceSet().manifests;
        expect(snapshotOf(evidenceSet({ manifests: [{ ...released, revision: 2, status: 'WITHDRAWN' }, released] })).revision).toBe(3);
    });

    it('reads whole numbers only, past what a float can hold', () => {
        expect(wholeNumber('900719925474099301')).toBe(BigInt('900719925474099301'));
        expect(wholeNumber('-5')).toBe(BigInt(-5));
        for (const text of ['', '6.0', '1e3', ' 6', '+6', '1234567890123456789']) expect(wholeNumber(text)).toBeNull();
    });
});

describe('the difference', () => {
    const sample = (lines: OfflineSample['lines']): OfflineSample => ({ reviewerRevision: 7, lines });
    const counted = (lineId: string, units: string, evidenceIds = ['count-sheet']) => ({ lineId, count: { units, revision: 1 }, evidenceIds });

    it('shows one unit and EUR 60 for six in the book against five counted, and leaves the snapshot as it was', () => {
        const set = deepFreeze(evidenceSet());
        const before = JSON.stringify(set);
        const result = compareOfflineCounts(snapshotOf(set), deepFreeze(sample([counted('L1', '5')])));
        expect(result).toEqual({
            ok: true,
            lines: [{
                lineId: 'L1', itemCode: 'CHAIR', status: 'COUNTED',
                bookUnits: BigInt(6), bookValueCents: BigInt(36000), countedUnits: BigInt(5),
                quantityDifference: BigInt(1), quantityValueCents: BigInt(6000), pricingValueCents: BigInt(0),
                snapshotRevision: 3, countRevision: 1, reviewerRevision: 7, evidence: [{ id: 'count-sheet', revision: 2 }],
            }],
            unknown: 0,
            totals: { quantityValueCents: BigInt(6000), pricingValueCents: BigInt(0) },
        });
        expect(JSON.stringify(set)).toBe(before);
        expect(refusalsOf(set)).toEqual([]);
    });

    it('keeps the value a count explains apart from the value a price does', () => {
        const result = compareOfflineCounts(snapshotOf(), sample([counted('L2', '2', ['count-sheet', 'price-list'])]));
        // Both desks are there: no units differ, and EUR 5 of the line is not units times cost.
        expect(result).toMatchObject({ lines: [{ quantityDifference: BigInt(0), quantityValueCents: BigInt(0), pricingValueCents: BigInt(500) }] });
    });

    it('shows more counted than booked as below zero', () => {
        expect(compareOfflineCounts(snapshotOf(), sample([counted('L1', '8')]))).toMatchObject({
            lines: [{ quantityDifference: BigInt(-2), quantityValueCents: BigInt(-12000) }],
        });
    });

    it('leaves a line nobody counted unknown, never zero, and out of the totals', () => {
        const uncounted = { lineId: 'L3', count: null, evidenceIds: [] };
        const mixed = compareOfflineCounts(snapshotOf(), sample([counted('L1', '5'), uncounted]));
        expect(mixed).toMatchObject({ ok: true, unknown: 1, totals: { quantityValueCents: BigInt(6000) } });
        const line = mixed.ok ? mixed.lines[1] : null;
        expect(line).toMatchObject({ lineId: 'L3', status: 'UNKNOWN', bookUnits: BigInt(10) });
        expect(line).not.toHaveProperty('quantityDifference');
        // A count of none is a count: ten missing, not unknown.
        expect(compareOfflineCounts(snapshotOf(), sample([counted('L3', '0')]))).toMatchObject({ unknown: 0, lines: [{ quantityDifference: BigInt(10) }] });
        // Nothing counted at all: no figure.
        expect(compareOfflineCounts(snapshotOf(), sample([uncounted]))).toMatchObject({ ok: true, unknown: 1, totals: null });
    });

    it('refuses a sample that cannot be compared, naming every line', () => {
        const refusals = (lines: OfflineSample['lines']) => {
            const result = compareOfflineCounts(snapshotOf(), sample(lines));
            return result.ok ? [] : result.refusals.map((r) => `${r.code} ${r.subject}`);
        };
        expect(refusals([])).toEqual(['SAMPLE_EMPTY snap-stock']);
        expect(refusals([counted('L1', '5'), counted('L1', '6'), counted('L9', '1'), counted('L2', '1.5'), counted('L3', '-1', ['nobody-sent-it'])])).toEqual([
            'LINE_SAMPLED_TWICE L1', 'LINE_NOT_IN_SNAPSHOT L9', 'COUNT_UNREADABLE L2', 'COUNT_UNREADABLE L3', 'EVIDENCE_NOT_IN_SET nobody-sent-it',
        ]);
    });
});
