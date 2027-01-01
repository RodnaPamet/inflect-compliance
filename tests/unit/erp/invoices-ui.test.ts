/**
 * The invoice screens, their pure half (Inflect Business).
 *
 * The screens' own copies of the server's rules must equal them, every body
 * they build must pass the route's own schema, the figures on screen must be
 * the ones the server stores, and every refusal must have a sentence in both
 * languages.
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import { ErpSalesNoteBody, ErpWrittenInvoiceBody } from '@/app-layer/schemas/erp/sales.schemas';
import { periodBounds } from '@/lib/erp/books';
import { ERP_GROUND_TEXT } from '@/lib/erp/ground-text';
import {
    accountChoice, addDays, businessProofKeptApart, currencyOn, customerOfRow, customerSearchPath, dayIsOpen, draftProblem, draftTotals, dueDayOf, emptyLine, euroTotals, groundChoices,
    HOLD_CODES, INVOICE_CHANNELS, INVOICE_CURRENCIES, INVOICE_KINDS, INVOICE_STATUSES, invoiceBody, invoiceListPath, invoiceRefusalKey, issueDayOf, lineAmount, linesOfDocument,
    NO_RATE, NOTE_REASONS, noteBody, placeToFix, postBody, rateOf, saleLineOf, vatOf, vatRegisteredOn, VOID_CODES,
    type InvoiceCustomer, type InvoiceDocument, type InvoiceDraft, type InvoiceLineDraft,
} from '@/lib/erp/invoices-ui';
import { ERP_VAT_GROUNDS, groundBuyerProblem, lineDetailProblem, priceSale, saleInEuro } from '@/lib/erp/pricing';
import { ERP_NOTE_REASONS, ERP_PAYMENT_CHANNELS, ERP_VOID_CODES } from '@/lib/erp/sales';

const HOME: InvoiceCustomer = { id: 'c1', legalName: 'Клиент ООД', countryCode: 'BG', isBusiness: true, vatNumber: null, hasAddress: true };
const GERMAN: InvoiceCustomer = { ...HOME, id: 'c2', legalName: 'Kunde GmbH', countryCode: 'DE', vatNumber: 'DE129273398' };
const SWISS: InvoiceCustomer = { ...HOME, id: 'c3', legalName: 'Kunde AG', countryCode: 'CH' };
const line = (over: Partial<InvoiceLineDraft> = {}): InvoiceLineDraft => ({ ...emptyLine('a'), label: 'Консултация', unitPrice: '100', ...over });
const draft = (over: Partial<InvoiceDraft> = {}): InvoiceDraft => ({
    customer: HOME, taxPointDay: '2027-01-12', issueDay: null, dueDay: null, paymentChannel: 'BANK_TRANSFER', advance: false, lines: [line()], ...over,
});
const OPTS = { bookId: 'b1', today: '2027-01-13', registered: true, payToIban: 'BG80BNBG96611020345678' };

describe('the copies of the server’s lists', () => {
    it('equal them', () => {
        expect(NOTE_REASONS).toEqual(ERP_NOTE_REASONS);
        expect(VOID_CODES).toEqual(ERP_VOID_CODES);
        expect(ERP_PAYMENT_CHANNELS).toEqual(expect.arrayContaining([...INVOICE_CHANNELS]));
        for (const day of ['2025-12-31', '2026-01-01', '2027-01-15']) expect(currencyOn(day)).toBe(periodBounds(day.slice(0, 7)).currency);
    });
});

describe('a line', () => {
    it('is priced as the server prices it, comma decimals and discount included, and passes the server’s own check', () => {
        const typed = line({ quantity: '1,5', unitPrice: '33,335', discount: '12,5' });
        const read = saleLineOf(typed, { customer: HOME, registered: true });
        if (!('line' in read)) throw new Error(read.missing);
        expect(read.line).toEqual({ label: 'Консултация', netMinor: lineAmount(typed), vatRateBp: 2000, quantity: '1.5', unit: 'бр.', unitPrice: '33.335', discountBp: 1250 });
        expect(lineDetailProblem(read.line)).toBeNull();
        expect(draftTotals([typed], { customer: HOME, registered: true })).toEqual(priceSale([read.line]));
    });

    it('names the first part it still needs', () => {
        const missing = (over: Partial<InvoiceLineDraft>) => saleLineOf(line(over), { customer: HOME, registered: true });
        expect(missing({ label: ' ' })).toEqual({ missing: 'label' });
        expect(missing({ quantity: '0' })).toEqual({ missing: 'quantity' });
        expect(missing({ unit: '' })).toEqual({ missing: 'unit' });
        expect(missing({ unitPrice: 'ten' })).toEqual({ missing: 'unitPrice' });
        expect(missing({ discount: '101' })).toEqual({ missing: 'discount' });
        expect(missing({ vatRate: '0' })).toEqual({ missing: 'ground' });
    });

    it('takes the VAT that fits the customer until a person chooses', () => {
        const auto = { vatRate: null, ground: null };
        expect(vatOf(auto, { customer: HOME, registered: true })).toEqual({ rate: '2000', ground: null });
        expect(vatOf(auto, { customer: GERMAN, registered: true })).toEqual({ rate: '0', ground: 'SERVICE_TO_EU' });
        expect(vatOf(auto, { customer: SWISS, registered: true })).toEqual({ rate: '0', ground: 'SERVICE_OUTSIDE_EU' });
        expect(vatOf({ vatRate: '900', ground: null }, { customer: GERMAN, registered: true })).toEqual({ rate: '900', ground: null });
        expect(vatOf(auto, { customer: GERMAN, registered: false })).toEqual({ rate: '0', ground: 'NOT_REGISTERED' });
    });

    it('offers every ground a registered company has, the fitting one first', () => {
        const all = ERP_VAT_GROUNDS.filter((g) => g !== 'NOT_REGISTERED');
        for (const [customer, first] of [[GERMAN, 'SERVICE_TO_EU'], [SWISS, 'SERVICE_OUTSIDE_EU']] as const) {
            expect(groundChoices(customer)[0]).toBe(first);
            expect([...groundChoices(customer)].sort()).toEqual([...all].sort());
        }
        expect(groundChoices(HOME)[0]).toMatch(/^EXEMPT_/);
        for (const g of all) expect(ERP_GROUND_TEXT[g].bg).toMatch(/чл\./);
    });
});

describe('what does not fit the customer', () => {
    it('is said as the server would judge it, before anything is sent', () => {
        const vat = (customer: InvoiceCustomer) => ({ customer, registered: true });
        expect(draftProblem([line()], vat(HOME))).toBeNull();
        expect(draftProblem([line()], vat(GERMAN))).toBeNull();
        expect(draftProblem([line()], vat({ ...GERMAN, vatNumber: null }))).toBe('EU_VAT_NUMBER_MISSING');
        expect(draftProblem([line({ vatRate: '2000' })], vat(GERMAN))).toBe(
            groundBuyerProblem([{ label: '', netMinor: 0, vatRateBp: 2000 }], { countryCode: 'DE', isBusiness: true, euVatNumber: true }),
        );
    });

    it('reads a customer row, and nothing about its address while nobody asked', () => {
        const row = { id: 'c1', legalName: 'Клиент ООД', partyKind: 'COMPANY', countryCode: 'BG' };
        expect(customerOfRow(row).hasAddress).toBeNull();
        expect(customerOfRow({ ...row, partyKind: 'PERSON', facts: { vatNumber: null, hasAddress: false } })).toMatchObject({ isBusiness: false, hasAddress: false });
    });
});

describe('the days', () => {
    it('follow the tax point within the five days, and the due day the issue day', () => {
        const days = (taxPointDay: string) => ({ taxPointDay, issueDay: null, dueDay: null });
        expect(issueDayOf(days('2027-01-12'), '2027-01-13')).toBe('2027-01-13');
        expect(issueDayOf(days('2027-01-12'), '2027-02-20')).toBe('2027-01-17');
        expect(issueDayOf(days('2027-01-12'), '2027-01-02')).toBe('2027-01-12');
        expect(dueDayOf(days('2027-01-12'), '2027-01-13')).toBe('2027-01-27');
        expect(addDays('2027-02-28', 1)).toBe('2027-03-01');
    });

    it('know the open month and the registration in force', () => {
        const periods = [{ startsOn: '2027-01-01', endsOn: '2027-01-31', status: 'OPEN' }, { startsOn: '2026-12-01', endsOn: '2026-12-31', status: 'CLOSED' }];
        expect([dayIsOpen(periods, '2027-01-31'), dayIsOpen(periods, '2026-12-31'), dayIsOpen(periods, '2027-02-01'), dayIsOpen(undefined, '2027-01-31')]).toEqual([true, false, false, null]);
        const policies = [{ effectiveFrom: '2027-01-01', vatStatus: 'REGISTERED', status: 'APPROVED' }, { effectiveFrom: '2027-02-01', vatStatus: 'NOT_REGISTERED', status: 'DRAFT' }];
        expect([vatRegisteredOn(policies, '2027-02-05'), vatRegisteredOn(policies, '2026-12-31')]).toEqual([true, null]);
    });
});

describe('the invoice sent', () => {
    it('is what the route takes', () => {
        expect(invoiceBody(draft(), OPTS)).toEqual({
            ok: true,
            body: {
                bookId: 'b1', customerId: 'c1', taxPointDay: '2027-01-12', issueDay: '2027-01-13', dueDay: '2027-01-27', paymentChannel: 'BANK_TRANSFER', advance: false,
                payToIban: OPTS.payToIban, lines: [{ label: 'Консултация', netMinor: 10000, vatRateBp: 2000, quantity: '1', unit: 'бр.', unitPrice: '100' }],
            },
        });
        const postal = invoiceBody(draft({ paymentChannel: 'LICENSED_POSTAL_TRANSFER' }), OPTS);
        expect(postal.ok && 'payToIban' in postal.body).toBe(false);
    });

    it('passes the route’s own schema', () => {
        const built = invoiceBody(draft({ customer: GERMAN }), OPTS);
        const commandId = '7b1f3e0e-8d6b-4a40-9b43-0a4f3f0d1a11';
        expect(ErpWrittenInvoiceBody.safeParse({ commandId, ...(built.ok ? built.body : {}) }).success).toBe(true);
    });

    it('is not built while something is missing or cannot be', () => {
        const missing = (over: Partial<InvoiceDraft>) => {
            const built = invoiceBody(draft(over), OPTS);
            return built.ok ? null : [built.missing, built.line];
        };
        expect(missing({ customer: null })).toEqual(['customer', undefined]);
        expect(missing({ taxPointDay: '' })).toEqual(['taxPointDay', undefined]);
        expect(missing({ issueDay: '2027-01-18' })).toEqual(['issueDayRange', undefined]);
        expect(missing({ issueDay: '2027-01-11' })).toEqual(['issueDayRange', undefined]);
        expect(missing({ dueDay: '2027-01-01' })).toEqual(['dueDayEarly', undefined]);
        expect(missing({ lines: [line(), line({ unitPrice: '' })] })).toEqual(['unitPrice', 2]);
        expect(missing({ lines: [line({ unitPrice: '0' })] })).toEqual(['total', undefined]);
    });
});

describe('an invoice in another currency', () => {
    const RATE = { eurRate: '1,0389', eurRateDay: '2027-01-12', eurRateSource: 'ECB' as const };

    it('offers the euro and the others, never the lev', () => {
        expect(INVOICE_CURRENCIES).toContain('EUR');
        expect(INVOICE_CURRENCIES).toContain('USD');
        expect(INVOICE_CURRENCIES).not.toContain('BGN');
    });

    it('takes a rate of the tax point or of up to 31 days before it', () => {
        expect(rateOf(RATE, '2027-01-12')).toEqual({ rate: { eurRate: '1.0389', eurRateDay: '2027-01-12', eurRateSource: 'ECB' } });
        expect(rateOf({ ...RATE, eurRateDay: '2026-12-12' }, '2027-01-12')).toHaveProperty('rate');
        expect(rateOf({ ...RATE, eurRateDay: '2026-12-11' }, '2027-01-12')).toEqual({ missing: 'eurRateDay' });
        expect(rateOf({ ...RATE, eurRateDay: '2027-01-13' }, '2027-01-12')).toEqual({ missing: 'eurRateDay' });
        expect(rateOf({ ...RATE, eurRateDay: '' }, '2027-01-12')).toEqual({ missing: 'eurRateDay' });
        for (const eurRate of ['', '0', 'ten', '1,1234567']) expect(rateOf({ ...RATE, eurRate }, '2027-01-12')).toEqual({ missing: 'eurRate' });
    });

    it('is sent with its rate, as the route takes it, and not without one', () => {
        const built = invoiceBody(draft({ customer: SWISS, currency: 'USD', rate: RATE }), OPTS);
        if (!built.ok) throw new Error(built.missing);
        expect(built.body).toMatchObject({ currency: 'USD', eurRate: '1.0389', eurRateDay: '2027-01-12', eurRateSource: 'ECB' });
        expect(ErpWrittenInvoiceBody.safeParse({ ...built.body, commandId: '6b5cf4ba-1c8c-4cb5-9d2c-0f6a86b6f9aa' }).success).toBe(true);
        expect(invoiceBody(draft({ currency: 'USD', rate: NO_RATE }), OPTS)).toEqual({ ok: false, missing: 'eurRate' });
        expect(invoiceBody(draft({ currency: 'USD' }), OPTS)).toEqual({ ok: false, missing: 'eurRate' });
        const euro = invoiceBody(draft({ currency: 'EUR', rate: RATE }), OPTS);
        if (!euro.ok) throw new Error(euro.missing);
        for (const key of ['currency', 'eurRate', 'eurRateDay', 'eurRateSource']) expect(euro.body).not.toHaveProperty(key);
    });

    it('comes to the euro the server declares, and to nothing until the rate reads', () => {
        const lines = [{ netMinor: 40_000, vatRateBp: 2000 }, { netMinor: 333, vatRateBp: 900 }];
        expect(euroTotals(lines, 'USD', '1,0389')).toEqual(saleInEuro(lines, '1.0389'));
        for (const [currency, rate] of [['EUR', '1.0389'], ['BGN', '1.95583'], ['USD', null], ['USD', ''], ['USD', 'x']] as const) expect(euroTotals(lines, currency, rate)).toBeNull();
        expect(euroTotals([], 'USD', '1.0389')).toBeNull();
    });
});

describe('the proof that a customer abroad is a business', () => {
    it('is asked of a business outside the EU whose record holds no tax number, and of nobody else', () => {
        expect(businessProofKeptApart(SWISS)).toBe(true);
        for (const c of [null, HOME, GERMAN, { ...GERMAN, vatNumber: null }, { ...SWISS, vatNumber: 'CHE123' }, { ...SWISS, isBusiness: false }, { ...SWISS, hasAddress: null }]) {
            expect(businessProofKeptApart(c)).toBe(false);
        }
    });
});

describe('a note', () => {
    const INVOICE = {
        customerId: 'c1', taxPointDay: '2027-01-12', currency: 'EUR',
        buyer: { customerNumber: 'C-1', legalName: 'Клиент ООД', partyKind: 'COMPANY', countryCode: 'BG', vatNumber: null, companyNumber: null },
        lines: [{ label: 'Консултация', netMinor: 9000, vatRateBp: 2000, quantity: '1.5', unit: 'час', unitPrice: '66.67', discountBp: 1000 }],
    } as unknown as InvoiceDocument;
    const note = {
        kind: 'CREDIT_NOTE' as const, noteReason: 'DISCOUNT' as string | null, taxPointDay: '2027-01-20', issueDay: null, dueDay: null, paymentChannel: 'BANK_TRANSFER' as const,
        lines: linesOfDocument(INVOICE.lines, 'bg'),
    };
    const opts = { invoice: INVOICE, today: '2027-01-21', registered: true };

    it('starts from the invoice’s lines and sends them as the route takes them; only a debit note is due', () => {
        expect(note.lines[0]).toMatchObject({ quantity: '1,5', unit: 'час', unitPrice: '66,67', discount: '10', vatRate: '2000' });
        const credit = noteBody(note, opts);
        expect(credit).toEqual({
            ok: true, body: { kind: 'CREDIT_NOTE', noteReason: 'DISCOUNT', lines: INVOICE.lines, taxPointDay: '2027-01-20', issueDay: '2027-01-21', paymentChannel: 'BANK_TRANSFER' },
        });
        expect(ErpSalesNoteBody.safeParse({ commandId: '7b1f3e0e-8d6b-4a40-9b43-0a4f3f0d1a11', ...(credit.ok ? credit.body : {}) }).success).toBe(true);
        expect(noteBody({ ...note, kind: 'DEBIT_NOTE' }, opts)).toMatchObject({ ok: true, body: { dueDay: '2027-02-04' } });
    });

    it('needs a reason, a day not before the invoice and an amount', () => {
        expect(noteBody({ ...note, noteReason: null }, opts)).toEqual({ ok: false, missing: 'noteReason' });
        expect(noteBody({ ...note, taxPointDay: '2027-01-11', issueDay: '2027-01-11' }, opts)).toEqual({ ok: false, missing: 'noteBefore' });
        expect(noteBody({ ...note, lines: [note.lines[0], { ...note.lines[0], discount: '100' }] }, opts)).toEqual({ ok: false, missing: 'noteLine', line: 2 });
    });
});

describe('entering it in the ledger', () => {
    const accounts = [
        { code: '411', label: 'Клиенти', controlKind: 'RECEIVABLE' }, { code: '412', label: 'Аванси', controlKind: 'NONE' }, { code: '703', label: 'Услуги', controlKind: 'NONE' },
        { code: '4532', label: 'ДДС', controlKind: 'VAT' },
    ];
    const doc = { version: 1, vatMinor: 2000, advance: false, taxPointDay: '2027-01-12' };
    const usual = { receivableAccount: '411', revenueAccount: '703', vatAccount: '4532', accrualAccount: '412', recognitionDay: null as string | null };

    it('starts from the usual accounts, and guesses none it cannot tell', () => {
        expect([accountChoice(accounts, 'RECEIVABLE', ['411']), accountChoice(accounts, 'NONE', ['703']), accountChoice(accounts, 'VAT', ['9'])]).toEqual(['411', '703', '4532']);
        expect(accountChoice(accounts, 'NONE', ['701'])).toBeNull();
    });

    it('names an accrual account only for an advance or another income day', () => {
        const body = { expectedVersion: 1, receivableAccount: '411', revenueAccount: '703', vatAccount: '4532' };
        expect(postBody(usual, doc)).toEqual({ ok: true, body });
        expect(postBody(usual, { ...doc, advance: true })).toEqual({ ok: true, body: { ...body, accrualAccount: '412' } });
        expect(postBody({ ...usual, recognitionDay: '2027-02-01' }, doc)).toEqual({ ok: true, body: { ...body, accrualAccount: '412', recognitionDay: '2027-02-01' } });
        expect(postBody({ ...usual, recognitionDay: '' }, doc)).toEqual({ ok: false, missing: 'recognitionDay' });
        expect(postBody({ ...usual, vatAccount: null }, doc)).toEqual({ ok: false, missing: 'vatAccount' });
        expect(postBody({ ...usual, vatAccount: null }, { ...doc, vatMinor: 0 })).toEqual({ ok: true, body: { expectedVersion: 1, receivableAccount: '411', revenueAccount: '703' } });
        expect(postBody({ ...usual, accrualAccount: '703' }, { ...doc, advance: true })).toEqual({ ok: false, missing: 'accrualSame' });
    });
});

describe('the addresses read', () => {
    it('carry the filters and the search', () => {
        const url = new URL(invoiceListPath('b1', { status: 'HELD', kind: null }), 'http://x');
        expect([url.pathname, url.searchParams.get('bookId'), url.searchParams.get('status'), url.searchParams.has('kind')]).toEqual(['/erp/sales-documents', 'b1', 'HELD', false]);
        expect(new URL(customerSearchPath('b1', ' Кл '), 'http://x').searchParams.get('q')).toBe('Кл');
    });
});

describe('the sentences', () => {
    const texts = (['en', 'bg'] as const).map((l) => (JSON.parse(readFileSync(join(process.cwd(), `messages/${l}.json`), 'utf8')) as { modules: Record<string, unknown> }).modules);
    const at = (root: unknown, key: string) => key.split('.').reduce<unknown>((o, k) => (o as Record<string, unknown> | undefined)?.[k], root);
    const said = (key: string | null) => {
        if (key === null) throw new Error('no sentence');
        for (const root of texts) expect([key, typeof at(root, key)]).toEqual([key, 'string']);
    };

    it('exist in both languages for every refusal these screens name', () => {
        const source = readFileSync(join(process.cwd(), 'src/lib/erp/invoices-ui.ts'), 'utf8');
        const reasons = [...new Set([...source.matchAll(/'(ERP_[A-Z_]+)'/g)].map((m) => m[1]))]
            .filter((r) => !['ERP_FIELD_INVALID', 'ERP_LINE_DETAILS', 'ERP_SALES_GROUND', 'ERP_SALES_WOULD_BE_HELD'].includes(r));
        expect(reasons.length).toBeGreaterThan(20);
        for (const r of reasons) said(invoiceRefusalKey(r, null));
        for (const field of ['lines', 'taxPointDay', 'issueDay', 'dueDay', 'payToIban', 'paymentChannel', 'noteReason', 'receivableAccount', 'revenueAccount', 'vatAccount', 'accrualAccount', 'recognitionDay', 'currency', 'eurRate', 'eurRateDay']) {
            said(invoiceRefusalKey('ERP_FIELD_INVALID', { field }));
        }
        for (const problem of ['QUANTITY', 'UNIT', 'UNIT_PRICE', 'DISCOUNT', 'NET_DIFFERS', 'GROUND_MISSING', 'GROUND_NOT_EXPECTED']) said(invoiceRefusalKey('ERP_LINE_DETAILS', { problem }));
        for (const problem of ['REGISTRATION', 'GROUND_FOR_ANOTHER_COUNTRY', 'BUYER_NOT_A_BUSINESS', 'EU_VAT_NUMBER_MISSING', 'GOODS_ABROAD']) said(invoiceRefusalKey('ERP_SALES_GROUND', { problem }));
        for (const holdCode of HOLD_CODES) said(invoiceRefusalKey('ERP_SALES_WOULD_BE_HELD', { holdCode }));
    });

    it('exist for every state, kind, way of paying and code', () => {
        for (const s of INVOICE_STATUSES) said(`erp.invoices.status.${s}`);
        for (const k of INVOICE_KINDS) said(`erp.invoices.kind.${k}`);
        for (const c of ERP_PAYMENT_CHANNELS) said(`erp.invoices.channel.${c}`);
        for (const r of ERP_NOTE_REASONS) said(`erp.invoices.noteReason.${r}`);
        for (const v of ERP_VOID_CODES) said(`erp.invoices.voidCode.${v}`);
        for (const h of HOLD_CODES) said(`erp.invoices.holdShort.${h}`);
        for (const b of ['PAUSED', 'POSTED', 'HAS_NOTES', 'PERIOD_NOT_OPEN', 'REPORTED']) said(`erp.invoices.voidBlock.${b}`);
    });

    it('leave an unknown refusal to the server, and say where the known ones are put right', () => {
        expect(invoiceRefusalKey('ERP_SOMETHING_NEW', null)).toBeNull();
        expect(invoiceRefusalKey('ERP_FIELD_INVALID', { field: 'constructor' })).toBeNull();
        expect(invoiceRefusalKey(null, null)).toBeNull();
        expect([placeToFix('ERP_SALES_SELLER_DETAILS'), placeToFix('ERP_NO_ROUTE'), placeToFix('ERP_SALES_BUYER_ADDRESS'), placeToFix('ERP_SALES_ISSUE_DAY'), placeToFix('ERP_INVOICE_IBAN_MISSING')]).toEqual(['setup', 'setup', 'customer', null, 'setup']);
    });
});
