/**
 * What the supplier bill screens work out in the browser: the paths they
 * read, the review form and its checks (the server's own arithmetic), and the
 * figures of a protocol under чл. 117 before it is issued. Safe for a client
 * component: `lib/erp/bills.ts` needs Node, so only its types come from it.
 */
import type { ErpBillTaxToCost } from '@/app-layer/usecases/erp/bill-tax-to-cost';
import type { ErpSelfChargeProtocolView } from '@/app-layer/usecases/erp/self-charge-protocols';
import type { ErpSupplierBillDetail } from '@/app-layer/usecases/erp/supplier-bills';
import type { ErpBillFlag } from './bills';
import { minorAsText, parseAmountMinor } from './ledger';
import type { Wire } from './ledger-ui';
import { eurRateMicro, inEuroMinor, priceSale, storedBillLines, vatOf, type PricedSale } from './pricing';
import { ERP_PROTOCOL_VOID_CODES, PROTOCOL_RATE_BP } from './protocols';

/** `vatCheck` comes with one bill alone: a list does not read it. */
export type BillWire = Omit<Wire<ErpSupplierBillDetail>, 'vatCheck'> & { readonly vatCheck?: Wire<ErpSupplierBillDetail>['vatCheck'] };
export type ProtocolWire = Wire<ErpSelfChargeProtocolView>;

export const BILL_PAGE_SIZE = 50;
export const BILL_STATUSES = ['CAPTURED', 'APPROVED', 'REJECTED'] as const;
export type BillStatus = (typeof BILL_STATUSES)[number];
export const BILL_STATUS_VARIANT = { CAPTURED: 'warning', APPROVED: 'success', REJECTED: 'neutral' } as const;
export const BILL_REJECT_CODES = ['DUPLICATE', 'NOT_OURS', 'ILLEGIBLE', 'WRONG_SUPPLIER', 'OTHER'] as const;
export const PROTOCOL_STATUSES = ['ISSUED', 'VOIDED'] as const;
export type ProtocolStatus = (typeof PROTOCOL_STATUSES)[number];
export const PROTOCOL_STATUS_VARIANT = { ISSUED: 'success', VOIDED: 'neutral' } as const;
export const PROTOCOL_VOID_CODES = ERP_PROTOCOL_VOID_CODES;

/** A calendar day some days later (`lib/erp/sales.ts` has the same, and needs Node). */
export function addDays(day: string, n: number): string {
    return new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
}

/** What the upload takes, as the server does. */
export const BILL_FILE_ACCEPT = '.pdf,.png,.jpg,.jpeg,application/pdf,image/png,image/jpeg';
export const BILL_FILE_MAX_MB = 10;

export const billStatusOf = (value: unknown): BillStatus | undefined => BILL_STATUSES.find((s) => s === value);
export const protocolStatusOf = (value: unknown): ProtocolStatus | undefined => PROTOCOL_STATUSES.find((s) => s === value);

/** What the server would take from this person now, about one bill. */
export interface BillCan {
    approve: boolean;
    /** They could approve, but uploaded this one: somebody else has to. */
    ownUpload: boolean;
    reject: boolean;
    post: boolean;
    /** Part of its VAT belongs to its cost, and this person may put it there now. */
    moveTax: boolean;
    protocol: boolean;
}

/** Where the part of its VAT that cannot be claimed stands. */
export type BillTaxToCost = ErpBillTaxToCost;

export interface AccountChoice {
    value: string;
    label: string;
}

export interface BillAccounts {
    expense: AccountChoice[];
    payable: AccountChoice[];
    vat: AccountChoice[];
}

/** The account the starter chart keeps for this, when the book has it; else the only one there is. */
export function defaultAccount(accounts: readonly AccountChoice[], code: string): string {
    return accounts.find((a) => a.value === code)?.value ?? (accounts.length === 1 ? accounts[0].value : '');
}

// ─── Paths ────────────────────────────────────────────────────────────────

export const BILLS_PATH = '/erp/supplier-bills';
export const PROTOCOLS_PATH = '/erp/protocols';

export interface BillListFilter {
    bookId: string;
    status?: string | null;
    supplierId?: string | null;
}

export function billListPath(filter: BillListFilter, cursor?: string | null): string {
    const query = new URLSearchParams({ bookId: filter.bookId });
    if (filter.status) query.set('status', filter.status);
    if (filter.supplierId) query.set('supplierId', filter.supplierId);
    query.set('limit', String(BILL_PAGE_SIZE));
    if (cursor) query.set('cursor', cursor);
    return `${BILLS_PATH}?${query}`;
}

export function protocolListPath(filter: { bookId: string; status?: string | null }, cursor?: string | null): string {
    const query = new URLSearchParams({ bookId: filter.bookId });
    if (filter.status) query.set('status', filter.status);
    query.set('limit', String(BILL_PAGE_SIZE));
    if (cursor) query.set('cursor', cursor);
    return `${PROTOCOLS_PATH}?${query}`;
}

export function supplierPickerPath(term: string): string {
    const query = new URLSearchParams({ status: 'ACTIVE', limit: '50' });
    if (term.trim()) query.set('q', term.trim());
    return `/erp/suppliers?${query}`;
}

export const billPath = (billId: string) => `${BILLS_PATH}/${billId}`;
export const protocolPath = (protocolId: string) => `${PROTOCOLS_PATH}/${protocolId}`;
export const protocolPdfPath = (protocolId: string, lang: 'bg' | 'en') => `${PROTOCOLS_PATH}/${protocolId}/pdf?lang=${lang}`;

// ─── The review form ──────────────────────────────────────────────────────

/** Currencies a bill is usually in, the euro first. All have two decimals, as the books keep amounts. */
export const BILL_CURRENCIES = ['EUR', 'USD', 'GBP', 'CHF', 'BGN', 'TRY', 'RON', 'PLN', 'CZK', 'HUF', 'SEK', 'DKK', 'NOK', 'CAD', 'AUD'] as const;

/** The fixed rate of the lev, which needs nobody to type it. */
const LEV_PER_EURO = '1.95583';

export const needsRate = (currency: string): boolean => currency !== '' && currency !== 'EUR' && currency !== 'BGN';

export interface BillDraftLine {
    key: string;
    vatRateBp: number;
    net: string;
}

export interface BillDraft {
    billNumber: string;
    documentDay: string;
    dueDay: string;
    /** True once the person chose the due day: until then it follows the bill's day. */
    dueDayChosen: boolean;
    currency: string;
    eurRate: string;
    eurRateDay: string;
    /** ECB while the rate is the published one as it was taken; typing either field makes it a typed one. */
    eurRateSource: 'ECB' | 'TYPED';
    lines: BillDraftLine[];
    total: string;
    iban: string;
    expenseAccountCode: string;
}

/** An amount as typed ("1 200,50") in the one form the server takes. */
export const amountText = (text: string): string => text.replace(/[\s\u00a0\u202f]/g, '').replace(',', '.');

const amountMinor = (text: string): number | null => parseAmountMinor(amountText(text));

/** The due day a bill gets by the supplier's payment terms. */
export function dueDayBy(documentDay: string, termsDays: number | null | undefined): string {
    return documentDay ? addDays(documentDay, termsDays ?? 0) : '';
}

/** The form as it opens: what was read off the file, and a sensible default for the rest. */
export function draftOf(bill: Pick<BillWire, 'reading' | 'supplier'>, expenseAccountCode: string): BillDraft {
    const read = bill.reading;
    const documentDay = read.documentDay.value ?? '';
    const typed = (value: number | null) => (value === null ? '' : minorAsText(value));
    const abroad = bill.supplier !== null && bill.supplier.countryCode !== 'BG';
    const lines = (read.lines.value ?? []).map((l, i) => ({ key: `read-${i}`, vatRateBp: l.vatRateBp, net: minorAsText(l.netMinor) }));
    return {
        billNumber: read.billNumber.value ?? '',
        documentDay,
        dueDay: read.dueDay.value ?? dueDayBy(documentDay, bill.supplier?.paymentTermsDays),
        dueDayChosen: read.dueDay.value !== null,
        currency: read.currency.value ?? 'EUR',
        eurRate: '',
        eurRateDay: '',
        eurRateSource: 'TYPED',
        lines: lines.length > 0 ? lines : [{ key: 'first', vatRateBp: abroad ? 0 : 2000, net: '' }],
        total: typed(read.totalGrossMinor.value),
        iban: '',
        expenseAccountCode,
    };
}

export interface BillTotals {
    priced: PricedSale;
    /** The typed total, when it reads as an amount. */
    totalMinor: number | null;
    /** The typed total less what the lines come to; null while the total is not an amount. */
    differenceMinor: number | null;
}

/** What the lines come to, by the server's own arithmetic; null while a line is not an amount. */
export function billTotals(draft: Pick<BillDraft, 'lines' | 'total'>): BillTotals | null {
    const lines: Array<{ label: string; vatRateBp: number; netMinor: number }> = [];
    for (const l of draft.lines) {
        const netMinor = amountMinor(l.net);
        if (netMinor === null) return null;
        lines.push({ label: '-', vatRateBp: l.vatRateBp, netMinor });
    }
    if (lines.length === 0) return null;
    const priced = priceSale(lines);
    const totalMinor = amountMinor(draft.total);
    return { priced, totalMinor, differenceMinor: totalMinor === null ? null : totalMinor - priced.grossMinor };
}

/** An amount in euro: as it is, by the lev's fixed rate, or by the typed one; null while there is no rate. */
export function inEuro(minor: number, currency: string, eurRate: string): number | null {
    if (currency === 'EUR') return minor;
    const rate = currency === 'BGN' ? LEV_PER_EURO : amountText(eurRate);
    return eurRateMicro(rate) === null ? null : inEuroMinor(minor, rate);
}

/** Whether an account number is a real IBAN: its shape and its check digits. */
export function ibanLooksRight(value: string): boolean {
    const iban = value.replace(/\s+/g, '').toUpperCase();
    if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(iban)) return false;
    let rest = 0;
    for (const c of `${iban.slice(4)}${iban.slice(0, 4)}`) {
        for (const digit of String(parseInt(c, 36))) rest = (rest * 10 + Number(digit)) % 97;
    }
    return rest === 1;
}

export type BillFieldName = 'billNumber' | 'documentDay' | 'dueDay' | 'currency' | 'eurRate' | 'eurRateDay' | 'lines' | 'total' | 'iban' | 'expenseAccountCode' | 'flags';

/** The first thing the server would refuse, by the field it is about; null when nothing is missing. */
export function billProblem(draft: BillDraft, flags: readonly string[], acknowledged: ReadonlySet<string>): BillFieldName | null {
    const number = draft.billNumber.trim();
    // The server compares numbers by their Latin letters and digits, so one of them is needed.
    if (number.length > 40 || !/[A-Za-z0-9]/.test(number.normalize('NFKC'))) return 'billNumber';
    if (!draft.documentDay) return 'documentDay';
    if (!draft.dueDay || draft.dueDay < draft.documentDay || draft.dueDay > addDays(draft.documentDay, 365)) return 'dueDay';
    if (!draft.currency) return 'currency';
    if (needsRate(draft.currency)) {
        if (eurRateMicro(amountText(draft.eurRate)) === null) return 'eurRate';
        if (!draft.eurRateDay || draft.eurRateDay > addDays(draft.documentDay, 31) || draft.eurRateDay < addDays(draft.documentDay, -31)) return 'eurRateDay';
    }
    const totals = billTotals(draft);
    if (!totals) return 'lines';
    if (totals.differenceMinor !== 0) return 'total';
    if (draft.iban.trim() && !ibanLooksRight(draft.iban)) return 'iban';
    if (!draft.expenseAccountCode) return 'expenseAccountCode';
    if (flags.some((f) => !acknowledged.has(f))) return 'flags';
    return null;
}

/** What an approval sends. */
export function approvalBody(draft: BillDraft, expectedVersion: number, acknowledged: ReadonlySet<string>) {
    return {
        expectedVersion,
        billNumber: draft.billNumber.trim(),
        documentDay: draft.documentDay,
        dueDay: draft.dueDay,
        currency: draft.currency,
        ...(needsRate(draft.currency) ? { eurRate: amountText(draft.eurRate), eurRateDay: draft.eurRateDay, eurRateSource: draft.eurRateSource } : {}),
        lines: draft.lines.map((l) => ({ vatRateBp: l.vatRateBp, net: amountText(l.net) })),
        total: amountText(draft.total),
        iban: draft.iban.replace(/\s+/g, '').toUpperCase() || null,
        expenseAccountCode: draft.expenseAccountCode,
        acknowledgedFlags: [...acknowledged],
    };
}

/** What a person is asked to check, in one order. */
export const BILL_FLAGS = [
    'DUPLICATE_NUMBER', 'IBAN_CHANGED', 'IBAN_INVALID', 'SUPPLIER_MISMATCH', 'TOTALS_MISMATCH', 'LOW_CONFIDENCE',
] as const satisfies readonly ErpBillFlag[];

/**
 * The flags of one bill, those the server named on the last try included.
 * When nothing at all could be read off the file, the three flags a blank
 * reading always gets are one question: were the fields copied from the file.
 */
export function flagGroups(flags: Iterable<string>, reading: BillWire['reading']): Array<{ id: string; flags: string[] }> {
    const present = new Set(flags);
    const listed = BILL_FLAGS.filter((f) => present.has(f)) as string[];
    if (!readNothing(reading)) return listed.map((f) => ({ id: f, flags: [f] }));
    const blank = new Set(['SUPPLIER_MISMATCH', 'TOTALS_MISMATCH', 'LOW_CONFIDENCE']);
    const together = listed.filter((f) => blank.has(f));
    const own = listed.filter((f) => !blank.has(f)).map((f) => ({ id: f, flags: [f] }));
    return together.length > 0 ? [...own, { id: 'NOTHING_READ', flags: together }] : own;
}

export function readNothing(reading: BillWire['reading']): boolean {
    return [reading.supplierVat, reading.billNumber, reading.documentDay, reading.lines, reading.totalGrossMinor].every((f) => f.value === null);
}

// ─── The protocol ─────────────────────────────────────────────────────────

/** The base and the 20 % a protocol will carry, in euro, line by line as the server works them out. */
export function protocolFigures(bill: Pick<BillWire, 'currency' | 'linesJson' | 'eurRate'>): { baseMinor: number; vatMinor: number } | null {
    let baseMinor = 0;
    let vatMinor = 0;
    for (const line of storedBillLines(bill.linesJson)) {
        const base = inEuro(line.netMinor, bill.currency ?? '', bill.eurRate ?? '');
        if (base === null) return null;
        baseMinor += base;
        vatMinor += vatOf(base, PROTOCOL_RATE_BP);
    }
    return { baseMinor, vatMinor };
}
