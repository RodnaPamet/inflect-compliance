/**
 * The Nula adapter (Inflect Business P07.2): the provider's documented
 * operations (guide/CRM.md, "Accounting adapter checklist"), as requests and
 * strict readers of their answers. It speaks only through the transport it is
 * given, and this deployment gives the real service none: a NULA connection's
 * transport is `unreachableTransport`, so nothing here contacts Nula. The
 * synthetic test company (`fixture.ts`) answers the same requests in-process,
 * in the same shapes, which is how the readers are exercised.
 *
 * The readers trust nothing they were not promised. A customer key is a
 * number (or digits); a page carries `current_page`, `next_page` and
 * `last_page` that agree with each other; a single record may come bare or
 * under `data` (the documentation shows both); an invoice lookup may answer
 * with text, which is reported as text, never as "no invoice". A name the
 * book returns is passed to the caller and never logged here.
 *
 * Creating an invoice (P07.3) is reported as what happened to the request,
 * never as an outcome: a request that may have arrived and got no answer is
 * `NO_ANSWER`, and an answer naming an invoice is only a claim until the
 * invoice is read back (`getInvoiceClosing`). Amounts the book states are read
 * as decimal text (or a plain JSON number) into minor units, refused rather
 * than rounded.
 */
import { normaliseCurrency, parseAmountToMinor } from '../money';
import {
    ACCOUNTING_RESPONSE_MAX_BYTES,
    AccountingTransportError,
    type AccountingAdapter,
    type AccountingCustomer,
    type AccountingFailure,
    type AccountingInvoiceClosing,
    type AccountingInvoiceDraft,
    type AccountingInvoiceListPage,
    type AccountingInvoiceLookup,
    type AccountingInvoiceMatch,
    type AccountingInvoiceRecord,
    type AccountingIssueAnswer,
    type AccountingItem,
    type AccountingPage,
    type AccountingRequest,
    type AccountingResult,
    type AccountingTemplate,
    type AccountingTransport,
} from './contract';

/** The documented paths, under `/api/v1`. */
export const NULA_PATHS = {
    customers: '/api/v1/customers',
    customer: (id: string) => `/api/v1/customers/${id}`,
    items: '/api/v1/getItems',
    templates: '/api/v1/getDocumentTemplates',
    invoicesByNumber: '/api/v1/getInvoicesByNumber',
    createInvoice: '/api/v1/createInvoice',
    invoices: '/api/v1/getInvoices',
    closing: (id: string) => `/api/v1/invoice/${id}/closingOperations`,
} as const;

/** The most records one page may carry before the answer is refused as too large. */
const PAGE_RECORDS_MAX = 500;
/** The most characters of a name or description passed on. */
const TEXT_MAX = 200;

/** A transport for a book this deployment does not contact. */
export const unreachableTransport: AccountingTransport = async () => {
    throw new AccountingTransportError('NOT_REACHABLE');
};

type Parsed = { kind: 'json'; value: unknown } | { kind: 'text' };

function parseBody(text: string): Parsed {
    try {
        return { kind: 'json', value: JSON.parse(text) as unknown };
    } catch {
        return { kind: 'text' };
    }
}

function isObject(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A numeric key as digits: a non-negative safe integer, or a string of 1 to 18 digits. */
export function numericKey(value: unknown): string | null {
    if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return String(value);
    if (typeof value === 'string' && /^[0-9]{1,18}$/.test(value)) return value;
    return null;
}

/** An item or template key: a numeric key, or 1 to 64 letters, digits, dots, dashes and underscores. */
function itemKey(value: unknown): string | null {
    const numeric = numericKey(value);
    if (numeric) return numeric;
    if (typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(value)) return value;
    return null;
}

/** Optional printable text, trimmed and bounded; null when absent or empty. */
function optionalText(value: unknown): string | null | undefined {
    if (value === undefined || value === null) return null;
    if (typeof value !== 'string') return undefined;
    const text = value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
    return text ? text.slice(0, TEXT_MAX) : null;
}

function positiveInt(value: unknown): number | null {
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 ? value : null;
}

/** The records of a list answer: a bare array, or one under `data`. */
function listOf(value: unknown): unknown[] | null {
    if (Array.isArray(value)) return value;
    if (isObject(value) && Array.isArray(value.data)) return value.data;
    return null;
}

/** A single record: bare, or under `data`. */
function recordOf(value: unknown): Record<string, unknown> | null {
    if (isObject(value) && isObject(value.data)) return value.data;
    if (isObject(value)) return value;
    return null;
}

function fail<T>(code: AccountingFailure, retryAfterSeconds?: number | null): AccountingResult<T> {
    return retryAfterSeconds != null ? { ok: false, code, retryAfterSeconds } : { ok: false, code };
}

/** Read a customer record, or null when it is not one. */
export function readCustomer(value: unknown): AccountingCustomer | null {
    if (!isObject(value)) return null;
    const externalId = numericKey(value.id);
    const displayName = optionalText(value.name);
    const companyNumber = optionalText(value.eik);
    if (!externalId || displayName === undefined || companyNumber === undefined) return null;
    return { externalId, displayName, companyNumber };
}

/** Read an item record, or null when it is not one. */
export function readItem(value: unknown): AccountingItem | null {
    if (!isObject(value)) return null;
    const externalId = itemKey(value.id);
    const description = optionalText(value.name ?? value.description);
    const unitLabel = optionalText(value.unit);
    if (!externalId || description === undefined || unitLabel === undefined) return null;
    return { externalId, description, unitLabel };
}

/** Read a template record, or null when it is not one. */
export function readTemplate(value: unknown): AccountingTemplate | null {
    if (!isObject(value)) return null;
    const externalId = itemKey(value.id);
    const templateLabel = optionalText(value.name);
    if (!externalId || templateLabel === undefined) return null;
    return { externalId, templateLabel };
}

/** Read an invoice record from a lookup, or null when it is not one. */
export function readInvoiceMatch(value: unknown): AccountingInvoiceMatch | null {
    if (!isObject(value)) return null;
    const externalId = numericKey(value.id);
    if (!externalId) return null;
    const rawNumber = value.number ?? value.invoice_number;
    const invoiceNumber =
        typeof rawNumber === 'number' && Number.isSafeInteger(rawNumber) ? String(rawNumber) : optionalText(rawNumber);
    const customerExternalId = value.customer_id === undefined || value.customer_id === null ? null : numericKey(value.customer_id);
    const currency = optionalText(value.currency_code);
    if (invoiceNumber === undefined || currency === undefined) return null;
    if (value.customer_id !== undefined && value.customer_id !== null && customerExternalId === null) return null;
    return { externalId, invoiceNumber, customerExternalId, currency: currency ? currency.toUpperCase() : null };
}

/**
 * Read a paged answer: `current_page`, `next_page` and `last_page` must be
 * present and agree (a next page only before the last, after this one), and
 * every record must read.
 */
export function readPage<T>(value: unknown, read: (record: unknown) => T | null): AccountingResult<AccountingPage<T>> {
    if (!isObject(value)) return fail('UNEXPECTED_SHAPE');
    const page = positiveInt(value.current_page);
    const lastPage = positiveInt(value.last_page);
    const nextPage = value.next_page === null ? null : positiveInt(value.next_page);
    const rows = listOf(value);
    if (page === null || lastPage === null || rows === null) return fail('UNEXPECTED_SHAPE');
    if (value.next_page !== null && nextPage === null) return fail('UNEXPECTED_SHAPE');
    if (page > lastPage) return fail('UNEXPECTED_SHAPE');
    if (nextPage === null ? page !== lastPage : nextPage <= page || nextPage > lastPage) return fail('UNEXPECTED_SHAPE');
    if (rows.length > PAGE_RECORDS_MAX) return fail('TOO_LARGE');
    const records: T[] = [];
    for (const row of rows) {
        const record = read(row);
        if (record === null) return fail('UNEXPECTED_SHAPE');
        records.push(record);
    }
    return { ok: true, value: { records, page, nextPage, lastPage } };
}

/**
 * Read an invoice lookup. A list (bare or under `data`) is the matches; a
 * single invoice is one match; text, or a JSON string, is `answeredInText`
 * with no matches, because it cannot say "none".
 */
export function readInvoiceLookup(parsed: Parsed): AccountingResult<AccountingInvoiceLookup> {
    if (parsed.kind === 'text' || typeof parsed.value === 'string') {
        return { ok: true, value: { matches: [], answeredInText: true } };
    }
    const rows = listOf(parsed.value);
    const list = rows ?? (isObject(parsed.value) && parsed.value.id !== undefined ? [parsed.value] : null);
    if (list === null) return fail('UNEXPECTED_SHAPE');
    if (list.length > PAGE_RECORDS_MAX) return fail('TOO_LARGE');
    const matches: AccountingInvoiceMatch[] = [];
    for (const row of list) {
        const match = readInvoiceMatch(row);
        if (match === null) return fail('UNEXPECTED_SHAPE');
        matches.push(match);
    }
    return { ok: true, value: { matches, answeredInText: false } };
}

/** The most tags of an invoice passed on, and the most characters of one. */
const TAGS_MAX = 20;
const TAG_MAX = 100;

/** An amount the book states (decimal text, or a plain JSON number) as minor units of `currency`, or null. */
export function amountMinor(value: unknown, currency: string): number | null {
    const text = typeof value === 'number' && Number.isFinite(value) ? String(value) : value;
    if (typeof text !== 'string') return null;
    const parsed = parseAmountToMinor(text, currency);
    return parsed.ok ? parsed.minor : null;
}

function invoiceNumberOf(value: unknown): string | null | undefined {
    return typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : optionalText(value);
}

/** The invoice a create answer names: its id (under `id` or `invoice_id`) and number, bare or under `data`. */
export function readCreatedInvoice(value: unknown): { invoiceId: string; invoiceNumber: string | null } | null {
    const record = recordOf(value);
    if (!record) return null;
    const invoiceId = numericKey(record.id ?? record.invoice_id);
    const invoiceNumber = invoiceNumberOf(record.number ?? record.invoice_number);
    if (!invoiceId || invoiceNumber === undefined) return null;
    return { invoiceId, invoiceNumber };
}

/**
 * Read an invoice's closing operations: it must be the invoice asked for, in a
 * currency, with an amount and an unpaid amount CRM can read exactly (unpaid
 * at most the amount), and its operations a list.
 */
export function readInvoiceClosing(value: unknown, externalId: string): AccountingInvoiceClosing | null {
    const record = recordOf(value);
    if (!record) return null;
    if (numericKey(record.invoice_id ?? record.id) !== externalId) return null;
    const currency = typeof record.currency_code === 'string' ? normaliseCurrency(record.currency_code) : null;
    if (!currency) return null;
    const amount = amountMinor(record.amount, currency);
    const unpaid = amountMinor(record.unpaid_amount, currency);
    if (amount === null || unpaid === null || unpaid > amount) return null;
    if (record.closing_operations !== undefined && !Array.isArray(record.closing_operations)) return null;
    const operationCount = Array.isArray(record.closing_operations) ? record.closing_operations.length : null;
    return { externalId, currency, amountMinor: amount, unpaidMinor: unpaid, operationCount };
}

/** Read an invoice from the book's list, or null when it is not one. */
export function readInvoiceRecord(value: unknown): AccountingInvoiceRecord | null {
    if (!isObject(value)) return null;
    const externalId = numericKey(value.id);
    const invoiceNumber = invoiceNumberOf(value.number ?? value.invoice_number);
    const customerExternalId = value.customer_id === undefined || value.customer_id === null ? null : numericKey(value.customer_id);
    if (!externalId || invoiceNumber === undefined) return null;
    if (value.customer_id !== undefined && value.customer_id !== null && customerExternalId === null) return null;
    let currency: string | null = null;
    if (value.currency_code !== undefined && value.currency_code !== null) {
        currency = typeof value.currency_code === 'string' ? normaliseCurrency(value.currency_code) : null;
        if (!currency) return null;
    }
    const total = value.total ?? value.amount;
    let grossMinor: number | null = null;
    if (total !== undefined && total !== null) {
        if (!currency) return null;
        grossMinor = amountMinor(total, currency);
        if (grossMinor === null) return null;
    }
    let tags: string[] = [];
    if (value.tags !== undefined && value.tags !== null) {
        if (!Array.isArray(value.tags) || value.tags.length > TAGS_MAX) return null;
        if (!value.tags.every((tag): tag is string => typeof tag === 'string' && tag.length >= 1 && tag.length <= TAG_MAX)) return null;
        tags = value.tags;
    }
    return { externalId, invoiceNumber, customerExternalId, currency, grossMinor, tags };
}

/**
 * Read a page of the invoice list: a paged answer as for customers, or a bare
 * list (one page); text, or a JSON string, is `answeredInText` and means
 * nothing.
 */
export function readInvoiceListPage(parsed: Parsed): AccountingResult<AccountingInvoiceListPage> {
    if (parsed.kind === 'text' || typeof parsed.value === 'string') {
        return { ok: true, value: { records: [], nextPage: null, answeredInText: true } };
    }
    if (Array.isArray(parsed.value)) {
        if (parsed.value.length > PAGE_RECORDS_MAX) return fail('TOO_LARGE');
        const records: AccountingInvoiceRecord[] = [];
        for (const row of parsed.value) {
            const record = readInvoiceRecord(row);
            if (!record) return fail('UNEXPECTED_SHAPE');
            records.push(record);
        }
        return { ok: true, value: { records, nextPage: null, answeredInText: false } };
    }
    const page = readPage(parsed.value, readInvoiceRecord);
    if (!page.ok) return page;
    return { ok: true, value: { records: page.value.records, nextPage: page.value.nextPage, answeredInText: false } };
}

/** The create request's body, in the documented field names. */
export function createInvoiceBody(draft: AccountingInvoiceDraft): Record<string, unknown> {
    return {
        customerID: draft.customerExternalId,
        payment_method: draft.paymentMethod,
        invoiced_at: draft.invoicedOn,
        created_at: draft.invoicedOn,
        currency_code: draft.currency,
        vat_amount: draft.vatAmount,
        price_type: draft.priceType,
        items: draft.items.map((item) => ({ quantity: item.quantity, price: item.price, description: item.description })),
        tags: draft.tags,
    };
}

/**
 * Send a create request and report what happened to it. Only a transport
 * that says it could not reach the book makes it `NOT_SENT`; a deadline is
 * `NO_ANSWER`; any other throw is passed on, because how far that request got
 * is not known.
 */
async function sendCreate(transport: AccountingTransport, request: AccountingRequest): Promise<AccountingIssueAnswer> {
    let response;
    try {
        response = await transport(request);
    } catch (err) {
        if (err instanceof AccountingTransportError) return err.code === 'NOT_REACHABLE' ? { kind: 'NOT_SENT' } : { kind: 'NO_ANSWER' };
        throw err;
    }
    const answered = { kind: 'ANSWERED' as const, status: response.status, invoiceId: null, invoiceNumber: null };
    if (new TextEncoder().encode(response.text).length > ACCOUNTING_RESPONSE_MAX_BYTES) return { ...answered, body: 'TOO_LARGE' };
    const parsed = parseBody(response.text);
    if (parsed.kind === 'text' || typeof parsed.value === 'string') return { ...answered, body: 'TEXT' };
    if (response.status < 200 || response.status > 299) return { ...answered, body: 'JSON' };
    const created = readCreatedInvoice(parsed.value);
    return { ...answered, invoiceId: created?.invoiceId ?? null, invoiceNumber: created?.invoiceNumber ?? null, body: 'JSON' };
}

/** Send a request and turn the answer into a parsed body, or a failure. */
async function send(transport: AccountingTransport, request: AccountingRequest): Promise<AccountingResult<Parsed>> {
    let response;
    try {
        response = await transport(request);
    } catch (err) {
        return fail(err instanceof AccountingTransportError ? err.code : 'NOT_REACHABLE');
    }
    if (new TextEncoder().encode(response.text).length > ACCOUNTING_RESPONSE_MAX_BYTES) return fail('TOO_LARGE');
    const { status } = response;
    if (status === 401 || status === 403) return fail('REFUSED');
    if (status === 404) return fail('NOT_FOUND');
    if (status === 429) return fail('RATE_LIMITED', response.retryAfterSeconds ?? null);
    if (status >= 500 && status <= 599) return fail('UNAVAILABLE');
    if (status < 200 || status > 299) return fail('UNEXPECTED_SHAPE');
    return { ok: true, value: parseBody(response.text) };
}

function json(parsed: Parsed): unknown | undefined {
    return parsed.kind === 'json' ? parsed.value : undefined;
}

/** A Nula-shaped adapter over the given transport. */
export function nulaAdapter(transport: AccountingTransport): AccountingAdapter {
    return {
        async listCustomers(page) {
            const answer = await send(transport, { method: 'GET', path: NULA_PATHS.customers, query: { page: String(page) } });
            if (!answer.ok) return answer;
            return readPage(json(answer.value), readCustomer);
        },
        async getCustomer(externalId) {
            if (!numericKey(externalId)) return fail('NOT_FOUND');
            const answer = await send(transport, { method: 'GET', path: NULA_PATHS.customer(externalId) });
            if (!answer.ok) return answer;
            const customer = readCustomer(recordOf(json(answer.value)));
            if (!customer) return fail('UNEXPECTED_SHAPE');
            // The book answered about another customer than the one asked for.
            if (customer.externalId !== externalId) return fail('UNEXPECTED_SHAPE');
            return { ok: true, value: customer };
        },
        async listItems(page) {
            const answer = await send(transport, { method: 'GET', path: NULA_PATHS.items, query: { page: String(page) } });
            if (!answer.ok) return answer;
            return readPage(json(answer.value), readItem);
        },
        async listTemplates() {
            const answer = await send(transport, { method: 'GET', path: NULA_PATHS.templates });
            if (!answer.ok) return answer;
            const rows = listOf(json(answer.value));
            if (rows === null) return fail('UNEXPECTED_SHAPE');
            if (rows.length > PAGE_RECORDS_MAX) return fail('TOO_LARGE');
            const templates: AccountingTemplate[] = [];
            for (const row of rows) {
                const template = readTemplate(row);
                if (!template) return fail('UNEXPECTED_SHAPE');
                templates.push(template);
            }
            return { ok: true, value: templates };
        },
        async findInvoicesByNumber(invoiceNumber) {
            const answer = await send(transport, {
                method: 'GET',
                path: NULA_PATHS.invoicesByNumber,
                query: { number: invoiceNumber },
            });
            if (!answer.ok) return answer;
            return readInvoiceLookup(answer.value);
        },
        async createInvoice(draft) {
            return sendCreate(transport, { method: 'POST', path: NULA_PATHS.createInvoice, body: createInvoiceBody(draft) });
        },
        async getInvoiceClosing(externalId) {
            if (!numericKey(externalId)) return fail('NOT_FOUND');
            const answer = await send(transport, { method: 'GET', path: NULA_PATHS.closing(externalId) });
            if (!answer.ok) return answer;
            const closing = readInvoiceClosing(json(answer.value), externalId);
            return closing ? { ok: true, value: closing } : fail('UNEXPECTED_SHAPE');
        },
        async listInvoices(page, updatedFrom) {
            const answer = await send(transport, {
                method: 'GET',
                path: NULA_PATHS.invoices,
                query: { page: String(page), updated_from: updatedFrom },
            });
            if (!answer.ok) return answer;
            return readInvoiceListPage(answer.value);
        },
    };
}
