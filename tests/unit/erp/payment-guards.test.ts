/** The database's own payment and cash refusals as typed errors (P21). */
import { strictMock } from '../../helpers/strict-mock';

const denied: unknown[] = [];
jest.mock('@/lib/audit', () =>
    strictMock('@/lib/audit', jest.requireActual('@/lib/audit'), { appendAuditEntry: jest.fn(async (e: unknown) => { denied.push(e); }) }),
);

import * as fs from 'fs';
import * as path from 'path';
import { paymentAudit, refuseOwnPayment, rethrowPaymentGuard } from '@/app-layer/usecases/erp/payment-guards';
import { makeRequestContext } from '../../helpers/make-context';

const thrownBy = (err: unknown): { status?: number; details?: { reason?: string } } => {
    try { rethrowPaymentGuard(err); } catch (e) { return e as never; }
};
const raised = (code: string) => new Error(`Raw query failed. Code: P0001. Message: ${code}: refused`);

/** Raised on a journal, not on these records: `journals.ts` types it. */
const JOURNAL_CODES = ['ERP_CASH_BOX_ACCOUNT'];

/** Every code a P21 trigger raises, from the migrations themselves. */
const triggerCodes = (): string[] => {
    const root = path.resolve(__dirname, '../../../prisma/migrations');
    const files = fs.readdirSync(root).filter((d) => /^202612241[89]\d+_erp_(payment|cash)/.test(d)).map((d) => fs.readFileSync(path.join(root, d, 'migration.sql'), 'utf8'));
    return [...new Set(files.flatMap((sql) => [...sql.replace(/--.*$/gm, '').matchAll(/(ERP_(?:PAY|CASH)[A-Z_]+):/g)].map((m) => m[1])))].sort();
};

describe('a refusal the database makes', () => {
    it('is told by its reason, never as a server error', () => {
        expect(thrownBy(raised('ERP_PAYMENT_BATCH_FIXED'))).toMatchObject({ status: 409, details: { reason: 'ERP_PAYMENT_BATCH_FIXED' } });
        expect(thrownBy(raised('ERP_PAYMENT_ITEM_INVALID'))).toMatchObject({ status: 400, details: { reason: 'ERP_PAYMENT_ITEM_INVALID' } });
        expect(thrownBy(raised('ERP_PAYMENT_SELF_APPROVAL'))).toMatchObject({ status: 403, details: { reason: 'ERP_PAYMENT_SELF_APPROVAL' } });
        expect(thrownBy(raised('ERP_CASH_COUNT_NOT_INDEPENDENT'))).toMatchObject({ status: 403 });
    });
    it('knows every code a payment or cash trigger raises', () => {
        const codes = triggerCodes();
        expect(codes.length).toBeGreaterThan(20);
        expect(codes.filter((c) => !JOURNAL_CODES.includes(c) && thrownBy(raised(c)).status === undefined)).toEqual([]);
    });
    it('passes anything else on as it was thrown', () => {
        const other = new Error('connection lost');
        expect(thrownBy(other)).toBe(other);
        const unknown = raised('ERP_SOMETHING_ELSE');
        expect(thrownBy(unknown)).toBe(unknown);
    });
});

it('refuses a person deciding what they prepared, and records it by id', async () => {
    await expect(refuseOwnPayment(makeRequestContext('ADMIN'), 'ErpPaymentBatch', 'batch-1')).rejects.toMatchObject({ status: 403, details: { reason: 'ERP_PAYMENT_SELF_APPROVAL' } });
    expect(denied).toEqual([expect.objectContaining({ action: 'AUTHZ_DENIED', entity: 'ErpPaymentBatch', entityId: 'batch-1', userId: 'user-1' })]);
});

it('shapes an audit row as a custom event', () => {
    expect(paymentAudit('erp_payment_batch_created', { bookId: 'b1' })).toEqual({ category: 'custom', event: 'erp_payment_batch_created', bookId: 'b1' });
});
