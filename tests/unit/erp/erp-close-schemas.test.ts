/**
 * What a close request may carry (Inflect Business P18.2): nothing beyond the
 * named fields, amounts as text, and codes from the closed lists.
 */
import {
    ErpCloseAdjustmentBody, ErpCloseDecisionBody, ErpCloseImportBody, ErpCloseListQuery, ErpCloseStartBody, ErpCloseVersionBody, ErpPeriodReopeningBody,
} from '@/app-layer/schemas/erp/close.schemas';

const commandId = 'command-1';
const start = { periodCode: '2026-01', commandId };
const imported = {
    periodCode: '2026-01', sourceCode: 'BANK', asOfDay: '2026-01-31', balances: [{ accountCode: '503', balance: '10.00' }], pending: [], evidenceReference: 'STMT-1', commandId,
};
const reopening = { periodCode: '2026-01', periodVersion: 2, requestCode: 'LATE_DOCUMENT', evidenceReference: 'REQ-1', commandId };
const entry = { adjustmentKind: 'ACCRUAL', reversesOn: '2026-02-01', evidenceReference: 'ACC-1', commandId, lines: [
    { accountCode: '602', side: 'DEBIT', amount: '1.00' }, { accountCode: '498', side: 'CREDIT', amount: '1.00' },
] };

it('takes each request as it is meant', () => {
    expect(ErpCloseStartBody.safeParse(start).success).toBe(true);
    expect(ErpCloseImportBody.safeParse(imported).success).toBe(true);
    expect(ErpPeriodReopeningBody.safeParse(reopening).success).toBe(true);
    expect(ErpCloseAdjustmentBody.safeParse(entry).success).toBe(true);
    expect(ErpCloseListQuery.parse({ limit: '20' })).toEqual({ limit: 20 });
});

it.each([
    ['a workspace', ErpCloseStartBody, { ...start, tenantId: 't' }],
    ['a run status', ErpCloseVersionBody, { expectedVersion: 1, closeStatus: 'LOCKED' }],
    ['an approver', ErpCloseDecisionBody, { decision: 'APPROVE', expectedVersion: 1, decidedByUserId: 'u' }],
    ['a preparer in a balance', ErpCloseImportBody, { ...imported, balances: [{ accountCode: '503', balance: '1', preparedBy: 'u' }] }],
    ['computed figures in an entry', ErpCloseAdjustmentBody, { ...entry, differences: [] }],
])('refuses %s in the body', (_what, schema, body) => expect(schema.safeParse(body).success).toBe(false));

it.each([
    ['a month that does not exist', ErpCloseStartBody, { ...start, periodCode: '2026-13' }],
    ['a source ERP keeps itself', ErpCloseImportBody, { ...imported, sourceCode: 'RECEIVABLES' }],
    ['an import that states nothing', ErpCloseImportBody, { ...imported, balances: [] }],
    ['an amount as a number', ErpCloseImportBody, { ...imported, balances: [{ accountCode: '503', balance: 10 }] }],
    ['a reason outside the list', ErpPeriodReopeningBody, { ...reopening, requestCode: 'BECAUSE' }],
    ['a period without its version', ErpPeriodReopeningBody, { ...reopening, periodVersion: undefined }],
    ['an entry kind outside the list', ErpCloseAdjustmentBody, { ...entry, adjustmentKind: 'PLUG' }],
])('refuses %s', (_what, schema, body) => expect(schema.safeParse(body).success).toBe(false));
