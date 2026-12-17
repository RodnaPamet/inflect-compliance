/**
 * The accounting adapter's contract (Inflect Business P07.2): what CRM asks a
 * connected book, and what it is told. Pure types and constants, no I/O.
 *
 * Every answer is a RESULT, never a throw: `ok` with a value, or a closed
 * failure code. A failure is never read as "nothing there": a book that could
 * not be reached has no customers CRM knows of, which is not the same as none.
 * An answer the adapter cannot read in the documented shape is
 * `UNEXPECTED_SHAPE`, and an answer in text where a list was expected says so
 * (`answeredInText`) rather than being read as empty.
 *
 * The transport is the only part that would reach a network. This deployment
 * gives a real provider none (`unreachableTransport`), so a NULA connection's
 * every read answers `NOT_REACHABLE`; the synthetic test company answers
 * in-process (`fixture.ts`).
 */

/** A request in the provider's documented terms. */
export interface AccountingRequest {
    method: 'GET' | 'POST';
    /** The documented path, e.g. `/api/v1/customers`. */
    path: string;
    query?: Readonly<Record<string, string>>;
    body?: unknown;
}

/** What came back: the status and the raw body text, read whole. */
export interface AccountingResponse {
    status: number;
    text: string;
    /** `Retry-After`, in seconds, when the book gave one. */
    retryAfterSeconds?: number | null;
}

/**
 * Sends one request and reads its answer. It throws `AccountingTransportError`
 * when nothing usable came back (not reachable, cut off at a deadline).
 */
export type AccountingTransport = (request: AccountingRequest) => Promise<AccountingResponse>;

/** Why a transport produced no answer. */
export type AccountingTransportFailure = 'NOT_REACHABLE' | 'TIMEOUT';

export class AccountingTransportError extends Error {
    constructor(readonly code: AccountingTransportFailure) {
        super(code === 'TIMEOUT' ? 'The accounting book did not answer in time.' : 'The accounting book could not be reached.');
        this.name = 'AccountingTransportError';
    }
}

/** Why an operation has no value. Closed: a new code is a decision. */
export const ACCOUNTING_FAILURES = [
    'NOT_REACHABLE',
    'TIMEOUT',
    'REFUSED',
    'NOT_FOUND',
    'RATE_LIMITED',
    'UNAVAILABLE',
    'UNEXPECTED_SHAPE',
    'TOO_LARGE',
] as const;
export type AccountingFailure = (typeof ACCOUNTING_FAILURES)[number];

export type AccountingResult<T> =
    | { ok: true; value: T }
    | { ok: false; code: AccountingFailure; retryAfterSeconds?: number | null };

/** The most of an answer the adapter reads; more is `TOO_LARGE`. */
export const ACCOUNTING_RESPONSE_MAX_BYTES = 1_000_000;

/** A customer in the book: its numeric id, as digits. */
export interface AccountingCustomer {
    externalId: string;
    /** The book's name for it, when it gave one. Never stored by CRM. */
    displayName: string | null;
    /** The company number the book holds, when it gave one. */
    companyNumber: string | null;
}

/** A saleable item in the book. */
export interface AccountingItem {
    externalId: string;
    description: string | null;
    unitLabel: string | null;
}

/** A document template in the book. */
export interface AccountingTemplate {
    externalId: string;
    templateLabel: string | null;
}

/** One page of a paged list, as the book numbered it. */
export interface AccountingPage<T> {
    records: T[];
    page: number;
    nextPage: number | null;
    lastPage: number;
}

/** An invoice the book returned for a number. */
export interface AccountingInvoiceMatch {
    externalId: string;
    invoiceNumber: string | null;
    customerExternalId: string | null;
    currency: string | null;
}

/**
 * What the book said about an invoice number. `answeredInText`: it answered
 * with text, not a list, so CRM cannot tell "none" from "could not say" (the
 * documented examples include strings); `matches` is then empty and means
 * nothing. Several matches are possible: a number alone is not an identity.
 */
export interface AccountingInvoiceLookup {
    matches: AccountingInvoiceMatch[];
    answeredInText: boolean;
}

/** One line of an invoice CRM asks the book to create, as decimal text. */
export interface AccountingInvoiceItem {
    quantity: string;
    price: string;
    description: string;
}

/**
 * An invoice CRM asks the book to create (P07.3). Amounts are decimal text in
 * the currency's major unit: the item prices exclude VAT (`priceType: 'net'`),
 * and `vatAmount` is the VAT the revision priced. `tags` carries the attempt's
 * own tag, which is how the book's record is found again when its answer is
 * lost.
 */
export interface AccountingInvoiceDraft {
    customerExternalId: string;
    currency: string;
    /** The invoice date, `YYYY-MM-DD`. */
    invoicedOn: string;
    paymentMethod: 'bank_transfer';
    priceType: 'net';
    vatAmount: string;
    items: AccountingInvoiceItem[];
    tags: string[];
}

/**
 * What came of asking the book to create an invoice. `NOT_SENT`: the request
 * never left (the book could not be reached). `NO_ANSWER`: it may have
 * arrived, and nothing came back (a deadline passed). `ANSWERED`: the book's
 * status, the invoice id and number its body named (if any could be read),
 * and what the body was. None of these proves an invoice exists, and none
 * proves one does not: CRM confirms an invoice by reading it back.
 */
export type AccountingIssueAnswer =
    | { kind: 'NOT_SENT' }
    | { kind: 'NO_ANSWER' }
    | {
          kind: 'ANSWERED';
          status: number;
          invoiceId: string | null;
          invoiceNumber: string | null;
          body: 'JSON' | 'TEXT' | 'TOO_LARGE';
      };

/** An invoice's amount and what is unpaid on it, as the book's closing operations state them, in minor units. */
export interface AccountingInvoiceClosing {
    externalId: string;
    currency: string;
    amountMinor: number;
    unpaidMinor: number;
    /**
     * How many closing operations (payments, offsets, reversals) the book
     * listed, or null when it listed none at all. A count, never the
     * operations: what each one means is unverified (an accountant's question).
     */
    operationCount: number | null;
}

/** An invoice the book lists. Its gross is in minor units of its currency, when the book gave both. */
export interface AccountingInvoiceRecord {
    externalId: string;
    invoiceNumber: string | null;
    customerExternalId: string | null;
    currency: string | null;
    grossMinor: number | null;
    tags: string[];
}

/**
 * A page of the book's invoices updated since a time. `answeredInText`: the
 * book answered with text, so CRM cannot tell "none" from "could not say", and
 * `records` means nothing.
 */
export interface AccountingInvoiceListPage {
    records: AccountingInvoiceRecord[];
    nextPage: number | null;
    answeredInText: boolean;
}

/** What CRM can ask a connected book. */
export interface AccountingAdapter {
    listCustomers(page: number): Promise<AccountingResult<AccountingPage<AccountingCustomer>>>;
    getCustomer(externalId: string): Promise<AccountingResult<AccountingCustomer>>;
    listItems(page: number): Promise<AccountingResult<AccountingPage<AccountingItem>>>;
    listTemplates(): Promise<AccountingResult<AccountingTemplate[]>>;
    findInvoicesByNumber(invoiceNumber: string): Promise<AccountingResult<AccountingInvoiceLookup>>;
    /**
     * Ask the book to create an invoice (P07.3). It throws only what the
     * transport threw that is not an `AccountingTransportError`: CRM cannot
     * tell how far such a request got, so the caller leaves the attempt as it
     * was written (being sent) rather than guess.
     */
    createInvoice(draft: AccountingInvoiceDraft): Promise<AccountingIssueAnswer>;
    /** Read an invoice's amount and unpaid amount back by its id. */
    getInvoiceClosing(externalId: string): Promise<AccountingResult<AccountingInvoiceClosing>>;
    /** List the book's invoices updated since `updatedFrom` (an ISO time), one page at a time. */
    listInvoices(page: number, updatedFrom: string): Promise<AccountingResult<AccountingInvoiceListPage>>;
}

/** A customer id as the book keys it: digits only, at most 18. */
export function isExternalCustomerId(value: unknown): value is string {
    return typeof value === 'string' && /^[0-9]{1,18}$/.test(value);
}

/** An item id: letters, digits, dots, dashes and underscores, at most 64, starting with a letter or digit. */
export function isExternalItemId(value: unknown): value is string {
    return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(value);
}
