/**
 * An issued invoice's dimensions (Inflect Business P07.3b): the pure rules in
 * `src/lib/crm/invoice-status.ts`, and the two usecase modules' guards that
 * need no database (the commands' input refusals and the finance gate).
 */
const mockAssertFinance = jest.fn();
jest.mock('@/app-layer/usecases/crm/policy', () => {
    const actual = jest.requireActual('@/app-layer/usecases/crm/policy');
    return { ...actual, assertCrmFinanceReviewer: (...args: unknown[]) => mockAssertFinance(...args) };
});
const mockRun = jest.fn();
jest.mock('@/lib/db-context', () => ({
    ...jest.requireActual('@/lib/db-context'),
    runInTenantContext: (...args: unknown[]) => mockRun(...args),
}));

import {
    CRM_INVOICE_BALANCE_STALE_MS,
    CRM_INVOICE_FACT_CODES,
    CRM_INVOICE_FACT_KINDS,
    factRefusal,
    invoiceDimensions,
    isFactCodeOf,
    issuedStateOf,
    liveFacts,
    liveObservations,
    paymentDimension,
    paymentStateOf,
    withoutAmounts,
    type InvoiceBalanceObservationFacts,
    type InvoiceStatusFactFacts,
} from '@/lib/crm/invoice-status';
import {
    recordCrmInvoiceBalanceCheck,
    recordCrmInvoiceFact,
    refreshCrmInvoiceBalance,
} from '@/app-layer/usecases/crm/invoice-status';
import { CRM_INVOICE_STATUS_ROWS_MAX, toFactFacts, toObservationFacts } from '@/app-layer/usecases/crm/invoice-status-view';
import { CrmInvoiceBalanceCheckBody, CrmInvoiceFactBody } from '@/app-layer/schemas/crm/invoice-intent.schemas';
import { makeRequestContext } from '../../helpers/make-context';

const LINK = 'link-1';
const OTHER_LINK = 'link-0';
const NOW = new Date('2026-12-14T12:00:00.000Z');
const at = (iso: string) => new Date(iso);

function obs(id: string, over: Partial<InvoiceBalanceObservationFacts> = {}): InvoiceBalanceObservationFacts {
    return {
        id,
        linkId: LINK,
        observationSource: 'CONNECTION_READ',
        currency: 'EUR',
        amountMinor: 480_000,
        unpaidMinor: 480_000,
        sourceTimestamp: at('2026-12-14T09:00:00.000Z'),
        observedAt: at('2026-12-14T09:00:01.000Z'),
        correctsObservationId: null,
        ...over,
    };
}

function fact(id: string, kind: InvoiceStatusFactFacts['factKind'], over: Partial<InvoiceStatusFactFacts> = {}): InvoiceStatusFactFacts {
    return {
        id,
        linkId: LINK,
        factKind: kind,
        factCode: kind === 'RETRACTED' ? 'ENTERED_IN_ERROR' : CRM_INVOICE_FACT_CODES[kind][0],
        occurredAt: kind === 'RETRACTED' ? null : at('2026-12-14T08:00:00.000Z'),
        recordedAt: at(`2026-12-14T10:00:0${id.slice(-1)}.000Z`),
        retractsFactId: null,
        ...over,
    };
}

describe('the issued dimension', () => {
    it('is ISSUED only with an effective reference on a LINKED or IN_REVIEW entry', () => {
        expect(issuedStateOf('LINKED', LINK)).toBe('ISSUED');
        expect(issuedStateOf('IN_REVIEW', LINK)).toBe('ISSUED');
        expect(issuedStateOf('LINKED', null)).toBe('NOT_ISSUED');
        expect(issuedStateOf('HANDED_OFF', null)).toBe('IN_PROGRESS');
        expect(issuedStateOf('ISSUING', null)).toBe('IN_PROGRESS');
        expect(issuedStateOf('QUEUED', null)).toBe('NOT_ISSUED');
        expect(issuedStateOf('HELD', LINK)).toBe('NOT_ISSUED');
    });

    it('shows nothing else about an invoice that is not issued, whatever rows exist', () => {
        const d = invoiceDimensions({
            intentStatus: 'ISSUING',
            effectiveLinkId: null,
            observations: [obs('o1', { unpaidMinor: 0 })],
            facts: [fact('f1', 'VOIDED')],
            now: NOW,
        });
        expect(d).toMatchObject({ issued: 'IN_PROGRESS', payment: { state: 'NOT_OBSERVED' }, void: { state: 'NOT_VOID' } });
    });
});

describe('what somebody other than finance is given', () => {
    it.each([
        ['UNPAID', 480_000, false],
        ['PARTIAL', 180_000, false],
        ['PAID', 0, false],
        ['PARTIAL', 180_000, true],
    ] as const)('keeps %s with its time, source and age, and no amount', (state, unpaidMinor, stale) => {
        const now = stale ? new Date(NOW.getTime() + 2 * CRM_INVOICE_BALANCE_STALE_MS) : NOW;
        const full = invoiceDimensions({ intentStatus: 'LINKED', effectiveLinkId: LINK, observations: [obs('o1', { unpaidMinor })], facts: [fact('f1', 'DELIVERED')], now });
        const given = withoutAmounts(full);
        expect(given).toStrictEqual({ ...full, payment: { ...full.payment, amountMinor: null, unpaidMinor: null, settledMinor: null } });
        expect(given.payment).toMatchObject({ state, stale, asOf: at('2026-12-14T09:00:00.000Z'), source: 'CONNECTION_READ' });
        expect(JSON.stringify(given)).not.toMatch(/\b(480000|180000|300000)\b/);
        // The reading itself is left as it was: finance reads the same object elsewhere.
        expect(full.payment.unpaidMinor).toBe(unpaidMinor);
    });
});

describe('the payment dimension', () => {
    it('reads unpaid, partial and paid from what is unpaid against the amount', () => {
        expect(paymentStateOf(480_000, 480_000)).toBe('UNPAID');
        expect(paymentStateOf(480_000, 300_000)).toBe('PARTIAL');
        expect(paymentStateOf(480_000, 0)).toBe('PAID');
    });

    it('is NOT_OBSERVED with no observation, never zero unpaid', () => {
        const p = paymentDimension([], LINK, NOW);
        expect(p).toMatchObject({ state: 'NOT_OBSERVED', unpaidMinor: null, settledMinor: null, asOf: null });
    });

    it('follows the €4,800 invoice through €1,800 and then €3,000 settled, and back when a payment is reversed', () => {
        const rows = [obs('o1')];
        expect(paymentDimension(rows, LINK, NOW)).toMatchObject({ state: 'UNPAID', unpaidMinor: 480_000, settledMinor: 0 });
        rows.push(obs('o2', { unpaidMinor: 300_000, sourceTimestamp: at('2026-12-14T10:00:00.000Z'), observedAt: at('2026-12-14T10:00:00.000Z') }));
        expect(paymentDimension(rows, LINK, NOW)).toMatchObject({ state: 'PARTIAL', unpaidMinor: 300_000, settledMinor: 180_000, observationId: 'o2' });
        rows.push(obs('o3', { unpaidMinor: 0, sourceTimestamp: at('2026-12-14T11:00:00.000Z'), observedAt: at('2026-12-14T11:00:00.000Z') }));
        expect(paymentDimension(rows, LINK, NOW)).toMatchObject({ state: 'PAID', unpaidMinor: 0, settledMinor: 480_000, observationId: 'o3' });
        rows.push(obs('o4', { unpaidMinor: 300_000, sourceTimestamp: at('2026-12-14T11:30:00.000Z'), observedAt: at('2026-12-14T11:30:00.000Z') }));
        expect(paymentDimension(rows, LINK, NOW)).toMatchObject({ state: 'PARTIAL', unpaidMinor: 300_000, settledMinor: 180_000, observationId: 'o4' });
    });

    it('takes the latest by its source’s time, not by when it was recorded', () => {
        const late = obs('late', { unpaidMinor: 0, sourceTimestamp: at('2026-12-14T11:00:00.000Z'), observedAt: at('2026-12-14T11:00:00.000Z') });
        const backdated = obs('back', {
            observationSource: 'FINANCE_CHECK',
            unpaidMinor: 480_000,
            sourceTimestamp: at('2026-12-13T09:00:00.000Z'),
            observedAt: at('2026-12-14T11:59:00.000Z'),
        });
        expect(paymentDimension([backdated, late], LINK, NOW).observationId).toBe('late');
    });

    it('reads stale past a day from its source’s time, and keeps the figures', () => {
        const old = obs('o1', { unpaidMinor: 100_000, sourceTimestamp: new Date(NOW.getTime() - CRM_INVOICE_BALANCE_STALE_MS - 1) });
        expect(paymentDimension([old], LINK, NOW)).toMatchObject({ state: 'PARTIAL', stale: true, unpaidMinor: 100_000 });
        const fresh = obs('o2', { sourceTimestamp: new Date(NOW.getTime() - CRM_INVOICE_BALANCE_STALE_MS) });
        expect(paymentDimension([fresh], LINK, NOW).stale).toBe(false);
    });

    it('drops a corrected check and a withdrawal, and keeps the correction', () => {
        const check = obs('c1', { observationSource: 'FINANCE_CHECK', unpaidMinor: 0, sourceTimestamp: at('2026-12-14T11:00:00.000Z') });
        const fixedAmount = obs('c2', {
            observationSource: 'FINANCE_CHECK',
            unpaidMinor: 200_000,
            sourceTimestamp: at('2026-12-14T10:30:00.000Z'),
            correctsObservationId: 'c1',
        });
        expect(liveObservations([check, fixedAmount], LINK).map((o) => o.id)).toEqual(['c2']);
        expect(paymentDimension([check, fixedAmount], LINK, NOW)).toMatchObject({ state: 'PARTIAL', observationId: 'c2' });
        const withdrawn = obs('c3', {
            observationSource: 'FINANCE_CHECK',
            amountMinor: null,
            unpaidMinor: null,
            sourceTimestamp: null,
            correctsObservationId: 'c2',
        });
        expect(liveObservations([check, fixedAmount, withdrawn], LINK)).toEqual([]);
        expect(paymentDimension([check, fixedAmount, withdrawn], LINK, NOW).state).toBe('NOT_OBSERVED');
    });

    it('reads only the effective invoice’s observations', () => {
        const superseded = obs('o0', { linkId: OTHER_LINK, unpaidMinor: 0, sourceTimestamp: at('2026-12-14T11:59:00.000Z') });
        expect(paymentDimension([superseded], LINK, NOW).state).toBe('NOT_OBSERVED');
        expect(paymentDimension([superseded, obs('o1')], LINK, NOW).observationId).toBe('o1');
    });
});

describe('the delivery, void and dispute dimensions', () => {
    const dims = (facts: InvoiceStatusFactFacts[]) =>
        invoiceDimensions({ intentStatus: 'LINKED', effectiveLinkId: LINK, observations: [], facts, now: NOW });

    it('records each separately: delivered, disputed and void can all hold at once', () => {
        const d = dims([fact('f1', 'DELIVERED'), fact('f2', 'DISPUTE_OPENED'), fact('f3', 'VOIDED')]);
        expect(d.delivery).toMatchObject({ state: 'DELIVERED', factId: 'f1', code: 'EMAIL' });
        expect(d.dispute).toMatchObject({ state: 'OPEN', factId: 'f2' });
        expect(d.void).toMatchObject({ state: 'VOID', factId: 'f3', code: 'CREDIT_NOTE' });
    });

    it('closes a dispute, and a retraction takes a fact back', () => {
        expect(dims([fact('f1', 'DISPUTE_OPENED'), fact('f2', 'DISPUTE_CLOSED')]).dispute.state).toBe('CLOSED');
        expect(dims([fact('f1', 'VOIDED'), fact('f2', 'RETRACTED', { retractsFactId: 'f1' })]).void.state).toBe('NOT_VOID');
        expect(liveFacts([fact('f1', 'VOIDED'), fact('f2', 'RETRACTED', { retractsFactId: 'f1' })], LINK)).toEqual([]);
    });

    it('reads only the effective invoice’s facts', () => {
        expect(dims([fact('f1', 'VOIDED', { linkId: OTHER_LINK })]).void.state).toBe('NOT_VOID');
    });

    it('refuses a second void, a second open dispute, a close with none open and a stale retraction', () => {
        const voided = [fact('f1', 'VOIDED')];
        expect(factRefusal(voided, LINK, 'VOIDED', null)).toBe('ALREADY_VOID');
        expect(factRefusal([], LINK, 'VOIDED', null)).toBeNull();
        const open = [fact('f1', 'DISPUTE_OPENED')];
        expect(factRefusal(open, LINK, 'DISPUTE_OPENED', null)).toBe('DISPUTE_OPEN');
        expect(factRefusal(open, LINK, 'DISPUTE_CLOSED', null)).toBeNull();
        expect(factRefusal([], LINK, 'DISPUTE_CLOSED', null)).toBe('NO_OPEN_DISPUTE');
        const closed = [fact('f1', 'DISPUTE_OPENED'), fact('f2', 'DISPUTE_CLOSED')];
        expect(factRefusal(closed, LINK, 'DISPUTE_CLOSED', null)).toBe('NO_OPEN_DISPUTE');
        expect(factRefusal(closed, LINK, 'DISPUTE_OPENED', null)).toBeNull();
        // Only the last dispute fact may be retracted, so the sequence stays one that happened.
        expect(factRefusal(closed, LINK, 'RETRACTED', 'f1')).toBe('NOT_RETRACTABLE');
        expect(factRefusal(closed, LINK, 'RETRACTED', 'f2')).toBeNull();
        const retracted = [fact('f1', 'VOIDED'), fact('f2', 'RETRACTED', { retractsFactId: 'f1' })];
        expect(factRefusal(retracted, LINK, 'RETRACTED', 'f1')).toBe('NOT_RETRACTABLE');
        expect(factRefusal(retracted, LINK, 'RETRACTED', 'f2')).toBe('NOT_RETRACTABLE');
        expect(factRefusal(retracted, LINK, 'VOIDED', null)).toBeNull();
        expect(factRefusal([fact('f1', 'DELIVERED', { linkId: OTHER_LINK })], LINK, 'RETRACTED', 'f1')).toBe('NOT_RETRACTABLE');
    });

    it('holds each kind to its own closed codes', () => {
        expect(isFactCodeOf('DELIVERED', 'EMAIL')).toBe(true);
        expect(isFactCodeOf('DELIVERED', 'CREDIT_NOTE')).toBe(false);
        expect(isFactCodeOf('VOIDED', 'CREDIT_NOTE')).toBe(true);
        expect(isFactCodeOf('RETRACTED', 'OTHER')).toBe(true);
        expect(isFactCodeOf('DISPUTE_OPENED', 'other')).toBe(false);
        for (const kind of CRM_INVOICE_FACT_KINDS) expect(CRM_INVOICE_FACT_CODES[kind]).toContain('OTHER');
    });
});

describe('the view mapping', () => {
    it('reads one row’s facts as the rules take them', () => {
        const row = {
            id: 'o1', intentId: 'i1', linkId: LINK, observationSource: 'CONNECTION_READ', connectionId: 'c1', currency: 'EUR',
            amountMinor: 480_000, unpaidMinor: 300_000, operationCount: 1, sourceTimestamp: NOW, observedAt: NOW,
            recordedByUserId: 'u1', correctsObservationId: null, correctionCode: null, observationNote: null,
            commandId: 'cmd-00001', commandFingerprint: 'f'.repeat(64),
        };
        expect(toObservationFacts(row)).toEqual({
            id: 'o1', linkId: LINK, observationSource: 'CONNECTION_READ', currency: 'EUR', amountMinor: 480_000,
            unpaidMinor: 300_000, sourceTimestamp: NOW, observedAt: NOW, correctsObservationId: null,
        });
        const f = {
            id: 'f1', intentId: 'i1', linkId: LINK, factKind: 'VOIDED', factCode: 'CREDIT_NOTE', occurredAt: NOW,
            externalReference: 'CN-1', retractsFactId: null, factNote: null, recordedByUserId: 'u1', recordedAt: NOW,
            commandId: 'cmd-00002', commandFingerprint: 'f'.repeat(64),
        };
        expect(toFactFacts(f)).toEqual({
            id: 'f1', linkId: LINK, factKind: 'VOIDED', factCode: 'CREDIT_NOTE', occurredAt: NOW, recordedAt: NOW, retractsFactId: null,
        });
        expect(CRM_INVOICE_STATUS_ROWS_MAX).toBe(500);
    });
});

describe('the request shapes', () => {
    it('take no amount, status, issuer or workspace', () => {
        expect(CrmInvoiceBalanceCheckBody.safeParse({ unpaid: '10.00', sourceTimestamp: NOW.toISOString(), amount: '48.00' }).success).toBe(false);
        expect(CrmInvoiceBalanceCheckBody.safeParse({ unpaid: '10.00', tenantId: 't' }).success).toBe(false);
        expect(CrmInvoiceFactBody.safeParse({ kind: 'VOIDED', code: 'CREDIT_NOTE', status: 'PAID' }).success).toBe(false);
        expect(CrmInvoiceFactBody.safeParse({ kind: 'PAID', code: 'OTHER' }).success).toBe(false);
        expect(CrmInvoiceBalanceCheckBody.safeParse({ correctsObservationId: 'o1', correctionCode: 'TYPO' }).success).toBe(false);
    });
});

describe('the commands refuse before reading anything', () => {
    const ctx = makeRequestContext('ADMIN');
    beforeEach(() => {
        mockAssertFinance.mockReset().mockResolvedValue(undefined);
        mockRun.mockReset();
    });

    it('asks the finance gate first', async () => {
        mockAssertFinance.mockRejectedValue(new Error('refused'));
        await expect(refreshCrmInvoiceBalance(ctx, 'i1', { commandId: 'cmd-00001' })).rejects.toThrow('refused');
        await expect(recordCrmInvoiceBalanceCheck(ctx, 'i1', { unpaid: '1', sourceTimestamp: NOW.toISOString(), commandId: 'cmd-00001' })).rejects.toThrow('refused');
        await expect(recordCrmInvoiceFact(ctx, 'i1', { kind: 'DELIVERED', code: 'EMAIL', occurredAt: NOW.toISOString(), commandId: 'cmd-00001' })).rejects.toThrow('refused');
        expect(mockRun).not.toHaveBeenCalled();
    });

    it.each([
        [{ commandId: 'short' }, 'CRM_COMMAND_ID_INVALID'],
        [{ commandId: 'cmd-00001', correctsObservationId: 'o1' }, 'CRM_INVOICE_BALANCE_CORRECTION'],
        [{ commandId: 'cmd-00001', correctsObservationId: 'o1', correctionCode: 'OTHER' }, 'CRM_INVOICE_NOTE_REQUIRED'],
        [{ commandId: 'cmd-00001', correctsObservationId: 'o1', correctionCode: 'ENTERED_IN_ERROR', unpaid: '0' }, 'CRM_INVOICE_BALANCE_WITHDRAWAL_FIGURES'],
        [{ commandId: 'cmd-00001', sourceTimestamp: NOW.toISOString() }, 'CRM_INVOICE_BALANCE_UNPAID'],
        [{ commandId: 'cmd-00001', unpaid: '10' }, 'CRM_INVOICE_BALANCE_TIME'],
        [{ commandId: 'cmd-00001', unpaid: '10', sourceTimestamp: '2999-01-01T00:00:00Z' }, 'CRM_INVOICE_BALANCE_TIME_FUTURE'],
    ])('refuses a check %#', async (input, reason) => {
        await expect(recordCrmInvoiceBalanceCheck(ctx, 'i1', input)).rejects.toMatchObject({ details: expect.objectContaining({ reason }) });
        expect(mockRun).not.toHaveBeenCalled();
    });

    it.each([
        [{ kind: 'PAID', code: 'OTHER' }, 'CRM_INVOICE_FACT_KIND'],
        [{ kind: 'DELIVERED', code: 'CREDIT_NOTE' }, 'CRM_INVOICE_FACT_CODE'],
        [{ kind: 'DELIVERED', code: 'OTHER', occurredAt: NOW.toISOString() }, 'CRM_INVOICE_NOTE_REQUIRED'],
        [{ kind: 'DELIVERED', code: 'EMAIL', occurredAt: NOW.toISOString(), externalReference: 'CN-1' }, 'CRM_INVOICE_FACT_REFERENCE'],
        [{ kind: 'VOIDED', code: 'CREDIT_NOTE', occurredAt: NOW.toISOString(), externalReference: 'x'.repeat(101) }, 'CRM_INVOICE_FACT_REFERENCE'],
        [{ kind: 'RETRACTED', code: 'ENTERED_IN_ERROR' }, 'CRM_INVOICE_FACT_RETRACTS'],
        [{ kind: 'RETRACTED', code: 'ENTERED_IN_ERROR', retractsFactId: 'f1', occurredAt: NOW.toISOString() }, 'CRM_INVOICE_FACT_TIME'],
        [{ kind: 'DELIVERED', code: 'EMAIL', retractsFactId: 'f1', occurredAt: NOW.toISOString() }, 'CRM_INVOICE_FACT_RETRACTS'],
        [{ kind: 'DELIVERED', code: 'EMAIL' }, 'CRM_INVOICE_FACT_TIME'],
        [{ kind: 'DELIVERED', code: 'EMAIL', occurredAt: '2999-01-01T00:00:00Z' }, 'CRM_INVOICE_FACT_TIME_FUTURE'],
    ])('refuses a fact %#', async (input, reason) => {
        await expect(recordCrmInvoiceFact(ctx, 'i1', { commandId: 'cmd-00001', ...input })).rejects.toMatchObject({
            details: expect.objectContaining({ reason }),
        });
        expect(mockRun).not.toHaveBeenCalled();
    });
});
