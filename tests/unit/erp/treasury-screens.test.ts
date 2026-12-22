/**
 * What the ERP payment and cash screens offer (Inflect Business P21): the
 * server decides it as the usecases decide the act, so a key that does not
 * open payments, an API key and a closed book are each offered nothing.
 */
import type { RequestContext } from '@/app-layer/types';
import { erpTreasuryAffordances, mayReadErpTreasury } from '@/app-layer/usecases/erp/treasury-screens';
import { makeRequestContext } from '../../helpers/make-context';

function ctxWith(erp: Partial<Record<'payroll_view' | 'bank_view' | 'treasury_view', boolean>>, manage: boolean, over: Partial<RequestContext> = {}): RequestContext {
    const base = makeRequestContext('EDITOR', { userId: 'u-1', tenantId: 't-1', ...over });
    return {
        ...base,
        appPermissions: {
            ...base.appPermissions,
            erp_accounting: { view: true, records_manage: false, accounting_manage: manage, accounting_approve: false, filings_manage: false },
            erp: { payroll_view: false, bank_view: false, treasury_view: false, ...erp },
        },
    } as RequestContext;
}
const OPEN = { status: 'OPEN' };

describe('payments and cash', () => {
    it('open only with the accounting key and the person\'s own treasury key', () => {
        expect(mayReadErpTreasury(ctxWith({ treasury_view: true }, false))).toBe(true);
        expect(mayReadErpTreasury(ctxWith({ bank_view: true, payroll_view: true }, true))).toBe(false);
        const base = ctxWith({ treasury_view: true }, true);
        const noBooks = { ...base, appPermissions: { ...base.appPermissions, erp_accounting: { ...base.appPermissions.erp_accounting, view: false } } } as RequestContext;
        expect(mayReadErpTreasury(noBooks)).toBe(false);
    });

    it('offer preparing to a person who keeps the books, in an open book', () => {
        expect(erpTreasuryAffordances(ctxWith({ treasury_view: true }, true), OPEN)).toEqual({ prepare: true, payroll: false });
        expect(erpTreasuryAffordances(ctxWith({ treasury_view: true }, false), OPEN).prepare).toBe(false);
        expect(erpTreasuryAffordances(ctxWith({ treasury_view: true }, true), { status: 'CLOSED' }).prepare).toBe(false);
        expect(erpTreasuryAffordances(ctxWith({ treasury_view: true }, true), null).prepare).toBe(false);
        expect(erpTreasuryAffordances(ctxWith({ treasury_view: true }, true, { apiKeyId: 'key-1' }), OPEN).prepare).toBe(false);
    });

    it('offer salary payments only to somebody who may read salaries', () => {
        expect(erpTreasuryAffordances(ctxWith({ treasury_view: true, payroll_view: true }, false), OPEN).payroll).toBe(true);
    });
});
