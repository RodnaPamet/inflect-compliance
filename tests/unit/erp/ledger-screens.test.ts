/**
 * What the ERP ledger screens offer (Inflect Business P15.3b): the server
 * decides each affordance as the ledger usecases decide the act, and the
 * screens' form and path helpers send exactly what the routes take.
 */
let postingActive = true;
jest.mock('@/lib/erp/posting-brake', () => ({
    get ERP_POSTING_ACTIVE() {
        return postingActive;
    },
}));

import type { RequestContext } from '@/app-layer/types';
import { erpBankAffordances, erpJournalAffordances, erpLedgerAffordances, mayReadErpBank } from '@/app-layer/usecases/erp/ledger-screens';
import {
    accountLedgerPath,
    journalDraftBody,
    journalFormTotals,
    journalListPath,
    ledgerAmountText,
    trialBalancePath,
    type JournalFormLine,
} from '@/lib/erp/ledger-ui';
import { makeRequestContext } from '../../helpers/make-context';

type Bag = Record<'view' | 'records_manage' | 'accounting_manage' | 'accounting_approve' | 'filings_manage', boolean>;

function ctxWith(keys: Partial<Bag>, overrides: Partial<RequestContext> = {}): RequestContext {
    const base = makeRequestContext('EDITOR', { userId: 'u-1', tenantId: 't-1', ...overrides });
    const full: Bag = {
        view: true, records_manage: false, accounting_manage: false, accounting_approve: false, filings_manage: false,
        ...keys,
    };
    return { ...base, appPermissions: { ...base.appPermissions, erp_accounting: full } } as RequestContext;
}

const accountant = () => ctxWith({ accounting_manage: true });
const approver = () => ctxWith({ accounting_manage: true, accounting_approve: true });
const viaKey = () => ctxWith({ accounting_manage: true, accounting_approve: true }, { apiKeyId: 'key-1' });

const draft = { status: 'DRAFT', kind: 'MANUAL', restricted: false, draftedByUserId: 'u-2', reversal: null, openingReview: null, source: null };
const posted = { ...draft, status: 'POSTED' };
const openBook = { status: 'OPEN', periodOpen: true };

beforeEach(() => {
    postingActive = true;
});

describe('erpLedgerAffordances', () => {
    it('offers a journal to an accountant in an open book', () => {
        expect(erpLedgerAffordances(accountant(), { status: 'OPEN' })).toEqual({ draft: true, postingActive: true });
    });

    it('offers nothing to an API key, a reader, an archived book or no book', () => {
        expect(erpLedgerAffordances(viaKey(), { status: 'OPEN' }).draft).toBe(false);
        expect(erpLedgerAffordances(ctxWith({}), { status: 'OPEN' }).draft).toBe(false);
        expect(erpLedgerAffordances(accountant(), { status: 'ARCHIVED' }).draft).toBe(false);
        expect(erpLedgerAffordances(accountant(), null).draft).toBe(false);
    });

    it('reports the posting brake', () => {
        postingActive = false;
        expect(erpLedgerAffordances(accountant(), { status: 'OPEN' }).postingActive).toBe(false);
    });
});

describe('erpBankAffordances', () => {
    /** The same person with the bank key, which no role carries. */
    const withBank = (ctx: RequestContext): RequestContext =>
        ({ ...ctx, appPermissions: { ...ctx.appPermissions, erp: { ...ctx.appPermissions.erp, bank_view: true } } }) as RequestContext;

    it('opens a bank screen only to somebody holding both keys', () => {
        expect(mayReadErpBank(withBank(ctxWith({})))).toBe(true);
        expect(mayReadErpBank(ctxWith({}))).toBe(false);
        expect(mayReadErpBank(withBank(ctxWith({ view: false, accounting_manage: true })))).toBe(false);
    });

    it('offers managing to an accountant and approving to an approver, on an open book or a live account', () => {
        expect(erpBankAffordances(withBank(accountant()), { status: 'OPEN' })).toEqual({ manage: true, approve: false, reopen: false });
        expect(erpBankAffordances(withBank(approver()), { status: 'ACTIVE' })).toEqual({ manage: true, approve: true, reopen: false });
        expect(erpBankAffordances(withBank(ctxWith({ accounting_approve: true })), { status: 'ACTIVE' })).toEqual({ manage: false, approve: true, reopen: false });
    });

    it('offers only to open a closed account again, and that to an accountant', () => {
        const closed = { status: 'CLOSED' };
        expect(erpBankAffordances(withBank(accountant()), closed)).toEqual({ manage: false, approve: false, reopen: true });
        expect(erpBankAffordances(withBank(ctxWith({ accounting_approve: true })), closed)).toMatchObject({ reopen: false });
        expect(erpBankAffordances(withBank(viaKey()), closed)).toMatchObject({ reopen: false });
    });

    it('offers nothing without the bank key, to an API key, or on an archived book or no book', () => {
        const nothing = { manage: false, approve: false, reopen: false };
        expect(erpBankAffordances(approver(), { status: 'ACTIVE' })).toEqual(nothing);
        expect(erpBankAffordances(withBank(viaKey()), { status: 'ACTIVE' })).toEqual(nothing);
        expect(erpBankAffordances(withBank(approver()), { status: 'ARCHIVED' })).toEqual(nothing);
        expect(erpBankAffordances(withBank(approver()), null)).toEqual(nothing);
    });
});

describe('erpJournalAffordances', () => {
    it('offers post and discard of a draft to an accountant, and no reversal', () => {
        expect(erpJournalAffordances(accountant(), draft, openBook)).toEqual({ post: true, discard: true, reverse: false, postBlock: null });
    });

    it('offers an API key nothing, and says only an accountant posts', () => {
        expect(erpJournalAffordances(viaKey(), draft, openBook)).toEqual({ post: false, discard: false, reverse: false, postBlock: 'NOT_ACCOUNTANT' });
        expect(erpJournalAffordances(viaKey(), posted, openBook).reverse).toBe(false);
    });

    it('holds a draft while posting is paused or its period is closed', () => {
        postingActive = false;
        expect(erpJournalAffordances(accountant(), draft, openBook).postBlock).toBe('POSTING_PAUSED');
        postingActive = true;
        expect(erpJournalAffordances(accountant(), draft, { status: 'OPEN', periodOpen: false }).postBlock).toBe('PERIOD_CLOSED');
    });

    it('leaves a restricted draft to an approver who did not draft it', () => {
        const restricted = { ...draft, restricted: true };
        expect(erpJournalAffordances(accountant(), restricted, openBook).postBlock).toBe('SECOND_PERSON');
        expect(erpJournalAffordances(approver(), { ...restricted, draftedByUserId: 'u-1' }, openBook).postBlock).toBe('SECOND_PERSON');
        expect(erpJournalAffordances(approver(), restricted, openBook)).toMatchObject({ post: true, postBlock: null });
    });

    it('holds an opening whose control totals do not match', () => {
        const opening = { ...draft, kind: 'OPENING', restricted: true, openingReview: { matched: false } };
        expect(erpJournalAffordances(approver(), opening, openBook).postBlock).toBe('OPENING_UNMATCHED');
        expect(erpJournalAffordances(approver(), { ...opening, openingReview: { matched: true } }, openBook).post).toBe(true);
    });

    it('offers a reversal of a posted journal once, never of a reversal, never in an archived book', () => {
        expect(erpJournalAffordances(accountant(), posted, openBook)).toEqual({ post: false, discard: false, reverse: true, postBlock: null });
        expect(erpJournalAffordances(accountant(), { ...posted, reversal: { id: 'j-9' } }, openBook).reverse).toBe(false);
        expect(erpJournalAffordances(accountant(), { ...posted, kind: 'REVERSAL' }, openBook).reverse).toBe(false);
        expect(erpJournalAffordances(accountant(), posted, { status: 'ARCHIVED', periodOpen: true }).reverse).toBe(false);
        // A pay run's journal goes back only by a correction of the pay run.
        expect(erpJournalAffordances(accountant(), { ...posted, kind: 'SOURCE', source: { documentType: 'PAY_RUN' } }, openBook).reverse).toBe(false);
        expect(erpJournalAffordances(accountant(), { ...posted, kind: 'SOURCE', source: { documentType: 'SALES_INVOICE' } }, openBook).reverse).toBe(true);
    });
});

describe('ledger screen helpers', () => {
    const line = (side: 'DEBIT' | 'CREDIT', amount: string, accountCode = '601'): JournalFormLine => ({ accountCode, side, amount, memo: '' });

    it('totals the form by side and says when it balances', () => {
        expect(journalFormTotals([line('DEBIT', '10.50'), line('CREDIT', '10.5')])).toEqual({ debit: '10.50', credit: '10.50', balanced: true });
        expect(journalFormTotals([line('DEBIT', '10'), line('CREDIT', '9.99')])?.balanced).toBe(false);
        expect(journalFormTotals([line('DEBIT', 'ten'), line('CREDIT', '1')])).toBeNull();
        expect(journalFormTotals([line('DEBIT', ''), line('CREDIT', '')])?.balanced).toBe(false);
    });

    it('builds the draft body the route takes, or names the first thing missing', () => {
        const lines = [line('DEBIT', '100'), { ...line('CREDIT', '100', ' 401 '), memo: ' rent ' }];
        expect(journalDraftBody({ entryDate: '2026-03-01', memo: ' ', lines }, 'cmd-12345')).toEqual({
            ok: true,
            body: {
                commandId: 'cmd-12345',
                entryDate: '2026-03-01',
                lines: [
                    { accountCode: '601', side: 'DEBIT', amount: '100' },
                    { accountCode: '401', side: 'CREDIT', amount: '100', memo: 'rent' },
                ],
            },
        });
        expect(journalDraftBody({ entryDate: '', memo: '', lines }, 'c')).toEqual({ ok: false, missing: 'entryDate' });
        expect(journalDraftBody({ entryDate: '2026-03-01', memo: '', lines: [line('DEBIT', '1')] }, 'c')).toEqual({ ok: false, missing: 'lines' });
        expect(journalDraftBody({ entryDate: '2026-03-01', memo: '', lines: [line('DEBIT', '1', ''), line('CREDIT', '1')] }, 'c')).toEqual({ ok: false, missing: 'account' });
        expect(journalDraftBody({ entryDate: '2026-03-01', memo: '', lines: [line('DEBIT', '1.234'), line('CREDIT', '1')] }, 'c')).toEqual({ ok: false, missing: 'amount' });
        expect(journalDraftBody({ entryDate: '2026-03-01', memo: '', lines: [line('DEBIT', '2'), line('CREDIT', '1')] }, 'c')).toEqual({ ok: false, missing: 'balance' });
    });

    it('reads the same paths the routes serve', () => {
        expect(trialBalancePath('b1', { from: '2026-01', to: null })).toBe('/erp/books/b1/trial-balance?from=2026-01');
        expect(accountLedgerPath('a1', {}, 'l9')).toBe('/erp/accounts/a1/ledger?limit=100&cursor=l9');
        expect(journalListPath('b1', { status: 'DRAFT' })).toBe('/erp/books/b1/journals?status=DRAFT&limit=100');
    });

    it('shows a zero as a dash and an amount in its currency', () => {
        expect(ledgerAmountText('0.00', 'EUR', 'en')).toBe('—');
        expect(ledgerAmountText(null, 'EUR', 'en')).toBe('—');
        expect(ledgerAmountText('1234.50', 'EUR', 'en')).toBe('€1,234.50');
    });
});
