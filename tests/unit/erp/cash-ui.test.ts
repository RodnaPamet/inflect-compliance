/**
 * What the ERP cash screens decide before anything is sent (Inflect Business
 * P21): the address of a forecast, which days a shortened forecast may leave
 * out, the accounts a drawer and the other side of its money may be, and how a
 * voucher, a count and a review become the body the route takes.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
    ERP_CASH_COUNT_STATUSES,
    ERP_CASH_VARIANCE_CODES,
    ERP_CASH_VOUCHER_KINDS,
    ERP_CASH_VOUCHER_REJECT_CODES,
    ERP_CASH_VOUCHER_STATUSES,
} from '@/lib/erp/cash';
import { ERP_FORECAST_DAYS_DEFAULT, ERP_FORECAST_DAYS_MAX, ERP_FORECAST_GAPS } from '@/lib/erp/cash-forecast';
import { ErpCashBoxBody, ErpCashCountReviewBody, ErpCashCountBody, ErpCashForecastQuery, ErpCashVoucherBody } from '@/app-layer/schemas/erp/cash.schemas';
import {
    CASH_COUNT_STATUS_VARIANT,
    CASH_FORECAST_HORIZONS,
    CASH_VOUCHER_STATUS_VARIANT,
    amountInput,
    blankCountLines,
    cashAccountName,
    cashBoxBody,
    cashCommandId,
    cashCountsPath,
    cashForecastDayOf,
    cashForecastDaysOf,
    cashForecastPath,
    cashForecastSearch,
    cashReviewBody,
    cashVoucherBody,
    cashVouchersPath,
    countLines,
    daysGoingBelowZero,
    daysThatMove,
    euroFirst,
    fitsCashBox,
    fitsCounterSide,
    isBelowZero,
    isZeroText,
    type CashForecastDay,
    type CashLedgerAccount,
    type CashVoucherForm,
} from '@/lib/erp/cash-ui';

const day = (d: string, running: string, over: Partial<CashForecastDay> = {}): CashForecastDay =>
    ({ day: d, reservedOut: '0.00', forecastIn: '0.00', forecastOut: '0.00', running, ...over }) as CashForecastDay;

describe('the address of a forecast', () => {
    it('leaves out what is usual and keeps the rest', () => {
        expect(cashForecastSearch({ bookId: 'b1', asOf: null, days: ERP_FORECAST_DAYS_DEFAULT })).toBe('?book=b1');
        expect(cashForecastSearch({ bookId: 'b1', asOf: '2026-03-01', days: 60 })).toBe('?book=b1&asOf=2026-03-01&days=60');
        expect(cashForecastPath('b1', { asOf: null, days: 30 })).toBe('/erp/books/b1/cash-forecast?days=30');
    });

    it('reads a day only when it is a real one no later than today', () => {
        expect(cashForecastDayOf('2026-03-10', '2026-03-10')).toBe('2026-03-10');
        for (const bad of ['2026-03-11', '2026-02-30', '10.03.2026', '', null, undefined, ['2026-03-01']]) expect(cashForecastDayOf(bad, '2026-03-10')).toBeNull();
    });

    it('reads a horizon the server takes, or the usual one', () => {
        expect(cashForecastDaysOf('60')).toBe(60);
        for (const bad of ['0', '121', '-5', '1.5', 'x', null]) expect(cashForecastDaysOf(bad)).toBe(ERP_FORECAST_DAYS_DEFAULT);
        expect(Math.max(...CASH_FORECAST_HORIZONS)).toBeLessThanOrEqual(ERP_FORECAST_DAYS_MAX);
        for (const n of CASH_FORECAST_HORIZONS) expect(ErpCashForecastQuery.safeParse({ days: String(n) }).success).toBe(true);
    });

    it('names only a status the server knows in a list path', () => {
        expect(cashVouchersPath('b1', { cashBoxId: 'x1', status: 'PROPOSED' })).toContain('cashBoxId=x1&status=PROPOSED');
        expect(cashVouchersPath('b1', { status: 'PAID' })).not.toContain('status');
        expect(cashCountsPath('b1', { status: 'COUNTED' }, 'next')).toMatch(/status=COUNTED&limit=\d+&cursor=next$/);
    });
});

describe('the days ahead', () => {
    const days = [
        day('2026-03-10', '100.00'),
        day('2026-03-11', '100.00'),
        day('2026-03-12', '-5.00', { forecastOut: '105.00' }),
        day('2026-03-13', '-5.00'),
        day('2026-03-14', '15.00', { forecastIn: '20.00' }),
        day('2026-03-15', '-1.00', { reservedOut: '16.00' }),
        day('2026-03-16', '-1.00'),
    ];

    it('leave out only days on which nothing moves', () => {
        expect(daysThatMove(days).map((d) => d.day)).toEqual(['2026-03-10', '2026-03-12', '2026-03-14', '2026-03-15', '2026-03-16']);
    });

    it('name every day the balance goes below zero, once per time', () => {
        expect(daysGoingBelowZero(days)).toEqual(['2026-03-12', '2026-03-15']);
        const shown = new Set(daysThatMove(days).map((d) => d.day));
        for (const d of daysGoingBelowZero(days)) expect(shown.has(d)).toBe(true);
        expect(daysGoingBelowZero([day('2026-03-10', '-3.00')])).toEqual(['2026-03-10']);
    });

    it('read zero and less than zero from the text itself', () => {
        expect([isBelowZero('-0.01'), isBelowZero('-0.00'), isBelowZero('0.00'), isBelowZero('5.00')]).toEqual([true, false, false, false]);
        expect([isZeroText('0.00'), isZeroText('-0.00'), isZeroText('0.10')]).toEqual([true, true, false]);
    });

    it('put euro first and keep the server order after it', () => {
        expect(euroFirst([{ currency: 'BGN' }, { currency: 'USD' }, { currency: 'EUR' }]).map((c) => c.currency)).toEqual(['EUR', 'BGN', 'USD']);
    });
});

describe('the accounts offered', () => {
    const account = (over: Partial<CashLedgerAccount> = {}): CashLedgerAccount => ({
        id: 'a1', code: '501', label: 'Cash', nature: 'DEBIT', currency: null, restricted: false, requiredDimensions: [], effectiveFrom: '2026-01-01', effectiveTo: null, ...over,
    });

    it('for a drawer are open debit accounts of its currency', () => {
        expect(fitsCashBox(account(), 'EUR')).toBe(true);
        for (const bad of [{ nature: 'CREDIT' }, { restricted: true }, { requiredDimensions: ['PROJECT'] }, { currency: 'USD' }, { effectiveTo: '2026-12-31' }]) {
            expect(fitsCashBox(account(bad), 'EUR')).toBe(false);
        }
    });

    it('for the other side are any side of the books, valid on the day, never a drawer', () => {
        const side = { currency: 'EUR', day: '2026-03-10', drawerAccountIds: ['a9'] };
        expect(fitsCounterSide(account({ nature: 'CREDIT', effectiveTo: '2026-03-10' }), side)).toBe(true);
        for (const bad of [{ id: 'a9' }, { restricted: true }, { currency: 'USD' }, { effectiveFrom: '2026-03-11' }, { effectiveTo: '2026-03-09' }]) {
            expect(fitsCounterSide(account(bad), side)).toBe(false);
        }
    });

    it('are named by what is known of them', () => {
        expect([cashAccountName('501', 'Cash'), cashAccountName('501', null), cashAccountName(null, null)]).toEqual(['501 · Cash', '501', '—']);
    });
});

describe('what is sent', () => {
    const voucher: CashVoucherForm = { cashBoxId: 'x1', kind: 'PAYMENT', amount: '1 250,50', day: '2026-03-10', counterAccountId: 'a1', memo: ' Taxi ', documentRef: '', fiscalReceiptRef: ' 0042 ' };

    it('is a box the route takes', () => {
        const r = cashBoxBody({ label: ' Office ', currency: 'eur', ledgerAccountId: 'a1', custodianUserId: 'u1' });
        expect(r).toEqual({ ok: true, body: { boxLabel: 'Office', currency: 'EUR', ledgerAccountId: 'a1', custodianUserId: 'u1' } });
        expect(r.ok && ErpCashBoxBody.safeParse(r.body).success).toBe(true);
        expect(cashBoxBody({ label: '', currency: 'EUR', ledgerAccountId: 'a1', custodianUserId: 'u1' })).toEqual({ ok: false, missing: 'label' });
        expect(cashBoxBody({ label: 'A', currency: 'E1', ledgerAccountId: 'a1', custodianUserId: 'u1' })).toEqual({ ok: false, missing: 'currency' });
        expect(cashBoxBody({ label: 'A', currency: 'EUR', ledgerAccountId: 'a1', custodianUserId: null })).toEqual({ ok: false, missing: 'custodian' });
    });

    it('is a voucher the route takes, with a comma or spaces in the amount', () => {
        const r = cashVoucherBody(voucher);
        expect(r).toEqual({ ok: true, body: { cashBoxId: 'x1', kind: 'PAYMENT', amount: '1250.50', day: '2026-03-10', counterAccountId: 'a1', memo: 'Taxi', fiscalReceiptRef: '0042' } });
        expect(r.ok && ErpCashVoucherBody.safeParse({ commandId: 'cash-voucher-1234567890', ...r.body }).success).toBe(true);
        expect(amountInput('1\u00a0000,5')).toBe('1000.5');
        for (const amount of ['', '0', '-5', '1.234', 'ten']) expect(cashVoucherBody({ ...voucher, amount })).toEqual({ ok: false, missing: 'amount' });
        expect(cashVoucherBody({ ...voucher, memo: '  ' })).toEqual({ ok: false, missing: 'memo' });
    });

    it('is a count by denominations with the total the server works out', () => {
        const lines = blankCountLines('EUR').map((l) => (l.value === '20.00' ? { ...l, pieces: '3' } : l.value === '0.10' ? { ...l, pieces: '7' } : l));
        const r = countLines(lines, 'EUR', false);
        expect(r).toEqual({ ok: true, denominations: [{ value: '20.00', pieces: 3 }, { value: '0.10', pieces: 7 }], total: '60.70' });
        expect(r.ok && ErpCashCountBody.safeParse({ commandId: 'cash-count-1234567890', cashBoxId: 'x1', countDay: '2026-03-10', denominations: r.denominations }).success).toBe(true);
    });

    it('asks for a count that says something: an empty box is said, not left blank', () => {
        expect(countLines(blankCountLines('EUR'), 'EUR', false)).toEqual({ ok: false, problem: 'EMPTY' });
        const empty = countLines(blankCountLines('EUR'), 'EUR', true);
        expect(empty).toMatchObject({ ok: true, total: '0.00' });
        expect(empty.ok && empty.denominations.length).toBe(1);
        expect(countLines([{ value: '20.00', pieces: '1.5' }], 'EUR', false)).toEqual({ ok: false, problem: 'PIECES' });
        expect(countLines([{ value: '3,00', pieces: '1' }], 'EUR', false)).toEqual({ ok: false, problem: 'NOT_A_EURO_VALUE' });
        expect(countLines([{ value: '20', pieces: '' }], 'USD', false)).toEqual({ ok: false, problem: 'PIECES' });
        expect(countLines([{ value: '20', pieces: '1' }, { value: '20.00', pieces: '2' }], 'USD', false)).toEqual({ ok: false, problem: 'REPEATED' });
    });

    it('is a review with a reason and an account only for a difference that is accepted', () => {
        const exact = { version: 1, hasVariance: false };
        const differs = { version: 1, hasVariance: true };
        const none = { code: '' as const, accountId: '' };
        expect(cashReviewBody('accept', exact, none)).toEqual({ ok: true, body: { expectedVersion: 1, decision: 'ACCEPT' } });
        expect(cashReviewBody('recount', differs, none)).toEqual({ ok: true, body: { expectedVersion: 1, decision: 'RECOUNT' } });
        expect(cashReviewBody('accept', differs, none)).toEqual({ ok: false, missing: 'code' });
        expect(cashReviewBody('accept', differs, { code: 'WRONG_CHANGE', accountId: '' })).toEqual({ ok: false, missing: 'account' });
        const r = cashReviewBody('accept', differs, { code: 'WRONG_CHANGE', accountId: 'a1' });
        expect(r).toEqual({ ok: true, body: { expectedVersion: 1, decision: 'ACCEPT', varianceCode: 'WRONG_CHANGE', varianceAccountId: 'a1' } });
        expect(r.ok && ErpCashCountReviewBody.safeParse(r.body).success).toBe(true);
    });

    it('keeps the command of an input sent again, and takes a new one for another input', () => {
        const kept = new Map<string, string>();
        const first = cashCommandId(kept, 'cash-voucher', { amount: '1.00' });
        expect(cashCommandId(kept, 'cash-voucher', { amount: '1.00' })).toBe(first);
        const second = cashCommandId(kept, 'cash-voucher', { amount: '2.00' });
        expect(second).not.toBe(first);
        // Going back to the first input is the first request, not a third one.
        expect(cashCommandId(kept, 'cash-voucher', { amount: '1.00' })).toBe(first);
    });
});

describe('the sentences', () => {
    type Tree = { [key: string]: string | Tree };
    const cashOf = (lang: string) => (JSON.parse(readFileSync(resolve(__dirname, `../../../messages/${lang}.json`), 'utf8')) as { modules: { erp: { cash: Tree } } }).modules.erp.cash;
    const at = (tree: Tree, key: string) => key.split('.').reduce<string | Tree | undefined>((o, k) => (o && typeof o === 'object' ? o[k] : undefined), tree);

    it.each(['en', 'bg'])('exist in %s for every value the server may return', (lang) => {
        const cash = cashOf(lang);
        const keys = [
            ...ERP_FORECAST_GAPS.map((v) => `forecast.gap.${v}`),
            ...['BANK_ACCOUNT', 'CASH_BOX'].map((v) => `forecast.holdingKind.${v}`),
            ...['TAX', 'PAYROLL'].map((v) => `forecast.obligationKind.${v}`),
            ...['overdue', 'disputed', 'unusedCredit', 'beyond'].flatMap((v) => [`forecast.apartOf.${v}`, `forecast.apartDesc.${v}`]),
            ...['ACTIVE', 'CLOSED'].map((v) => `boxes.status.${v}`),
            ...['label', 'currency', 'ledgerAccount', 'custodian', 'otherCustodian'].map((v) => `boxes.need.${v}`),
            ...['some', 'none', 'failed'].flatMap((v) => [`boxes.ledgerAccountDesc.${v}`, `vouchers.counterAccountDesc.${v}`, `counts.varianceAccountDesc.${v}`]),
            ...ERP_CASH_VOUCHER_STATUSES.map((v) => `vouchers.status.${v}`),
            ...ERP_CASH_VOUCHER_KINDS.flatMap((v) => [`vouchers.kindOf.${v}`, `vouchers.counterAccount.${v}`, `vouchers.summary.${v}`]),
            ...ERP_CASH_VOUCHER_REJECT_CODES.map((v) => `vouchers.rejectCode.${v}`),
            ...['cashBox', 'amount', 'day', 'counterAccount', 'memo', 'rejectCode'].map((v) => `vouchers.need.${v}`),
            ...ERP_CASH_COUNT_STATUSES.map((v) => `counts.status.${v}`),
            ...ERP_CASH_VARIANCE_CODES.map((v) => `counts.varianceCode.${v}`),
            ...['EMPTY', 'TOO_MANY', 'VALUE', 'NOT_A_EURO_VALUE', 'REPEATED', 'PIECES', 'TOO_LARGE'].map((v) => `counts.problem.${v}`),
            ...['cashBox', 'day', 'code', 'account'].map((v) => `counts.need.${v}`),
            ...['keeper', 'counter', 'other'].map((v) => `counts.waitingOn.${v}`),
            ...['boxes.step.custodian', 'boxes.step.close', 'vouchers.step.approve', 'vouchers.step.reject', 'counts.step.accept', 'counts.step.recount'].flatMap((s) =>
                ['offer', 'title', 'desc', 'confirm', 'done'].map((p) => `${s}.${p}`),
            ),
        ];
        expect(keys.filter((key) => typeof at(cash, key) !== 'string')).toEqual([]);
    });

    it('have a colour for every status', () => {
        expect(Object.keys(CASH_VOUCHER_STATUS_VARIANT)).toEqual([...ERP_CASH_VOUCHER_STATUSES]);
        expect(Object.keys(CASH_COUNT_STATUS_VARIANT)).toEqual([...ERP_CASH_COUNT_STATUSES]);
    });
});
