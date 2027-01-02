/**
 * What the payee, amount-to-pay and payment-limit screens share (Inflect
 * Business P21): the paths they read, how a state is shown, and how a form
 * becomes the body a route takes. Every amount on screen is the server's
 * decimal text. The checks here spare a round trip; the server checks again
 * and its refusal is what counts.
 *
 * Client-safe: type imports only from the server.
 */
import type { ErpPayableReturns } from '@/app-layer/usecases/erp/nap-payment-offers';
import type { ErpPayeeView, listErpPayees } from '@/app-layer/usecases/erp/payment-payees';
import type { ErpPaymentLimitView, listErpPaymentAccounts, listErpPaymentLimits } from '@/app-layer/usecases/erp/payment-limits';
import type { ErpPaymentObligationView, listErpPaymentObligations } from '@/app-layer/usecases/erp/payment-obligations';
import { parseAmountMinor } from './ledger';
import { ERP_LEDGER_PAGE_SIZE, newErpCommandId, type Wire } from './ledger-ui';
import { NAP_PAYMENT_CURRENCY, type NapPaymentCode } from './nap-payments';
import { checkedBic, checkedIban, toBankText } from './payment-file';
import {
    ERP_OBLIGATION_KINDS,
    ERP_OBLIGATION_STATUSES,
    ERP_PAYEE_KINDS,
    ERP_PAYEE_STATUSES,
    type ErpObligationKind,
    type ErpPayeeKind,
    type ErpPayeeStatus,
} from './payments';

export type PayeeWire = Wire<ErpPayeeView>;
export type PayeesPage = Wire<Awaited<ReturnType<typeof listErpPayees>>>;
export type ObligationWire = Wire<ErpPaymentObligationView>;
export type ObligationsPage = Wire<Awaited<ReturnType<typeof listErpPaymentObligations>>>;
export type LimitWire = Wire<ErpPaymentLimitView>;
export type LimitsPage = Wire<Awaited<ReturnType<typeof listErpPaymentLimits>>>;
/** The bank accounts a payment may leave from, as anybody who prepares payments reads them. */
export type PaymentAccountsAnswer = Wire<Awaited<ReturnType<typeof listErpPaymentAccounts>>>;

export interface PaymentBookChoice {
    id: string;
    code: string;
    entityLabel: string;
    status: string;
    /** Whether the reader may add to this book, as the server decides it. */
    prepare: boolean;
}

export const PAYMENT_LIMIT_STATUSES = ['PROPOSED', 'IN_FORCE', 'SUPERSEDED', 'REJECTED', 'WITHDRAWN'] as const;
export type PaymentLimitStatus = (typeof PAYMENT_LIMIT_STATUSES)[number];
export type ObligationStatus = (typeof ERP_OBLIGATION_STATUSES)[number];
/** The most days an approval may last. */
export const PAYMENT_APPROVAL_DAYS_MAX = 30;
/** The longest name a bank file carries. */
export const PAYEE_NAME_MAX = 70;

type Tone = 'neutral' | 'info' | 'success' | 'warning' | 'error';
export const PAYEE_STATUS_VARIANT: Record<ErpPayeeStatus, Tone> = { PENDING: 'warning', VERIFIED: 'success', REJECTED: 'error', RETIRED: 'neutral' };
export const BILL_ACCOUNT_VARIANT: Record<PayeeWire['billAccount'], Tone> = { SAME: 'success', DIFFERENT: 'warning', NOT_STATED: 'neutral' };
export const OBLIGATION_STATUS_VARIANT: Record<ObligationStatus, Tone> = { PROPOSED: 'warning', APPROVED: 'success', REJECTED: 'error', WITHDRAWN: 'neutral' };
export const LIMIT_STATUS_VARIANT: Record<PaymentLimitStatus, Tone> = { PROPOSED: 'warning', IN_FORCE: 'success', SUPERSEDED: 'neutral', REJECTED: 'error', WITHDRAWN: 'neutral' };

/** Refusals that mean the record on screen is out of date: read it again and let the person act again. */
export const PAYMENT_MASTER_RELOAD_REASONS: ReadonlySet<string | null> = new Set([
    'ERP_STALE_VERSION',
    'ERP_PAYEE_DECIDED',
    'ERP_PAYEE_NOT_LIVE',
    'ERP_PAYMENT_OBLIGATION_DECIDED',
    'ERP_PAYMENT_OBLIGATION_IN_BATCH',
    'ERP_PAYMENT_LIMIT_DECIDED',
]);

// ─── Paths, relative to the tenant API ────────────────────────────────────

function oneOf<T extends string>(list: readonly T[], value: unknown): T | undefined {
    return (list as readonly unknown[]).includes(value) ? (value as T) : undefined;
}
export const payeeStatusOf = (v: unknown) => oneOf(ERP_PAYEE_STATUSES, v);
export const payeeKindOf = (v: unknown) => oneOf(ERP_PAYEE_KINDS, v);
export const obligationStatusOf = (v: unknown) => oneOf(ERP_OBLIGATION_STATUSES, v);
export const obligationKindOf = (v: unknown) => oneOf(ERP_OBLIGATION_KINDS, v);
export const limitStatusOf = (v: unknown) => oneOf(PAYMENT_LIMIT_STATUSES, v);

function query(params: Record<string, string | null | undefined>): string {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v) q.set(k, v);
    q.set('limit', String(ERP_LEDGER_PAGE_SIZE));
    return `?${q.toString()}`;
}

export function payeesPath(bookId: string, filter: { status?: unknown; kind?: unknown } = {}, cursor?: string | null): string {
    return `/erp/books/${bookId}/payees${query({ status: payeeStatusOf(filter.status), payeeKind: payeeKindOf(filter.kind), cursor })}`;
}
export function obligationsPath(bookId: string, filter: { status?: unknown; kind?: unknown } = {}, cursor?: string | null): string {
    return `/erp/books/${bookId}/payment-obligations${query({ status: obligationStatusOf(filter.status), obligationKind: obligationKindOf(filter.kind), cursor })}`;
}
export function limitsPath(bookId: string, filter: { status?: unknown; bankAccountId?: string } = {}, cursor?: string | null): string {
    return `/erp/books/${bookId}/payment-limits${query({ status: limitStatusOf(filter.status), bankAccountId: filter.bankAccountId, cursor })}`;
}
export function paymentAccountsPath(bookId: string): string {
    return `/erp/books/${bookId}/payment-accounts`;
}

/** Keep the open record in the address, so a reload or a shared link opens the same sheet. */
export function writeOpenPaymentRecord(param: 'payee' | 'amount' | 'limit', id: string | null): void {
    const url = new URL(window.location.href);
    if (id) url.searchParams.set(param, id);
    else url.searchParams.delete(param);
    window.history.replaceState(window.history.state, '', url.toString());
}

/** An account number in groups of four, as a bank prints it, so it can be read out. */
export function groupedIban(iban: string): string {
    return iban.replace(/(.{4})(?=.)/g, '$1 ');
}

/** An account by its last digits, as a list shows it. */
export function accountTail(tail: string | null): string {
    return `•••• ${tail ?? ''}`.trim();
}

/** What the supplier's newest approved bill says beside this account; null where no bill could say. */
export function billAccountOf(payee: Pick<PayeeWire, 'payeeKind' | 'billAccount'>): PayeeWire['billAccount'] | null {
    return payee.payeeKind === 'SUPPLIER' ? payee.billAccount : null;
}

/** Whether an amount is still to be paid: the figure left on a refused or withdrawn one is owed to nobody. */
export function stillOwed(amount: Pick<ObligationWire, 'status'>): boolean {
    return amount.status === 'PROPOSED' || amount.status === 'APPROVED';
}

// ─── What is sent ─────────────────────────────────────────────────────────

export interface SentCommand {
    input: string;
    commandId: string;
}

/**
 * The command id to send an input under: the one it was last sent under while
 * the input is the same, so a lost answer sent again finds the first record,
 * and a new one when anything changed.
 */
export function commandFor(last: SentCommand | null, body: unknown, prefix: string): SentCommand {
    const input = JSON.stringify(body);
    return last?.input === input ? last : { input, commandId: newErpCommandId(prefix) };
}

export type Prepared<Body, Missing extends string> = { missing: Missing; body: null } | { missing: null; body: Body };

export interface PayeeForm {
    payeeKind: ErpPayeeKind;
    supplierId: string;
    legalName: string;
    iban: string;
    bic: string;
}
export const EMPTY_PAYEE_FORM: PayeeForm = { payeeKind: 'SUPPLIER', supplierId: '', legalName: '', iban: '', bic: '' };
export type PayeeMissing = 'supplier' | 'legalName' | 'legalNameLong' | 'iban' | 'bic';

export function payeeBody(form: PayeeForm): Prepared<Record<string, string>, PayeeMissing> {
    const supplier = form.payeeKind === 'SUPPLIER';
    if (supplier && !form.supplierId) return { missing: 'supplier', body: null };
    const legalName = form.legalName.trim();
    const asBankText = toBankText(legalName, 200);
    if (!asBankText) return { missing: 'legalName', body: null };
    if (asBankText.length > PAYEE_NAME_MAX) return { missing: 'legalNameLong', body: null };
    const iban = checkedIban(form.iban);
    if (!iban) return { missing: 'iban', body: null };
    const bic = checkedBic(form.bic);
    if (!bic) return { missing: 'bic', body: null };
    return { missing: null, body: { payeeKind: form.payeeKind, ...(supplier ? { supplierId: form.supplierId } : {}), legalName, iban, bic } };
}

/** The payee kinds an amount of this kind may be paid to. */
export const OBLIGATION_PAYEE_KINDS: Record<ErpObligationKind, readonly ErpPayeeKind[]> = { TAX: ['TAX_AUTHORITY'], PAYROLL: ['EMPLOYEE', 'OTHER'] };

/** The payees an amount of this kind may name: of its kind, and still in use. */
export function payeesForAmount<P extends { payeeKind: ErpPayeeKind; status: ErpPayeeStatus }>(payees: readonly P[], kind: ErpObligationKind): P[] {
    return payees.filter((p) => OBLIGATION_PAYEE_KINDS[kind].includes(p.payeeKind) && (p.status === 'PENDING' || p.status === 'VERIFIED'));
}

export interface LiabilityAccount {
    id: string;
    code: string;
    label: string;
    currency: string | null;
    nature: string;
    restricted: boolean;
    requiredDimensions: string[];
}
/** The accounts of the chart that an amount in this currency may be owed on. */
export function liabilityAccounts<A extends LiabilityAccount>(accounts: readonly A[], currency: string): A[] {
    return accounts.filter((a) => a.nature === 'CREDIT' && !a.restricted && a.requiredDimensions.length === 0 && (a.currency === null || a.currency === currency));
}

export interface AmountForm {
    obligationKind: ErpObligationKind;
    label: string;
    sourceKey: string;
    sourceRevision: string;
    payeeId: string;
    ledgerAccountId: string;
    amount: string;
    currency: string;
    dueDay: string;
    filingId: string;
    /** НАП's payment code, '' for none recorded. */
    napPaymentCode: NapPaymentCode | '';
}
export const EMPTY_AMOUNT_FORM: AmountForm = {
    obligationKind: 'TAX', label: '', sourceKey: '', sourceRevision: '1', payeeId: '', ledgerAccountId: '', amount: '', currency: 'EUR', dueDay: '', filingId: '', napPaymentCode: '',
};
export type AmountMissing = 'label' | 'payee' | 'amount' | 'currency' | 'ledgerAccount' | 'dueDay' | 'sourceKey' | 'sourceRevision';
const SOURCE_KEY = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,79}$/;

export function amountBody(form: AmountForm): Prepared<Record<string, string | number>, AmountMissing> {
    const label = form.label.trim();
    const amount = form.amount.trim();
    const currency = form.currency.trim().toUpperCase();
    const sourceKey = form.sourceKey.trim();
    const sourceRevision = /^\d{1,6}$/.test(form.sourceRevision.trim()) ? Number(form.sourceRevision.trim()) : 0;
    const missing: AmountMissing | null = !label
        ? 'label'
        : !form.payeeId
          ? 'payee'
          : parseAmountMinor(amount) === null
            ? 'amount'
            : !/^[A-Z]{3}$/.test(currency)
              ? 'currency'
              : !form.dueDay
                ? 'dueDay'
                : !form.ledgerAccountId
                  ? 'ledgerAccount'
                  : !SOURCE_KEY.test(sourceKey)
                    ? 'sourceKey'
                    : sourceRevision < 1 || sourceRevision > 100_000
                      ? 'sourceRevision'
                      : null;
    if (missing) return { missing, body: null };
    return {
        missing: null,
        body: {
            obligationKind: form.obligationKind, sourceKey, sourceRevision, label, payeeId: form.payeeId, ledgerAccountId: form.ledgerAccountId,
            amount, currency, dueDay: form.dueDay, ...(form.obligationKind === 'TAX' && form.filingId ? { filingId: form.filingId } : {}),
            ...(takesNapCode(form) && form.napPaymentCode ? { napPaymentCode: form.napPaymentCode } : {}),
        },
    };
}

/** Whether an amount may name a payment code of НАП: a tax, in the one currency НАП takes. */
export function takesNapCode(form: Pick<AmountForm, 'obligationKind' | 'currency'>): boolean {
    return form.obligationKind === 'TAX' && form.currency.trim().toUpperCase() === NAP_PAYMENT_CURRENCY;
}

/** What an approved return left to pay, as the list a person prepares from reads it. */
export type PayableReturnsAnswer = Wire<ErpPayableReturns>;
export type PayableReturnWire = PayableReturnsAnswer['items'][number];
export const payableReturnsPath = (bookId: string) => `/erp/books/${bookId}/payable-returns`;

/** The form a person starts from: the return's own figures, and no payee or account, which they choose. */
export function amountFormFrom(from: PayableReturnWire, label: string): AmountForm {
    return {
        ...EMPTY_AMOUNT_FORM, label, sourceKey: from.sourceKey, sourceRevision: String(from.sourceRevision), amount: from.amount, currency: from.currency, dueDay: from.dueDay,
        filingId: from.filingId ?? '', napPaymentCode: from.napPaymentCode,
    };
}

/** A filed period in the reader's own words: which sentence, and its parts. Null for one we do not know how to read. */
export function periodWords(period: string): { key: 'month' | 'quarter' | 'year'; values: Record<string, string> } | null {
    const month = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(period);
    if (month) return { key: 'month', values: { month: month[2], year: month[1] } };
    const quarter = /^(\d{4})-Q([1-4])$/.exec(period);
    if (quarter) return { key: 'quarter', values: { quarter: quarter[2], year: quarter[1] } };
    return /^\d{4}$/.test(period) ? { key: 'year', values: { year: period } } : null;
}

/** What is to be typed to pay an amount to НАП, or null when there is nothing of it left to pay or the reader may not see it. */
export function napPaymentToMake(amount: ObligationWire): { amount: string; dueDay: string; facts: NonNullable<ObligationWire['napPayment']> } | null {
    if (amount.redacted || !amount.napPayment || !stillOwed(amount) || amount.currency !== NAP_PAYMENT_CURRENCY) return null;
    if (amount.remaining === null || amount.dueDay === null || parseAmountMinor(amount.remaining) === null) return null;
    return { amount: amount.remaining, dueDay: amount.dueDay, facts: amount.napPayment };
}

export interface LimitForm {
    bankAccountId: string;
    debtorBic: string;
    instructionMax: string;
    batchMax: string;
    dayMax: string;
    /** Empty: one approver is always enough. */
    secondApproverFrom: string;
    approvalDays: string;
}
export const EMPTY_LIMIT_FORM: LimitForm = { bankAccountId: '', debtorBic: '', instructionMax: '', batchMax: '', dayMax: '', secondApproverFrom: '', approvalDays: '5' };
export type LimitMissing = 'bankAccount' | 'debtorBic' | 'instructionMax' | 'batchMax' | 'dayMax' | 'order' | 'secondApproverFrom' | 'approvalDays';

export function limitBody(form: LimitForm): Prepared<Record<string, string | number | null>, LimitMissing> {
    if (!form.bankAccountId) return { missing: 'bankAccount', body: null };
    const debtorBic = checkedBic(form.debtorBic);
    if (!debtorBic) return { missing: 'debtorBic', body: null };
    const text = { instructionMax: form.instructionMax.trim(), batchMax: form.batchMax.trim(), dayMax: form.dayMax.trim() };
    const instruction = parseAmountMinor(text.instructionMax);
    if (instruction === null) return { missing: 'instructionMax', body: null };
    const batch = parseAmountMinor(text.batchMax);
    if (batch === null) return { missing: 'batchMax', body: null };
    const perDay = parseAmountMinor(text.dayMax);
    if (perDay === null) return { missing: 'dayMax', body: null };
    if (batch < instruction || perDay < batch) return { missing: 'order', body: null };
    const second = form.secondApproverFrom.trim();
    if (second && parseAmountMinor(second) === null) return { missing: 'secondApproverFrom', body: null };
    const approvalDays = /^\d{1,2}$/.test(form.approvalDays.trim()) ? Number(form.approvalDays.trim()) : 0;
    if (approvalDays < 1 || approvalDays > PAYMENT_APPROVAL_DAYS_MAX) return { missing: 'approvalDays', body: null };
    return { missing: null, body: { bankAccountId: form.bankAccountId, debtorBic, ...text, secondApproverFrom: second || null, approvalDays } };
}
