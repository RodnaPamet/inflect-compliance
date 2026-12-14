/**
 * The quote's value lists and read-time rules (Inflect Business P06.1).
 *
 * The request schema's price bases are the enum's, value for value, so the
 * API neither refuses a basis the database takes nor accepts one it refuses.
 * The live statuses are the ones the one-live partial unique index names, and
 * a live revision past its last valid day reads as EXPIRED until a step
 * stamps it so.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { CrmQuotePriceBasis, CrmQuoteRevisionStatus } from '@prisma/client';
import { CRM_QUOTE_PRICE_BASIS_VALUES } from '@/app-layer/schemas/crm/quote.schemas';
import {
    effectiveRevisionStatus,
    LIVE_REVISION_STATUSES,
    quoteReference,
} from '@/app-layer/usecases/crm/quote-views';

const MIGRATION = path.join(
    __dirname,
    '../../../prisma/migrations/20261214010000_crm_quotes/migration.sql',
);

describe('quote value lists', () => {
    it('the price bases are the enum’s', () => {
        expect([...CRM_QUOTE_PRICE_BASIS_VALUES]).toEqual(Object.values(CrmQuotePriceBasis));
    });

    it('the live statuses are the ones the one-live index names', () => {
        const sql = fs.readFileSync(MIGRATION, 'utf8');
        const index = sql.match(/CREATE UNIQUE INDEX "CrmQuoteRevision_one_live_per_quote"[^;]*;/);
        expect(index).not.toBeNull();
        const named = [...(index?.[0] ?? '').matchAll(/'([A-Z_]+)'/g)].map((m) => m[1]).sort();
        expect(named).toEqual([...LIVE_REVISION_STATUSES].sort());
        for (const status of LIVE_REVISION_STATUSES) {
            expect(Object.values(CrmQuoteRevisionStatus)).toContain(status);
        }
    });
});

describe('effectiveRevisionStatus', () => {
    const today = new Date('2026-12-14T00:00:00.000Z');

    it('keeps a live revision live through its last valid day', () => {
        expect(effectiveRevisionStatus('PRESENTED', new Date('2026-12-14T00:00:00.000Z'), today)).toBe('PRESENTED');
    });

    it('reads a live revision past its last valid day as expired', () => {
        for (const status of LIVE_REVISION_STATUSES) {
            expect(effectiveRevisionStatus(status, new Date('2026-12-13T00:00:00.000Z'), today)).toBe('EXPIRED');
        }
    });

    it('never moves a revision that is no longer live', () => {
        const past = new Date('2026-01-01T00:00:00.000Z');
        expect(effectiveRevisionStatus('ACCEPTED', past, today)).toBe('ACCEPTED');
        expect(effectiveRevisionStatus('SUPERSEDED', past, today)).toBe('SUPERSEDED');
    });
});

describe('quoteReference', () => {
    it('pads to four digits and grows past them', () => {
        expect(quoteReference(1)).toBe('Q-0001');
        expect(quoteReference(12345)).toBe('Q-12345');
    });
});
