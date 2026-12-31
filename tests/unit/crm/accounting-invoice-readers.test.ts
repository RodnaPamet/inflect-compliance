/**
 * What CRM accepts from an accounting book's answers about invoices
 * (`src/lib/crm/accounting/nula.ts`): a value the book was not promised to
 * send refuses the whole answer, an answer in text says nothing about whether
 * an invoice exists, and a create request is reported as what happened to it.
 * Pure: every answer is a literal handed to an in-memory transport.
 */
import {
    ACCOUNTING_RESPONSE_MAX_BYTES,
    AccountingTransportError,
    type AccountingInvoiceDraft,
    type AccountingRequest,
    type AccountingTransport,
    type AccountingTransportFailure,
} from '@/lib/crm/accounting/contract';
import {
    NULA_PATHS,
    amountMinor,
    createInvoiceBody,
    nulaAdapter,
    readCreatedInvoice,
    readCustomer,
    readInvoiceClosing,
    readInvoiceListPage,
    readInvoiceLookup,
    readInvoiceMatch,
    readInvoiceRecord,
    readItem,
    readPage,
    readTemplate,
    unreachableTransport,
} from '@/lib/crm/accounting/nula';

const UNEXPECTED = { ok: false, code: 'UNEXPECTED_SHAPE' };
const TOO_LARGE = { ok: false, code: 'TOO_LARGE' };
const json = (value: unknown) => ({ kind: 'json' as const, value });

function answering(text: string, status = 200, retryAfterSeconds?: number) {
    const sent: AccountingRequest[] = [];
    const transport: AccountingTransport = async (request) => {
        sent.push(request);
        return { status, text, ...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds }) };
    };
    return { sent, book: nulaAdapter(transport) };
}

const answers = (value: unknown, status = 200) => answering(JSON.stringify(value), status).book;

function throwing(error: unknown) {
    return nulaAdapter(async () => {
        throw error;
    });
}

const DRAFT: AccountingInvoiceDraft = {
    customerExternalId: '55',
    paymentMethod: 'bank_transfer',
    invoicedOn: '2026-12-20',
    currency: 'EUR',
    vatAmount: '20.00',
    priceType: 'net',
    items: [{ quantity: '1', price: '100.00', description: 'Desk' }],
    tags: ['inflect:attempt-1'],
};

describe('records that are not what the book promised', () => {
    it('refuse anything that is not an object', () => {
        for (const value of [null, 'text', 4, [{ id: 1 }]]) {
            expect(readCustomer(value)).toBeNull();
            expect(readItem(value)).toBeNull();
            expect(readTemplate(value)).toBeNull();
            expect(readInvoiceMatch(value)).toBeNull();
            expect(readInvoiceRecord(value)).toBeNull();
            expect(readPage(value, readCustomer)).toEqual(UNEXPECTED);
        }
    });

    it('take an item key of letters and digits, and its description when it carries no name', () => {
        expect(readItem({ id: 'SKU-1.a', description: 'Desk', unit: ' pcs ' })).toEqual({ externalId: 'SKU-1.a', description: 'Desk', unitLabel: 'pcs' });
        expect(readItem({ id: '-1', name: 'Desk' })).toBeNull();
        expect(readItem({ id: 1, name: 9 })).toBeNull();
        expect(readItem({ id: 1, name: 'Desk', unit: 9 })).toBeNull();
    });

    it('refuse a template with no key or a name that is not text', () => {
        expect(readTemplate({ id: 'std', name: '' })).toEqual({ externalId: 'std', templateLabel: null });
        expect(readTemplate({ name: 'Standard' })).toBeNull();
        expect(readTemplate({ id: 'std', name: 7 })).toBeNull();
    });

    it('refuse a matched invoice whose number or currency is not text', () => {
        expect(readInvoiceMatch({ id: 9, invoice_number: ' 0000000012 ' })).toEqual({
            externalId: '9', invoiceNumber: '0000000012', customerExternalId: null, currency: null,
        });
        expect(readInvoiceMatch({ id: 9, number: 1.5 })).toBeNull();
        expect(readInvoiceMatch({ id: 9, number: '1', currency_code: 978 })).toBeNull();
    });
});

describe('an invoice lookup', () => {
    it('takes a list, a list under data, or one invoice', () => {
        const match = { externalId: '9', invoiceNumber: '1', customerExternalId: null, currency: null };
        const found = { ok: true, value: { matches: [match], answeredInText: false } };
        expect(readInvoiceLookup(json([{ id: 9, number: '1' }]))).toEqual(found);
        expect(readInvoiceLookup(json({ data: [{ id: 9, number: '1' }] }))).toEqual(found);
        expect(readInvoiceLookup(json({ id: 9, number: '1' }))).toEqual(found);
    });

    it('refuses what is neither a list nor an invoice, a list with one bad row, and a list too long', () => {
        expect(readInvoiceLookup(json({ message: 'nothing here' }))).toEqual(UNEXPECTED);
        expect(readInvoiceLookup(json(null))).toEqual(UNEXPECTED);
        expect(readInvoiceLookup(json([{ id: 9 }, { id: 'x' }]))).toEqual(UNEXPECTED);
        expect(readInvoiceLookup(json(Array.from({ length: 501 }, (_, i) => ({ id: i }))))).toEqual(TOO_LARGE);
    });
});

describe('an amount the book states', () => {
    it('is read exactly from decimal text or a plain number, and never rounded', () => {
        expect(amountMinor('120.5', 'EUR')).toBe(12050);
        expect(amountMinor(120.5, 'EUR')).toBe(12050);
        expect(amountMinor(120, 'JPY')).toBe(120);
        expect(amountMinor('120.505', 'EUR')).toBeNull();
        expect(amountMinor(-1, 'EUR')).toBeNull();
        expect(amountMinor(Number.NaN, 'EUR')).toBeNull();
        expect(amountMinor(null, 'EUR')).toBeNull();
    });
});

describe('the invoice a create answer names', () => {
    it('is read bare or under data, by either name of its members', () => {
        expect(readCreatedInvoice({ id: 31, number: 1001 })).toEqual({ invoiceId: '31', invoiceNumber: '1001' });
        expect(readCreatedInvoice({ data: { invoice_id: '31', invoice_number: '0001' } })).toEqual({ invoiceId: '31', invoiceNumber: '0001' });
        expect(readCreatedInvoice({ id: 31 })).toEqual({ invoiceId: '31', invoiceNumber: null });
    });

    it('is not read from a list, a record with no id, or a number that is not one', () => {
        expect(readCreatedInvoice([{ id: 31 }])).toBeNull();
        expect(readCreatedInvoice({ number: 1001 })).toBeNull();
        expect(readCreatedInvoice({ id: 31, number: { value: 1 } })).toBeNull();
    });
});

describe('an invoice’s closing operations', () => {
    const closing = { invoice_id: 31, currency_code: 'eur', amount: '120.00', unpaid_amount: 20, closing_operations: [{}, {}] };

    it('give the amount, what is unpaid and how many operations closed it', () => {
        expect(readInvoiceClosing(closing, '31')).toEqual({
            externalId: '31', currency: 'EUR', amountMinor: 12000, unpaidMinor: 2000, operationCount: 2,
        });
        const { closing_operations: _none, invoice_id: _id, ...bare } = closing;
        expect(readInvoiceClosing({ data: { ...bare, id: '31' } }, '31')).toMatchObject({ externalId: '31', operationCount: null });
    });

    it.each([
        ['not a record', null],
        ['another invoice', { ...closing, invoice_id: 32 }],
        ['no currency', { ...closing, currency_code: undefined }],
        ['a currency that is not a code', { ...closing, currency_code: 'euro' }],
        ['an amount that cannot be read exactly', { ...closing, amount: '120.001' }],
        ['no unpaid amount', { ...closing, unpaid_amount: undefined }],
        ['more unpaid than the invoice is for', { ...closing, unpaid_amount: '120.01' }],
        ['operations that are not a list', { ...closing, closing_operations: 'none' }],
    ])('are refused for %s', (_label, value) => {
        expect(readInvoiceClosing(value, '31')).toBeNull();
    });
});

describe('an invoice in the book’s list', () => {
    const record = { id: 31, number: 1001, customer_id: 55, currency_code: 'eur', total: '120.00', tags: ['inflect:attempt-1'] };

    it('is read with its gross in minor units and its tags', () => {
        expect(readInvoiceRecord(record)).toEqual({
            externalId: '31', invoiceNumber: '1001', customerExternalId: '55', currency: 'EUR', grossMinor: 12000, tags: ['inflect:attempt-1'],
        });
        expect(readInvoiceRecord({ id: 31, invoice_number: '7', amount: 5, currency_code: 'EUR', tags: null })).toEqual({
            externalId: '31', invoiceNumber: '7', customerExternalId: null, currency: 'EUR', grossMinor: 500, tags: [],
        });
        expect(readInvoiceRecord({ id: 31, customer_id: null, currency_code: null, total: null })).toEqual({
            externalId: '31', invoiceNumber: null, customerExternalId: null, currency: null, grossMinor: null, tags: [],
        });
    });

    it.each([
        ['no id', { ...record, id: undefined }],
        ['a number that is not text', { ...record, number: true }],
        ['a customer key that is not numeric', { ...record, customer_id: 'five' }],
        ['a currency that is not text', { ...record, currency_code: 978 }],
        ['a currency that is not a code', { ...record, currency_code: 'euro' }],
        ['a total in no currency', { ...record, currency_code: undefined }],
        ['a total that cannot be read exactly', { ...record, total: '1.005' }],
        ['tags that are not a list', { ...record, tags: 'inflect:attempt-1' }],
        ['too many tags', { ...record, tags: Array.from({ length: 21 }, (_, i) => `t${i}`) }],
        ['an empty tag', { ...record, tags: [''] }],
        ['a tag that is too long', { ...record, tags: ['x'.repeat(101)] }],
        ['a tag that is not text', { ...record, tags: [4] }],
    ])('is refused with %s', (_label, value) => {
        expect(readInvoiceRecord(value)).toBeNull();
    });

    it('is listed a page at a time, or as one bare list', () => {
        const paged = { current_page: 1, next_page: 2, last_page: 2, data: [record] };
        expect(readInvoiceListPage(json(paged))).toMatchObject({ ok: true, value: { records: [{ externalId: '31' }], nextPage: 2, answeredInText: false } });
        expect(readInvoiceListPage(json([record]))).toMatchObject({ ok: true, value: { records: [{ externalId: '31' }], nextPage: null, answeredInText: false } });
    });

    it('makes the page unreadable when one row is, and a list in text means nothing', () => {
        expect(readInvoiceListPage(json([record, { id: 'x' }]))).toEqual(UNEXPECTED);
        expect(readInvoiceListPage(json({ data: [record] }))).toEqual(UNEXPECTED);
        expect(readInvoiceListPage(json(Array.from({ length: 501 }, (_, i) => ({ id: i }))))).toEqual(TOO_LARGE);
        const inText = { ok: true, value: { records: [], nextPage: null, answeredInText: true } };
        expect(readInvoiceListPage({ kind: 'text' })).toEqual(inText);
        expect(readInvoiceListPage(json('no invoices'))).toEqual(inText);
    });
});

describe('creating an invoice', () => {
    it('posts the draft in the documented field names and passes on the invoice the book names', async () => {
        const { sent, book } = answering(JSON.stringify({ data: { id: 31, number: 1001 } }), 201);
        expect(await book.createInvoice(DRAFT)).toEqual({ kind: 'ANSWERED', status: 201, invoiceId: '31', invoiceNumber: '1001', body: 'JSON' });
        expect(sent).toEqual([{ method: 'POST', path: NULA_PATHS.createInvoice, body: createInvoiceBody(DRAFT) }]);
        expect(createInvoiceBody(DRAFT)).toMatchObject({ customerID: '55', invoiced_at: '2026-12-20', created_at: '2026-12-20', tags: ['inflect:attempt-1'] });
    });

    it('says NOT_SENT only when the book could not be reached, and NO_ANSWER for a deadline', async () => {
        expect(await nulaAdapter(unreachableTransport).createInvoice(DRAFT)).toEqual({ kind: 'NOT_SENT' });
        const deadline: AccountingTransportFailure = 'TIMEOUT';
        expect(await throwing(new AccountingTransportError(deadline)).createInvoice(DRAFT)).toEqual({ kind: 'NO_ANSWER' });
    });

    it('passes on any other failure, because how far the request got is not known', async () => {
        await expect(throwing(new Error('socket closed')).createInvoice(DRAFT)).rejects.toThrow('socket closed');
    });

    it('names no invoice for an answer in text, over the size bound, refused, or without an id', async () => {
        const nameless = { kind: 'ANSWERED', invoiceId: null, invoiceNumber: null };
        expect(await answering('created').book.createInvoice(DRAFT)).toEqual({ ...nameless, status: 200, body: 'TEXT' });
        expect(await answers('created').createInvoice(DRAFT)).toEqual({ ...nameless, status: 200, body: 'TEXT' });
        const huge = JSON.stringify({ id: 31, pad: 'x'.repeat(ACCOUNTING_RESPONSE_MAX_BYTES) });
        expect(await answering(huge).book.createInvoice(DRAFT)).toEqual({ ...nameless, status: 200, body: 'TOO_LARGE' });
        // A refusal that happens to carry an id is still a refusal.
        expect(await answers({ id: 31 }, 422).createInvoice(DRAFT)).toEqual({ ...nameless, status: 422, body: 'JSON' });
        expect(await answers({ accepted: true }).createInvoice(DRAFT)).toEqual({ ...nameless, status: 200, body: 'JSON' });
    });
});

describe('reading the book', () => {
    it('reports an unexplained failure as not reachable, and an unlisted status as an unexpected answer', async () => {
        expect(await throwing(new Error('socket closed')).listCustomers(1)).toEqual({ ok: false, code: 'NOT_REACHABLE' });
        expect(await answers({}, 302).listCustomers(1)).toEqual(UNEXPECTED);
        expect(await answering('', 429, 30).book.listItems(1)).toEqual({ ok: false, code: 'RATE_LIMITED', retryAfterSeconds: 30 });
        expect(await answering('', 429).book.listItems(1)).toEqual({ ok: false, code: 'RATE_LIMITED' });
    });

    it('refuses a customer page or a customer answered in text', async () => {
        expect(await answering('maintenance').book.listCustomers(1)).toEqual(UNEXPECTED);
        expect(await answering('maintenance').book.getCustomer('55')).toEqual(UNEXPECTED);
    });

    it('passes a failure on from every read', async () => {
        const down = answers({}, 503);
        const failed = { ok: false, code: 'UNAVAILABLE' };
        expect(await down.getCustomer('55')).toEqual(failed);
        expect(await down.listTemplates()).toEqual(failed);
        expect(await down.findInvoicesByNumber('1')).toEqual(failed);
        expect(await down.getInvoiceClosing('31')).toEqual(failed);
        expect(await down.listInvoices(1, '2026-12-01')).toEqual(failed);
    });

    it('reads the templates as a list, and refuses one that is not, is too long or holds a bad row', async () => {
        expect(await answers({ data: [{ id: 1, name: 'Standard' }] }).listTemplates()).toEqual({ ok: true, value: [{ externalId: '1', templateLabel: 'Standard' }] });
        expect(await answers({ templates: [] }).listTemplates()).toEqual(UNEXPECTED);
        expect(await answers([{ name: 'Standard' }]).listTemplates()).toEqual(UNEXPECTED);
        expect(await answers(Array.from({ length: 501 }, (_, i) => ({ id: i }))).listTemplates()).toEqual(TOO_LARGE);
    });

    it('asks for one invoice’s closing by its numeric id only, and never sends another id', async () => {
        const { sent, book } = answering(JSON.stringify({ invoice_id: 31, currency_code: 'EUR', amount: '5', unpaid_amount: '0' }));
        expect(await book.getInvoiceClosing('../31')).toEqual({ ok: false, code: 'NOT_FOUND' });
        expect(sent).toEqual([]);
        expect(await book.getInvoiceClosing('31')).toMatchObject({ ok: true, value: { amountMinor: 500, unpaidMinor: 0 } });
        expect(await book.getInvoiceClosing('32')).toEqual(UNEXPECTED);
        expect(sent.map((r) => r.path)).toEqual([NULA_PATHS.closing('31'), NULA_PATHS.closing('32')]);
    });

    it('lists invoices updated since a day', async () => {
        const { sent, book } = answering('[]');
        expect(await book.listInvoices(3, '2026-12-01')).toEqual({ ok: true, value: { records: [], nextPage: null, answeredInText: false } });
        expect(sent).toEqual([{ method: 'GET', path: NULA_PATHS.invoices, query: { page: '3', updated_from: '2026-12-01' } }]);
    });
});
