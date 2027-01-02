/**
 * P16.3a — what an issued sales document and an approved supplier bill put
 * in the ledger (the pure plan; the integration suite posts them).
 */
import { convertMinor } from '@/lib/erp/ledger';
import { euroPerUnit, saleInEuro, vatOf } from '@/lib/erp/pricing';
import { billPostingPlan, salesPostingPlan, type PlannedPosting } from '@/lib/erp/document-posting';

const accounts = { receivable: '411', revenue: '703', vat: '4532', accrual: '499' };
const invoice = {
    kind: 'INVOICE' as const, advance: false, taxPointDay: '2026-02-10', documentNumber: '0000000001', customerId: 'cust-1',
    currency: 'EUR', netMinor: 40000, vatMinor: 8000, grossMinor: 48000,
};

function sums(p: PlannedPosting): Record<string, number> {
    const out: Record<string, number> = {};
    for (const l of p.lines) {
        const minor = Math.round(Number(l.amount) * 100);
        out[l.accountCode] = (out[l.accountCode] ?? 0) + (l.side === 'DEBIT' ? minor : -minor);
    }
    return out;
}

function balanced(p: PlannedPosting): boolean {
    return Object.values(sums(p)).reduce((a, b) => a + b, 0) === 0;
}

describe('sales posting plan', () => {
    test('release gate: four units at €100 with €80 VAT bill €480 receivable, €400 revenue, €80 output tax at once', () => {
        const r = salesPostingPlan(invoice, accounts, invoice.taxPointDay);
        if (!('plan' in r)) throw new Error(r.refused);
        expect(r.plan).toHaveLength(1);
        const [billing] = r.plan;
        expect(billing).toMatchObject({ effectType: 'BILLING', entryDate: '2026-02-10', subledger: 'RECEIVABLE', alsoKeeps: ['VAT'] });
        expect(sums(billing)).toEqual({ '411': 48000, '703': -40000, '4532': -8000 });
        expect(billing.lines.find((l) => l.accountCode === '411')).toMatchObject({ customerId: 'cust-1', documentRef: '0000000001', amount: '480.00' });
        expect(balanced(billing)).toBe(true);
    });

    test('revenue earned before billing is accrued, then cleared on billing', () => {
        const r = salesPostingPlan(invoice, accounts, '2026-01-31');
        if (!('plan' in r)) throw new Error(r.refused);
        expect(r.plan.map((p) => [p.effectType, p.entryDate])).toEqual([['RECOGNITION', '2026-01-31'], ['BILLING', '2026-02-10']]);
        expect(sums(r.plan[0])).toEqual({ '499': 40000, '703': -40000 });
        expect(sums(r.plan[1])).toEqual({ '411': 48000, '499': -40000, '4532': -8000 });
        expect(r.plan.every(balanced)).toBe(true);
    });

    test('revenue earned after billing is deferred, then recognised', () => {
        const r = salesPostingPlan(invoice, accounts, '2026-03-15');
        if (!('plan' in r)) throw new Error(r.refused);
        expect(r.plan.map((p) => [p.effectType, p.entryDate])).toEqual([['BILLING', '2026-02-10'], ['RECOGNITION', '2026-03-15']]);
        expect(sums(r.plan[0])).toEqual({ '411': 48000, '499': -40000, '4532': -8000 });
        expect(sums(r.plan[1])).toEqual({ '499': 40000, '703': -40000 });
        expect(r.plan[1]).toMatchObject({ subledger: 'NONE', alsoKeeps: [] });
    });

    test('a credit note mirrors an invoice; an advance bills to the advances account', () => {
        const r = salesPostingPlan({ ...invoice, kind: 'CREDIT_NOTE', netMinor: 10000, vatMinor: 2000, grossMinor: 12000 }, accounts, invoice.taxPointDay);
        if (!('plan' in r)) throw new Error(r.refused);
        expect(sums(r.plan[0])).toEqual({ '411': -12000, '703': 10000, '4532': 2000 });
        const a = salesPostingPlan({ ...invoice, advance: true }, accounts, invoice.taxPointDay);
        if (!('plan' in a)) throw new Error(a.refused);
        expect(a.plan).toHaveLength(1);
        expect(sums(a.plan[0])).toEqual({ '411': 48000, '499': -40000, '4532': -8000 });
    });

    test('refusals: missing VAT or accrual account, recognition on a note, totals that do not add up', () => {
        expect(salesPostingPlan(invoice, { ...accounts, vat: null }, invoice.taxPointDay)).toEqual({ refused: 'ERP_POSTING_VAT_ACCOUNT_MISSING' });
        expect(salesPostingPlan(invoice, { ...accounts, accrual: null }, '2026-03-01')).toEqual({ refused: 'ERP_POSTING_ACCRUAL_ACCOUNT_MISSING' });
        expect(salesPostingPlan({ ...invoice, advance: true }, { ...accounts, accrual: null }, invoice.taxPointDay)).toEqual({ refused: 'ERP_POSTING_ACCRUAL_ACCOUNT_MISSING' });
        expect(salesPostingPlan({ ...invoice, kind: 'DEBIT_NOTE' }, accounts, '2026-03-01')).toEqual({ refused: 'ERP_POSTING_RECOGNITION_NOT_AN_INVOICE' });
        expect(salesPostingPlan({ ...invoice, grossMinor: 48001 }, accounts, invoice.taxPointDay)).toEqual({ refused: 'ERP_POSTING_TOTALS' });
        // A document without tax needs no VAT account and keeps none.
        const r = salesPostingPlan({ ...invoice, vatMinor: 0, grossMinor: 40000 }, { ...accounts, vat: null }, invoice.taxPointDay);
        if (!('plan' in r)) throw new Error(r.refused);
        expect(r.plan[0].alsoKeeps).toEqual([]);
        expect(sums(r.plan[0])).toEqual({ '411': 40000, '703': -40000 });
    });
});

describe('a sale in another currency', () => {
    // 400.00 + 80.00 dollars at 1.17 a euro. The print says 341.88 and 68.38 euro; the receivable of 480.00 dollars is worth 410.26.
    const eurRate = '1.17';
    const rate = euroPerUnit(eurRate);
    const vatMinor = saleInEuro([{ netMinor: 40000, vatRateBp: 2000 }], eurRate).vatMinor;
    const sale = { ...invoice, currency: 'USD', inEuro: { vatMinor, rate } };
    const inEuroSums = (p: PlannedPosting) => {
        const out: Record<string, number> = {};
        for (const l of p.lines) {
            const minor = Math.round(Number(l.amount) * 100);
            const euro = l.currency === 'EUR' ? minor : convertMinor(minor, l.rate as string);
            out[l.accountCode] = (out[l.accountCode] ?? 0) + (l.side === 'DEBIT' ? euro : -euro);
        }
        return out;
    };

    test('the customer owes dollars, and the VAT account gets the euro the document states', () => {
        const r = salesPostingPlan(sale, accounts, sale.taxPointDay);
        if (!('plan' in r)) throw new Error(r.refused);
        expect(r.plan[0].lines.find((l) => l.accountCode === '411')).toMatchObject({ amount: '480.00', currency: 'USD', rate });
        expect(inEuroSums(r.plan[0])).toEqual({ '411': 41026, '703': -(41026 - 6838), '4532': -6838 });
    });

    test('a credit note turns every side', () => {
        const r = salesPostingPlan({ ...sale, kind: 'CREDIT_NOTE' }, accounts, sale.taxPointDay);
        if (!('plan' in r)) throw new Error(r.refused);
        expect(inEuroSums(r.plan[0])).toEqual({ '411': -41026, '703': 34188, '4532': 6838 });
    });

    test('a cent of rounding falls on the revenue, never on the VAT or between the two sides', () => {
        for (let netMinor = 1; netMinor < 400; netMinor += 7) {
            const vat = vatOf(netMinor, 2000);
            const doc = { ...sale, netMinor, vatMinor: vat, grossMinor: netMinor + vat, inEuro: { rate, vatMinor: saleInEuro([{ netMinor, vatRateBp: 2000 }], eurRate).vatMinor } };
            const r = salesPostingPlan(doc, accounts, doc.taxPointDay);
            if (!('plan' in r)) throw new Error(r.refused);
            const booked = inEuroSums(r.plan[0]);
            expect(Object.values(booked).reduce((a, b) => a + b, 0)).toBe(0);
            expect(booked['4532'] ?? 0).toBe(0 - doc.inEuro.vatMinor);
        }
    });

    test('revenue earned on another day is deferred in euro', () => {
        const r = salesPostingPlan(sale, accounts, '2026-03-15');
        if (!('plan' in r)) throw new Error(r.refused);
        expect(inEuroSums(r.plan[1])).toEqual({ '499': 34188, '703': -34188 });
    });
});

describe('supplier bill posting plan', () => {
    const bill = { documentDay: '2026-02-10', billNumber: '0000001234', supplierId: 'sup-1', currency: 'EUR', netMinor: 10000, vatMinor: 2000, grossMinor: 12000 };

    test('expense and recoverable tax against one payable', () => {
        const r = billPostingPlan(bill, { expense: '602', payable: '401', vat: '4531' }, true);
        if (!('plan' in r)) throw new Error(r.refused);
        expect(r.plan).toMatchObject({ effectType: 'BILLING', subledger: 'PAYABLE', alsoKeeps: ['VAT'], entryDate: '2026-02-10' });
        expect(sums(r.plan)).toEqual({ '602': 10000, '4531': 2000, '401': -12000 });
        expect(r.plan.lines.find((l) => l.accountCode === '401')).toMatchObject({ supplierId: 'sup-1', documentRef: '0000001234' });
    });

    test('tax that is not recoverable joins the expense; recovered tax needs its account', () => {
        const r = billPostingPlan(bill, { expense: '602', payable: '401', vat: null }, false);
        if (!('plan' in r)) throw new Error(r.refused);
        expect(sums(r.plan)).toEqual({ '602': 12000, '401': -12000 });
        expect(r.plan.alsoKeeps).toEqual([]);
        expect(billPostingPlan(bill, { expense: '602', payable: '401', vat: null }, true)).toEqual({ refused: 'ERP_POSTING_VAT_ACCOUNT_MISSING' });
        expect(billPostingPlan({ ...bill, grossMinor: 1 }, { expense: '602', payable: '401', vat: '4531' }, true)).toEqual({ refused: 'ERP_POSTING_TOTALS' });
    });
});
