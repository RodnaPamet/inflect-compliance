/**
 * Inflect Business P14.3 — the pure routing rules: pricing, the source hash,
 * the route in force, holds and the preview journal.
 */
import {
    contractFor,
    correctedRevision,
    correctsExternalDocument,
    holdFor,
    type EarlierRevision,
    type ErpIssuerCode,
    previewSaleJournal,
    priceSale,
    routeInForce,
    sourceContentHash,
    takesReferenceAfterReview,
    vatOf,
} from '@/lib/erp/routing';

describe('erp routing rules', () => {
    test('VAT rounds half away from zero per line', () => {
        expect(vatOf(1000, 2000)).toBe(200);
        expect(vatOf(25, 2000)).toBe(5);
        expect(vatOf(-25, 2000)).toBe(-5);
        expect(vatOf(3, 2000)).toBe(1); // 0.6 → 1
        expect(vatOf(2, 2000)).toBe(0); // 0.4 → 0
        expect(vatOf(1000, 0)).toBe(0);
    });

    test('a sale is priced per line and grouped by rate', () => {
        const p = priceSale([
            { label: 'a', netMinor: 1000, vatRateBp: 2000 },
            { label: 'b', netMinor: 500, vatRateBp: 900 },
            { label: 'c', netMinor: 3, vatRateBp: 2000 },
        ]);
        expect(p).toEqual({
            netMinor: 1503,
            vatMinor: 246,
            grossMinor: 1749,
            byRate: [
                { vatRateBp: 2000, netMinor: 1003, vatMinor: 201 },
                { vatRateBp: 900, netMinor: 500, vatMinor: 45 },
            ],
        });
    });

    test('the source hash covers every field and nothing else', () => {
        const base = {
            sourceKind: 'NATIVE_ORDER' as const,
            sourceRef: 'SO-1',
            sourceRevision: 1,
            contractVersion: 'erp-source/1',
            documentDay: '2026-03-01',
            currency: 'EUR',
            lines: [{ label: 'a', netMinor: 1000, vatRateBp: 2000 }],
        };
        const h = sourceContentHash(base);
        expect(h).toMatch(/^[0-9a-f]{64}$/);
        expect(sourceContentHash({ ...base })).toBe(h);
        expect(sourceContentHash({ ...base, sourceRevision: 2 })).not.toBe(h);
        expect(sourceContentHash({ ...base, documentDay: '2026-03-02' })).not.toBe(h);
        expect(sourceContentHash({ ...base, lines: [{ label: 'a', netMinor: 1001, vatRateBp: 2000 }] })).not.toBe(h);
    });

    test('each kind has one contract', () => {
        expect(contractFor('NATIVE_ORDER')).toBe('erp-source/1');
        expect(contractFor('MANUAL_ENTRY')).toBe('erp-source/1');
        expect(contractFor('CRM_INVOICE_REQUEST')).toBe('crm-invoice-request/1');
    });

    test('the route in force is the latest that began on or before the day', () => {
        const routes = [
            { id: 'r1', effectiveFrom: '2026-01-01', issuer: 'EXTERNAL_HANDOFF' as const, revision: 1 },
            { id: 'r2', effectiveFrom: '2026-04-01', issuer: 'NATIVE_ERP' as const, revision: 2 },
        ];
        expect(routeInForce(routes, '2025-12-31')).toBeNull();
        expect(routeInForce(routes, '2026-03-31')?.id).toBe('r1');
        expect(routeInForce(routes, '2026-04-01')?.id).toBe('r2');
        expect(routeInForce([...routes].reverse(), '2026-05-01')?.id).toBe('r2');
    });

    const rev = (issuer: ErpIssuerCode, status: EarlierRevision['status'] = 'ROUTED', reviewCode: string | null = null): EarlierRevision => ({ issuer, status, reviewCode });

    test('holds: a closed period first, then a revision crossing the cutover', () => {
        expect(holdFor({ periodStatus: 'CLOSED', earlier: [], issuer: 'NATIVE_ERP' })).toBe('LATE_PRIOR_PERIOD');
        expect(holdFor({ periodStatus: 'CLOSED', earlier: [rev('EXTERNAL_HANDOFF')], issuer: 'NATIVE_ERP' })).toBe('LATE_PRIOR_PERIOD');
        expect(holdFor({ periodStatus: 'OPEN', earlier: [rev('EXTERNAL_HANDOFF')], issuer: 'NATIVE_ERP' })).toBe('CROSSES_CUTOVER');
        expect(holdFor({ periodStatus: 'OPEN', earlier: [rev('NATIVE_ERP')], issuer: 'NATIVE_ERP' })).toBeNull();
        expect(holdFor({ periodStatus: 'OPEN', earlier: [], issuer: 'EXTERNAL_HANDOFF' })).toBeNull();
    });

    test('a voided revision in between does not hide what the next one corrects', () => {
        const earlier = [rev('NATIVE_ERP', 'REVIEWED', 'VOIDED'), rev('EXTERNAL_HANDOFF', 'EXTERNAL_CONFIRMED')];
        expect(holdFor({ periodStatus: 'OPEN', earlier, issuer: 'NATIVE_ERP' })).toBe('CROSSES_CUTOVER');
        expect(correctedRevision(earlier)?.issuer).toBe('EXTERNAL_HANDOFF');
        // A voided revision with the other issuer still holds what follows it.
        expect(holdFor({ periodStatus: 'OPEN', earlier: [rev('EXTERNAL_HANDOFF', 'REVIEWED', 'VOIDED')], issuer: 'NATIVE_ERP' })).toBe('CROSSES_CUTOVER');
    });

    test('ERP corrects an external document only when one was issued', () => {
        const corrects = (issuer: ErpIssuerCode, ...earlier: EarlierRevision[]) => correctsExternalDocument({ issuer, earlier });
        expect(corrects('NATIVE_ERP', rev('EXTERNAL_HANDOFF', 'EXTERNAL_CONFIRMED'))).toBe(true);
        expect(corrects('NATIVE_ERP', rev('EXTERNAL_HANDOFF', 'REVIEWED', 'CONFIRMED'))).toBe(true);
        expect(corrects('NATIVE_ERP', rev('EXTERNAL_HANDOFF', 'REVIEWED', 'VOIDED'))).toBe(false);
        expect(corrects('NATIVE_ERP', rev('EXTERNAL_HANDOFF', 'ROUTED'))).toBe(false);
        // Already corrected by ERP once: the next one corrects ERP's own document.
        expect(corrects('NATIVE_ERP', rev('NATIVE_ERP', 'REVIEWED', 'CONFIRMED'), rev('EXTERNAL_HANDOFF', 'EXTERNAL_CONFIRMED'))).toBe(false);
        expect(corrects('EXTERNAL_HANDOFF', rev('EXTERNAL_HANDOFF', 'EXTERNAL_CONFIRMED'))).toBe(false);
        expect(corrects('NATIVE_ERP')).toBe(false);
    });

    test('only a confirmed external hold with no reference yet takes one after its review', () => {
        const takes = (r: EarlierRevision, externalDocumentRef: string | null = null) => takesReferenceAfterReview({ ...r, externalDocumentRef });
        expect(takes(rev('EXTERNAL_HANDOFF', 'REVIEWED', 'CONFIRMED'))).toBe(true);
        expect(takes(rev('EXTERNAL_HANDOFF', 'REVIEWED', 'CONFIRMED'), 'INV-1')).toBe(false);
        expect(takes(rev('EXTERNAL_HANDOFF', 'REVIEWED', 'VOIDED'))).toBe(false);
        expect(takes(rev('NATIVE_ERP', 'REVIEWED', 'CONFIRMED'))).toBe(false);
        expect(takes(rev('EXTERNAL_HANDOFF', 'HELD_FOR_REVIEW'))).toBe(false);
        expect(takes(rev('EXTERNAL_HANDOFF', 'EXTERNAL_CONFIRMED'))).toBe(false);
    });

    test('the preview journal balances, and an unregistered book charges no VAT', () => {
        const lines = [
            { label: 'a', netMinor: 1000, vatRateBp: 2000 },
            { label: 'b', netMinor: 500, vatRateBp: 0 },
        ];
        const reg = previewSaleJournal({ lines, vatRegistered: true });
        expect(reg.balanced).toBe(true);
        expect(reg.warnings).toEqual([]);
        expect(reg.journal).toEqual([
            { account: '411', side: 'DEBIT', amountMinor: 1700 },
            { account: '703', side: 'CREDIT', amountMinor: 1000, vatRateBp: 2000 },
            { account: '703', side: 'CREDIT', amountMinor: 500, vatRateBp: 0 },
            { account: '4532', side: 'CREDIT', amountMinor: 200 },
        ]);
        const un = previewSaleJournal({ lines, vatRegistered: false });
        expect(un.balanced).toBe(true);
        expect(un.warnings).toEqual(['VAT_CHARGED_WITHOUT_REGISTRATION']);
        expect(un.priced.vatMinor).toBe(0);
        expect(un.journal.some((j) => j.account === '4532')).toBe(false);
    });
});
