/**
 * What is still to be proposed for a liability of a declared month (Inflect
 * Business P24): the whole less what stands, never a sum of runs.
 */
import { DECLARED_LIABILITIES, DECLARED_TOTALS_MIN, declarationPaymentKey, monthOfPaymentKey, planDeclarationPayment, tellsOnePersonsPay, type AskedAmount } from '@/lib/erp/declarations/payments';
import { PAY_RUN_SHARED_TOTALS_MIN } from '@/app-layer/usecases/erp/hr/payroll/run-records';
import { releaseChannelsOf } from '@/lib/erp/payments';

const asked = (revision: number, amountMinor: number, status = 'PROPOSED', over: Partial<AskedAmount> = {}): AskedAmount => ({ id: `o${revision}`, version: 1, revision, status, amountMinor, heldMinor: 0, settledMinor: 0, ...over });

describe('what a declared liability still asks for', () => {
    it('proposes the whole when nothing stands', () => {
        expect(planDeclarationPayment(12_345, [])).toMatchObject({ outcome: 'TO_PROPOSE', differenceMinor: 12_345, carriedMinor: 0, nextRevision: 1, withdrawable: [] });
    });

    it('proposes nothing for the same total again, whether the amount waits, is approved or was paid', () => {
        for (const a of [asked(1, 500), asked(1, 500, 'APPROVED'), asked(1, 500, 'APPROVED', { settledMinor: 500 })]) {
            expect(planDeclarationPayment(500, [a])).toMatchObject({ outcome: 'COVERED', differenceMinor: 0 });
        }
        expect(planDeclarationPayment(0, [])).toMatchObject({ outcome: 'NOTHING_DUE' });
    });

    it('proposes only what a later declaration added, as the next revision', () => {
        expect(planDeclarationPayment(700, [asked(1, 500, 'APPROVED', { settledMinor: 500 }), asked(2, 50)])).toMatchObject({ outcome: 'TO_PROPOSE', differenceMinor: 150, nextRevision: 3 });
    });

    it('counts a withdrawn or rejected amount only for what was paid of it', () => {
        expect(planDeclarationPayment(500, [asked(1, 500, 'REJECTED')])).toMatchObject({ outcome: 'TO_PROPOSE', differenceMinor: 500, nextRevision: 2 });
        expect(planDeclarationPayment(500, [asked(1, 500, 'WITHDRAWN', { settledMinor: 200 })])).toMatchObject({ outcome: 'TO_PROPOSE', differenceMinor: 300 });
    });

    it('reports what stands beyond the new total, and offers only amounts no payment holds', () => {
        const plan = planDeclarationPayment(400, [asked(1, 500, 'APPROVED', { settledMinor: 500 }), asked(2, 100, 'APPROVED', { heldMinor: 100 }), asked(3, 60), asked(4, 40, 'REJECTED')]);
        expect(plan).toMatchObject({ outcome: 'OVERPAID', differenceMinor: -260, withdrawable: [{ id: 'o3', version: 1 }] });
    });
});

describe('which declared amounts tell what one person earns', () => {
    it('keeps to the number payroll withholds totals under', () => {
        expect(DECLARED_TOTALS_MIN).toBe(PAY_RUN_SHARED_TOTALS_MIN);
    });

    it('hides a month of fewer than three people, and a later difference of one or two records', () => {
        expect(tellsOnePersonsPay({ peopleCount: 2, sequence: 1, recordCount: 2 }, false)).toBe(true);
        expect(tellsOnePersonsPay({ peopleCount: 3, sequence: 1, recordCount: 3 }, false)).toBe(false);
        expect(tellsOnePersonsPay({ peopleCount: 9, sequence: 2, recordCount: 1 }, true)).toBe(true);
        expect(tellsOnePersonsPay({ peopleCount: 9, sequence: 2, recordCount: 3 }, true)).toBe(false);
        // The whole of a month nobody proposed before says nothing about one person.
        expect(tellsOnePersonsPay({ peopleCount: 9, sequence: 2, recordCount: 1 }, false)).toBe(false);
    });
});

describe('the key and the channel', () => {
    it('reads back the month a key names, and no other key', () => {
        for (const l of DECLARED_LIABILITIES) {
            expect(monthOfPaymentKey(declarationPaymentKey('CONTRIBUTIONS', '2026-08', l))).toEqual({ kind: 'CONTRIBUTIONS', periodLabel: '2026-08', liability: l });
        }
        for (const other of ['', 'decl:OTHER:2026-08:INCOME_TAX', 'decl:TAX:2026-08', 'decl:TAX:2026-08:INCOME_TAX:x', 'salary:1']) expect(monthOfPaymentKey(other)).toBeNull();
    });

    it('takes the bank file from any batch paying the tax authority', () => {
        expect(releaseChannelsOf('PAYROLL')).toContain('BANK_FILE');
        expect(releaseChannelsOf('PAYROLL', true)).not.toContain('BANK_FILE');
        expect(releaseChannelsOf('SUPPLIER', true)).not.toContain('BANK_FILE');
    });
});
