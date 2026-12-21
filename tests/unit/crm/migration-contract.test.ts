/**
 * The pure half of `inflect-crm-migration/1` (P13.1a): decimal arithmetic by
 * digits, the document digest, and the comparison that makes a migration
 * complete only when no figure differs.
 */
import { createHash } from 'crypto';
import {
    CRM_MIGRATION_CONTRACT,
    compareCrmMigrationSummaries,
    decimalToMinor,
    documentDigestInput,
    minorToDecimal,
    summarizeCrmMigrationRows,
} from '@/lib/crm/migration';

const sha = (t: string) => createHash('sha256').update(t).digest('hex');
const digits = (c: string) => (c === 'JPY' ? 0 : 2);

describe('decimals', () => {
    it('round-trips by digits, never through a float', () => {
        expect(decimalToMinor('0.1', 2) + decimalToMinor('0.2', 2)).toBe(BigInt(30));
        expect(minorToDecimal(BigInt(30), 2)).toBe('0.30');
        expect(minorToDecimal(-BigInt(5), 2)).toBe('-0.05');
        expect(decimalToMinor('1200', 0)).toBe(BigInt(1200));
        expect(minorToDecimal(BigInt('123456789012345678'), 2)).toBe('1234567890123456.78');
    });
});

describe('summary', () => {
    const rows = {
        accounts: [{ id: 'a1', ownerUserId: 'u1' }, { id: 'a2', ownerUserId: null }],
        deals: [
            { id: 'd1', ownerUserId: 'u1', amount: '10.10', currency: 'EUR' },
            { id: 'd2', ownerUserId: 'u1', amount: '0.90', currency: 'EUR' },
            { id: 'd3', ownerUserId: 'u2', amount: '500', currency: 'JPY' },
        ],
        'timeline-links': [{ id: 't1', kind: 'NOTE', accountId: 'a1', personId: null, leadId: null }],
        documents: [{ id: 'doc2', sha256: 'bb', sizeBytes: 3 }, { id: 'doc1', sha256: 'aa', sizeBytes: 4 }],
    };

    it('recomputes counts, owners, totals and the document digest', () => {
        const s = summarizeCrmMigrationRows(rows, digits, sha);
        expect(s.contract).toBe(CRM_MIGRATION_CONTRACT);
        expect(s.counts).toMatchObject({ accounts: 2, deals: 3, leads: 0, 'timeline-links': 1, documents: 2 });
        expect(s.owners.accounts).toEqual({ u1: 1, '-': 1 });
        expect(s.currencyTotals.deals).toEqual({ EUR: '11.00', JPY: '500' });
        expect(s.documents).toEqual({ count: 2, totalBytes: 7, digest: sha('doc1:aa\ndoc2:bb') });
        expect(documentDigestInput([{ id: 'b', sha256: '2' }, { id: 'a', sha256: '1' }])).toBe('a:1\nb:2');
    });

    it('is complete only when nothing differs, and names each difference', () => {
        const s = summarizeCrmMigrationRows(rows, digits, sha);
        expect(compareCrmMigrationSummaries(s, s)).toEqual([]);
        const fewer = summarizeCrmMigrationRows({ ...rows, documents: rows.documents.slice(0, 1) }, digits, sha);
        expect(compareCrmMigrationSummaries(s, fewer).map((m) => m.path).sort()).toEqual(
            ['counts.documents', 'documents.count', 'documents.digest', 'documents.totalBytes'].sort(),
        );
        const otherContract = { ...s, contract: 'inflect-crm-migration/2' } as unknown as typeof s;
        expect(compareCrmMigrationSummaries(s, otherContract)).toEqual([
            { path: 'contract', expected: CRM_MIGRATION_CONTRACT, actual: 'inflect-crm-migration/2' },
        ]);
    });
});
