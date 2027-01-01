/**
 * Who may be told what a restore lost and what its checks found (Inflect
 * Business P27): a payment is the treasury's, pay is payroll's, and what a
 * person may not see is one count that names no kind.
 */
import { effectReaderOf, mayReadLostEffect, readableChecks, readableLostKinds } from '@/app-layer/usecases/erp/cutover/effect-access';
import { ERP_LOST_EFFECT_KINDS, ERP_RESTORE_CHECK_KINDS, type ErpRestoreCheck } from '@/lib/erp/restore-hold';
import { withRestrictedAccess } from '@/lib/permissions';
import { makeRequestContext } from '../../helpers/make-context';

const owner = makeRequestContext('OWNER');
const holding = (...keys: string[]) => makeRequestContext('OWNER', { appPermissions: withRestrictedAccess(owner.appPermissions, keys) });
const failed: ErpRestoreCheck[] = ERP_RESTORE_CHECK_KINDS.map((kind) => ({ kind, passed: false, codes: ['LOST_EFFECT_OPEN'] }) as unknown as ErpRestoreCheck);

describe('what an owner without the restricted keys is told', () => {
    it('names documents and filings, and neither payments nor pay', () => {
        expect(readableLostKinds(owner)).toEqual(expect.arrayContaining(['SALES_DOCUMENT', 'FILING']));
        for (const kind of ['PAYMENT_BATCH', 'DECLARATION', 'REGISTER_RECORD']) expect(mayReadLostEffect(owner, kind)).toBe(false);
    });

    it('counts the checks it leaves out only when they found something', () => {
        const { checks, withheldFailed } = readableChecks(owner, failed);
        expect(checks.map((c) => c.kind).sort()).toEqual(['DOCUMENTS', 'FILINGS', 'OBJECTS', 'STOCK']);
        expect(withheldFailed).toBe(2);
        expect(readableChecks(owner, failed.map((c) => ({ ...c, passed: true }))).withheldFailed).toBe(0);
    });
});

describe('what a restricted key adds', () => {
    it('shows payments to the treasury and pay to payroll, each alone', () => {
        const treasury = holding('erp.treasury_view');
        expect(mayReadLostEffect(treasury, 'PAYMENT_BATCH')).toBe(true);
        expect(mayReadLostEffect(treasury, 'DECLARATION')).toBe(false);
        expect(readableChecks(treasury, failed)).toMatchObject({ withheldFailed: 1 });
        const payroll = holding('erp.payroll_view');
        expect(mayReadLostEffect(payroll, 'PAYMENT_BATCH')).toBe(false);
        expect(mayReadLostEffect(payroll, 'DECLARATION')).toBe(true);
    });

    it('never gives a sickness paper to somebody with the medical key alone', () => {
        expect(effectReaderOf(holding('erp.medical_view')).MEDICAL).toBe(false);
        expect(effectReaderOf(holding('erp.medical_view', 'erp.payroll_view')).MEDICAL).toBe(true);
    });

    it('names everything to somebody who holds them all', () => {
        const all = holding('erp.treasury_view', 'erp.payroll_view', 'erp.medical_view');
        expect(readableLostKinds(all)).toEqual([...ERP_LOST_EFFECT_KINDS]);
        expect(readableChecks(all, failed)).toEqual({ checks: failed, withheldFailed: 0 });
    });
});
