/**
 * The synthetic test company (Inflect Business P07.2): a book that answers the
 * Nula adapter's requests in-process, in the documented shapes, over
 * deterministic made-up records. Every name is invented, every company number
 * is a synthetic `999…` value, and every id is derived from the connection's
 * own id, so two connections (in one workspace or two) never share a customer
 * id. Nothing here touches a network or a real company.
 *
 * Its customers include two with the same name and different ids, because a
 * book's names are not identities and the mapping screen must make a person
 * choose.
 *
 * Its INVOICES (P07.3) live in a book the caller passes (`FixtureBook`, kept
 * by CRM in its own table, written once per invoice): creating one validates
 * the request as strictly as a book would, stores it, and answers with its id
 * and number; the invoice list, the number lookup and the closing operations
 * read it back. Without a book, creating answers 404 and the book reads as
 * empty, as P07.2 did.
 *
 * `faults` is a test seam: it makes an operation answer with a status, with
 * text, with another body, or not at all, and `afterIssue` makes a create
 * STORE the invoice and then lose or garble its answer, so the readers, the
 * capability check and issuing can be shown to fail closed. Production code
 * never passes it.
 */
import {
    AccountingTransportError,
    type AccountingRequest,
    type AccountingResponse,
    type AccountingTransport,
    type AccountingTransportFailure,
} from './contract';
import { formatMinorAsDecimal, parseAmountToMinor } from '../money';
import { numericKey, NULA_PATHS } from './nula';

export type FixtureOperation =
    | 'customers'
    | 'customer'
    | 'items'
    | 'templates'
    | 'invoicesByNumber'
    | 'createInvoice'
    | 'invoices'
    | 'closing';

/**
 * What a create does after the book stored the invoice: give no answer (a
 * deadline passed), fail the way a crashed caller would (a plain error), answer
 * in text, answer 502, or answer with no invoice id.
 */
export type FixtureAfterIssue = 'DROP_REPLY' | 'CRASH' | 'TEXT' | 'SERVER_ERROR' | 'NO_ID';

/** The error a create throws for `afterIssue: 'CRASH'`: not a transport error, so how far it got is unknown. */
export class FixtureCrash extends Error {
    constructor() {
        super('The synthetic test company stored the invoice, then the caller failed.');
        this.name = 'FixtureCrash';
    }
}

export interface FixtureFaults {
    /** Answer the operation with this status and an empty JSON object. */
    status?: Partial<Record<FixtureOperation, number>>;
    /** Answer the operation with plain text. */
    text?: readonly FixtureOperation[];
    /** Answer the operation with this JSON body instead. */
    body?: Partial<Record<FixtureOperation, unknown>>;
    /** Give no answer: the transport fails with this code. */
    transport?: Partial<Record<FixtureOperation, AccountingTransportFailure>>;
    /** What a create does once the invoice is stored. */
    afterIssue?: FixtureAfterIssue;
}

/** An invoice in the synthetic book. Amounts in minor units. */
export interface FixtureBookInvoice {
    bookInvoiceId: string;
    bookNumber: number;
    bookCustomerId: string;
    currencyCode: string;
    netMinor: number;
    vatMinor: number;
    grossMinor: number;
    itemCount: number;
    tags: string[];
    invoicedOn: string;
    createdAt: Date;
}

export type FixtureBookEntry = Omit<FixtureBookInvoice, 'bookInvoiceId' | 'bookNumber' | 'createdAt'>;

/** Where the synthetic company keeps its invoices. */
export interface FixtureBook {
    /** Store a new invoice, numbered after the last, and return it. */
    issue(entry: FixtureBookEntry): Promise<FixtureBookInvoice>;
    find(bookInvoiceId: string): Promise<FixtureBookInvoice | null>;
    /** Invoices created at or after `from` (all when null), oldest first, at most `FIXTURE_BOOK_READ_MAX`. */
    list(from: Date | null): Promise<FixtureBookInvoice[]>;
}

/** The most invoices one read of the synthetic book returns. */
export const FIXTURE_BOOK_READ_MAX = 1_000;
/** Invoices per page of the invoice list. */
export const FIXTURE_INVOICE_PAGE_SIZE = 50;

export interface FixtureCustomer {
    id: number;
    name: string;
    eik: string;
}

export interface FixtureItem {
    id: number;
    name: string;
    unit: string;
}

export interface FixtureTemplate {
    id: number;
    name: string;
}

export interface FixtureCompany {
    customers: FixtureCustomer[];
    items: FixtureItem[];
    templates: FixtureTemplate[];
}

/** Customers per page, so that the list spans several pages. */
export const FIXTURE_CUSTOMER_PAGE_SIZE = 10;

const CUSTOMER_NAMES = [
    'Синтетика ЕООД',
    'Тестова Търговия ООД',
    'Example Trading Ltd',
    'Пробна Логистика АД',
    'Demo Consulting Ltd',
    'Образец Строй ЕООД',
    'Fixture Foods Ltd',
    'Макет Софтуер ООД',
    'Sample Retail Ltd',
    'Учебна Енергия ЕАД',
    'Placeholder Media Ltd',
    'Тест Агро ЕООД',
    'Mock Manufacturing Ltd',
    'Пример Транс ООД',
    'Dummy Health Ltd',
    // The same name as the first, on purpose: a name is not an identity.
    'Синтетика ЕООД',
    'Trial Hospitality Ltd',
    'Модел Медия ООД',
    'Specimen Labs Ltd',
    'Тестови Услуги ЕООД',
    'Prototype Motors Ltd',
    'Чернова Дизайн ООД',
    'Exemplar Finance Ltd',
] as const;

const ITEMS = [
    { name: 'Консултация (час)', unit: 'ч.' },
    { name: 'Годишен лиценз', unit: 'бр.' },
    { name: 'Support plan, monthly', unit: 'month' },
    { name: 'Обучение (ден)', unit: 'ден' },
    { name: 'Implementation package', unit: 'pc' },
    { name: 'Хардуерен модул', unit: 'бр.' },
    { name: 'Travel expenses', unit: 'pc' },
    { name: 'Audit hour', unit: 'h' },
] as const;

/** FNV-1a over the id's UTF-16 units: deterministic, no crypto, the same everywhere. */
function seedOf(connectionId: string): number {
    let hash = 0x811c9dc5;
    for (let i = 0; i < connectionId.length; i++) {
        hash ^= connectionId.charCodeAt(i);
        hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    return hash;
}

/** The synthetic book's id for its `bookNumber`-th invoice on a connection. */
export function fixtureInvoiceId(connectionId: string, bookNumber: number): string {
    return String(500_000_000 + (seedOf(connectionId) % 400_000) * 1_000 + bookNumber);
}

/** How the synthetic book prints an invoice number. */
export function fixtureInvoiceNumber(bookNumber: number): string {
    return String(bookNumber).padStart(10, '0');
}

/** The made-up company behind one connection. */
export function fixtureCompany(connectionId: string): FixtureCompany {
    const seed = seedOf(connectionId);
    const customerBase = 100_000 + (seed % 800_000) * 10;
    const itemBase = 5_000 + (seed % 4_000) * 10;
    return {
        customers: CUSTOMER_NAMES.map((name, i) => ({
            id: customerBase + i * 7,
            name,
            eik: `999${String((seed + i * 1237) % 1_000_000).padStart(6, '0')}`,
        })),
        items: ITEMS.map((item, i) => ({ id: itemBase + i, name: item.name, unit: item.unit })),
        templates: [
            { id: 1, name: 'Фактура' },
            { id: 2, name: 'Invoice (EN)' },
        ],
    };
}

function answer(status: number, body: unknown): AccountingResponse {
    return { status, text: JSON.stringify(body) };
}

function pageNumber(request: AccountingRequest): number | null {
    const raw = request.query?.page ?? '1';
    return /^[1-9][0-9]{0,5}$/.test(raw) ? Number(raw) : null;
}

function paged<T>(rows: readonly T[], page: number, size: number): AccountingResponse {
    const lastPage = Math.max(1, Math.ceil(rows.length / size));
    if (page > lastPage) return answer(404, { message: 'Not found' });
    return answer(200, {
        current_page: page,
        data: rows.slice((page - 1) * size, page * size),
        next_page: page < lastPage ? page + 1 : null,
        last_page: lastPage,
    });
}

function operationOf(request: AccountingRequest): FixtureOperation | null {
    if (request.method === 'POST') return request.path === NULA_PATHS.createInvoice ? 'createInvoice' : null;
    if (request.path === NULA_PATHS.customers) return 'customers';
    if (/^\/api\/v1\/customers\/[0-9]{1,18}$/.test(request.path)) return 'customer';
    if (request.path === NULA_PATHS.items) return 'items';
    if (request.path === NULA_PATHS.templates) return 'templates';
    if (request.path === NULA_PATHS.invoicesByNumber) return 'invoicesByNumber';
    if (request.path === NULA_PATHS.invoices) return 'invoices';
    if (/^\/api\/v1\/invoice\/[0-9]{1,18}\/closingOperations$/.test(request.path)) return 'closing';
    return null;
}

const DATE = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Read a create request as a book would: a known customer, a currency, a net
 * price type, a date, VAT and 1 to 500 items (a whole positive quantity, a
 * price, a description), and string tags. Null when the book would refuse it.
 */
function readDraft(body: unknown, company: FixtureCompany): FixtureBookEntry | null {
    if (!isRecord(body)) return null;
    const customerId = numericKey(body.customerID);
    if (!customerId || !company.customers.some((c) => String(c.id) === customerId)) return null;
    const currency = typeof body.currency_code === 'string' && /^[A-Z]{3}$/.test(body.currency_code) ? body.currency_code : null;
    if (!currency || body.price_type !== 'net' || typeof body.payment_method !== 'string') return null;
    if (typeof body.invoiced_at !== 'string' || !DATE.test(body.invoiced_at)) return null;
    const vat = typeof body.vat_amount === 'string' ? parseAmountToMinor(body.vat_amount, currency) : null;
    if (!vat?.ok) return null;
    if (!Array.isArray(body.items) || body.items.length < 1 || body.items.length > 500) return null;
    let net = 0;
    for (const item of body.items) {
        if (!isRecord(item) || typeof item.quantity !== 'string' || !/^[1-9][0-9]{0,5}$/.test(item.quantity)) return null;
        if (typeof item.description !== 'string' || !item.description.trim() || item.description.length > 500) return null;
        const price = typeof item.price === 'string' ? parseAmountToMinor(item.price, currency) : null;
        if (!price?.ok) return null;
        net += Number(item.quantity) * price.minor;
    }
    if (!Array.isArray(body.tags) || !body.tags.every((tag) => typeof tag === 'string')) return null;
    const gross = net + vat.minor;
    if (gross > 2_000_000_000) return null;
    return {
        bookCustomerId: customerId,
        currencyCode: currency,
        netMinor: net,
        vatMinor: vat.minor,
        grossMinor: gross,
        itemCount: body.items.length,
        tags: body.tags as string[],
        invoicedOn: body.invoiced_at,
    };
}

function listed(invoice: FixtureBookInvoice) {
    return {
        id: Number(invoice.bookInvoiceId),
        number: fixtureInvoiceNumber(invoice.bookNumber),
        customer_id: Number(invoice.bookCustomerId),
        currency_code: invoice.currencyCode,
        total: formatMinorAsDecimal(invoice.grossMinor, invoice.currencyCode),
        tags: invoice.tags,
        updated_at: invoice.createdAt.toISOString(),
    };
}

async function issue(book: FixtureBook, request: AccountingRequest, company: FixtureCompany, after: FixtureAfterIssue | undefined) {
    const entry = readDraft(request.body, company);
    if (!entry) return answer(422, { message: 'The given data was invalid.' });
    const stored = await book.issue(entry);
    switch (after) {
        case 'DROP_REPLY':
            throw new AccountingTransportError('TIMEOUT');
        case 'CRASH':
            throw new FixtureCrash();
        case 'TEXT':
            return { status: 200, text: 'Invoice created' };
        case 'SERVER_ERROR':
            return answer(502, { message: 'Bad gateway' });
        case 'NO_ID':
            return answer(200, { message: 'Created' });
        default:
            return answer(200, { data: { id: Number(stored.bookInvoiceId), number: fixtureInvoiceNumber(stored.bookNumber) } });
    }
}

/**
 * A transport answered by the synthetic test company behind `connectionId`,
 * keeping its invoices in `book` when one is given.
 */
export function fixtureTransport(
    connectionId: string,
    options: { book?: FixtureBook; faults?: FixtureFaults } = {},
): AccountingTransport {
    const company = fixtureCompany(connectionId);
    const faults = options.faults ?? {};
    const book = options.book;
    return async (request) => {
        const op = operationOf(request);
        if (!op) return answer(404, { message: 'Not found' });
        const transportFault = faults.transport?.[op];
        if (transportFault) throw new AccountingTransportError(transportFault);
        const statusFault = faults.status?.[op];
        if (statusFault !== undefined) return { ...answer(statusFault, {}), retryAfterSeconds: statusFault === 429 ? 30 : null };
        if (faults.text?.includes(op)) return { status: 200, text: 'No records' };
        if (faults.body && op in faults.body) return answer(200, faults.body[op]);
        switch (op) {
            case 'customers': {
                const page = pageNumber(request);
                return page === null ? answer(404, { message: 'Not found' }) : paged(company.customers, page, FIXTURE_CUSTOMER_PAGE_SIZE);
            }
            case 'customer': {
                const id = Number(request.path.slice(NULA_PATHS.customers.length + 1));
                const customer = company.customers.find((c) => c.id === id);
                return customer ? answer(200, { data: customer }) : answer(404, { message: 'Not found' });
            }
            case 'items': {
                const page = pageNumber(request);
                return page === null ? answer(404, { message: 'Not found' }) : paged(company.items, page, 50);
            }
            case 'templates':
                return answer(200, company.templates);
            case 'invoicesByNumber': {
                if (!book) return answer(200, []);
                const number = request.query?.number ?? '';
                const all = await book.list(null);
                return answer(200, all.filter((invoice) => fixtureInvoiceNumber(invoice.bookNumber) === number).map(listed));
            }
            case 'createInvoice':
                return book ? issue(book, request, company, faults.afterIssue) : answer(404, { message: 'Not found' });
            case 'invoices': {
                const page = pageNumber(request);
                if (page === null) return answer(404, { message: 'Not found' });
                const fromText = request.query?.updated_from;
                const from = fromText ? new Date(fromText) : null;
                if (from && Number.isNaN(from.getTime())) return answer(422, { message: 'The given data was invalid.' });
                const rows = book ? (await book.list(from)).map(listed) : [];
                return paged(rows, page, FIXTURE_INVOICE_PAGE_SIZE);
            }
            case 'closing': {
                const id = /^\/api\/v1\/invoice\/([0-9]{1,18})\//.exec(request.path)?.[1] ?? '';
                const invoice = book ? await book.find(id) : null;
                if (!invoice) return answer(404, { message: 'Not found' });
                const amount = formatMinorAsDecimal(invoice.grossMinor, invoice.currencyCode);
                return answer(200, {
                    data: {
                        invoice_id: Number(invoice.bookInvoiceId),
                        currency_code: invoice.currencyCode,
                        amount,
                        unpaid_amount: amount,
                        closing_operations: [],
                    },
                });
            }
        }
    };
}
