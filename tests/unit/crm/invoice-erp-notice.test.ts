/**
 * Settling an invoice ERP issued for an entry that could not take it: which
 * choice finance may make in which state, spelled out, and the route in front of
 * it. What the usecase does is proved against the database in
 * `tests/integration/crm-erp-invoice-also-issued.test.ts`.
 */
import { strictMock } from '../../helpers/strict-mock';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const getTenantCtxMock = jest.fn<any, [unknown, unknown]>();
jest.mock('@/app-layer/context', () => ({
    getTenantCtx: (params: unknown, req: unknown) => getTenantCtxMock(params, req),
}));
jest.mock('@/lib/audit', () =>
    strictMock('@/lib/audit', jest.requireActual('@/lib/audit'), {
        appendAuditEntryOrQueue: jest.fn(async () => ({ recorded: 'chain' as const, auditId: 'audit-x' })),
        appendAuditEntry: jest.fn(async () => ({ id: 'audit-x', entryHash: 'hash-x', previousHash: null })),
    }),
);
const settleMock = jest.fn();
jest.mock('@/app-layer/usecases/crm/invoice-erp-notices', () => ({
    ...jest.requireActual('@/app-layer/usecases/crm/invoice-erp-notices'),
    settleCrmInvoiceErpNotice: (...args: unknown[]) => settleMock(...args),
}));

import { NextRequest } from 'next/server';
import { getPermissionsForRole } from '@/lib/permissions';
import { CRM_ERP_NOTICE_SETTLE_CODES, erpNoticeOptions, erpNoticeRefusal, type ErpNoticeFacts } from '@/lib/crm/invoice-erp-notice';
import { erpNoticeFacts, toErpNoticeView, type ErpNoticeRow } from '@/app-layer/usecases/crm/invoice-erp-notice-view';
import { POST } from '@/app/api/t/[tenantSlug]/crm/finance/intents/[intentId]/also-issued/route';

const facts = (over: Partial<ErpNoticeFacts> = {}): ErpNoticeFacts => ({
    intentStatus: 'ISSUING', sameFigures: true, attemptOpen: false, effectiveSource: null, restoreHeld: false, ...over,
});

describe('what finance may choose', () => {
    it.each<[string, Partial<ErpNoticeFacts>, string[]]>([
        ['every attempt ended without an invoice', {}, ['ERP_INVOICE_STANDS', 'OTHER']],
        ['an attempt’s outcome is unknown', { attemptOpen: true }, ['OTHER']],
        ['ERP’s figures are not the entry’s', { sameFigures: false }, ['OTHER']],
        ['held for other figures', { intentStatus: 'HELD', sameFigures: false }, ['OTHER']],
        ['another number waits in review', { intentStatus: 'IN_REVIEW', effectiveSource: 'MANUAL' }, ['OTHER']],
        ['the book issued the entry’s invoice', { intentStatus: 'LINKED', effectiveSource: 'PROVIDER' }, ['LINKED_INVOICE_STANDS', 'OTHER']],
        ['CRM is held after a restore, being issued', { restoreHeld: true }, ['OTHER']],
        ['CRM is held after a restore, linked', { restoreHeld: true, intentStatus: 'LINKED', effectiveSource: 'MANUAL' }, ['LINKED_INVOICE_STANDS', 'OTHER']],
        ['a number was typed', { intentStatus: 'LINKED', effectiveSource: 'MANUAL' }, ['ERP_INVOICE_STANDS', 'LINKED_INVOICE_STANDS', 'OTHER']],
    ])('%s', (_name, over, options) => {
        expect(erpNoticeOptions(facts(over))).toEqual(options);
        expect(CRM_ERP_NOTICE_SETTLE_CODES.filter((c) => erpNoticeRefusal(c, facts(over)) === null)).toEqual(options);
    });
});

describe('POST …/finance/intents/:id/also-issued', () => {
    const body = { noticeId: 'n1', settleCode: 'ERP_INVOICE_STANDS', expectedVersion: 3 };
    const post = (b: unknown, headers: Record<string, string> = {}) => POST(
        new NextRequest('http://localhost/api/t/acme/crm/finance/intents/i1/also-issued', {
            method: 'POST', body: JSON.stringify(b), headers: { 'content-type': 'application/json', ...headers },
        }),
        { params: Promise.resolve({ tenantSlug: 'acme', intentId: 'i1' }) },
    );
    const as = (finance_review: boolean) => {
        const base = getPermissionsForRole('EDITOR');
        getTenantCtxMock.mockResolvedValue({
            requestId: 'r', userId: 'u', tenantId: 't', tenantSlug: 'acme', role: 'EDITOR', heldModules: ['CRM'],
            permissions: { canRead: true, canWrite: true, canAdmin: false, canAudit: false, canExport: false },
            appPermissions: { ...base, crm: { ...base.crm, finance_review } },
        });
    };
    beforeEach(() => {
        settleMock.mockReset().mockImplementation(async (_c, _i, input: { commandId: string }) => ({ outcome: 'LINKED', replayed: input.commandId === 'seen-before-1' }));
        as(true);
    });

    it('asks crm.finance_review before the usecase', async () => {
        as(false);
        expect((await post({ ...body, commandId: 'command-1' })).status).toBe(403);
        expect(settleMock).not.toHaveBeenCalled();
    });

    it('answers 201, 200 for the same command again, and needs a command id', async () => {
        expect((await post({ ...body, commandId: 'command-1' })).status).toBe(201);
        expect(settleMock).toHaveBeenLastCalledWith(expect.anything(), 'i1', { ...body, commandId: 'command-1' });
        expect((await post(body, { 'idempotency-key': 'seen-before-1' })).status).toBe(200);
        expect((await post(body)).status).toBe(400);
    });

    it('refuses what a body may not say: ERP’s own void, an amount, a status, a workspace', async () => {
        for (const extra of [{ settleCode: 'ERP_VOIDED' }, { grossMinor: 1 }, { status: 'LINKED' }, { tenantId: 'b' }, { settledAt: '2026-12-31' }]) {
            expect((await post({ ...body, commandId: 'command-1', ...extra })).status).toBe(400);
        }
        expect(settleMock).not.toHaveBeenCalled();
    });
});

describe('what a reader is given of one', () => {
    const row: ErpNoticeRow = {
        id: 'n1', intentId: 'i1', issuerDocumentId: 'doc-1', issuerBookId: 'book-1', documentNumber: '0000000042', issueDay: '2027-02-27',
        currency: 'EUR', grossMinor: 480_000, contentDigest: 'd', intentStatus: 'ISSUING', receivedAt: new Date('2027-02-28T12:00:00Z'),
        settleCode: null, settledAt: null, settledByUserId: null, settleNote: null, settleCommandId: null, settleCommandFingerprint: null,
    };
    const facts = erpNoticeFacts(row, { status: 'ISSUING', currency: 'EUR', grossMinor: 480_000 }, false, null, false);

    it('compares the currency as well as the amount', () => {
        expect(facts.sameFigures).toBe(true);
        expect(erpNoticeFacts(row, { status: 'ISSUING', currency: 'USD', grossMinor: 480_000 }, false, null, false).sameFigures).toBe(false);
        expect(erpNoticeFacts(row, { status: 'ISSUING', currency: 'EUR', grossMinor: 479_999 }, false, null, false).sameFigures).toBe(false);
    });

    it('names the invoice to a seller with no amount, no comparison, no note and nothing to choose', () => {
        const seen = toErpNoticeView({ ...row, settleNote: 'finance only' }, facts, false);
        expect(seen).toMatchObject({ documentNumber: '0000000042', issueDay: '2027-02-27', currency: null, grossMinor: null, sameFigures: null, note: null, options: [] });
        expect(JSON.stringify(seen)).not.toMatch(/480000|EUR|finance only|doc-1|book-1/);
    });

    it('gives finance the amount and the choices, and no choice once it is settled', () => {
        expect(toErpNoticeView(row, facts, true)).toMatchObject({ currency: 'EUR', grossMinor: 480_000, sameFigures: true, options: erpNoticeOptions(facts) });
        const settled = { ...row, settleCode: 'ERP_VOIDED', settledAt: new Date('2027-03-01T12:00:00Z') };
        expect(toErpNoticeView(settled, facts, true)).toMatchObject({ settleCode: 'ERP_VOIDED', settledByUserId: null, options: [] });
    });
});
