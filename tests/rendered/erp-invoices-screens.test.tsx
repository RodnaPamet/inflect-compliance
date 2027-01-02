/**
 * The invoice screens (Inflect Business), rendered.
 *
 *   1. The list says each document's state in words, why a held one is held,
 *      and offers "Invoice" only to somebody who may write one.
 *   2. A new invoice is checked on a second step and goes out as the route
 *      takes it, under one command id however often it is sent.
 *   3. What is missing is said beside its field; what the server refuses is
 *      said in a sentence, with a way to where it is put right.
 *   4. One invoice has one next step, posts with the usual accounts filled
 *      in, is corrected by a note copied from its lines, and offers voiding
 *      only where the server takes it.
 */
import * as React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

jest.mock('next-intl', () => {
    const en = jest.requireActual('../../messages/en.json') as Record<string, unknown>;
    const resolve = (ns: string, key: string): unknown =>
        `${ns}.${key}`.split('.').reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined), en);
    const cache = new Map<string, (key: string, params?: Record<string, unknown>) => string>();
    const make = (ns: string) => {
        const hit = cache.get(ns);
        if (hit) return hit;
        const t = (key: string, params?: Record<string, unknown>) => {
            let v = resolve(ns, key);
            if (typeof v !== 'string') return key;
            if (params) for (const [p, val] of Object.entries(params)) v = (v as string).replace(new RegExp('\\{' + p + '\\}', 'g'), String(val));
            return v as string;
        };
        cache.set(ns, t);
        return t;
    };
    return { useTranslations: (ns: string) => make(ns), useLocale: () => 'en' };
});

const mockPush = jest.fn();
const mockRefresh = jest.fn();
jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: mockPush, replace: jest.fn(), refresh: mockRefresh, back: jest.fn(), forward: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/erp/invoices',
    useSearchParams: () => new URLSearchParams(''),
}));

jest.mock('@/lib/tenant-context-provider', () => {
    const context = { tenantSlug: 'acme' };
    const apiUrl = (path: string) => `/api/t/acme${path}`;
    return {
        ...jest.requireActual('@/lib/tenant-context-provider'),
        useTenantContext: () => context,
        useTenantHref: () => (path: string) => `/t/acme${path}`,
        useTenantApiUrl: () => apiUrl,
    };
});

const mockToast = { success: jest.fn(), error: jest.fn(), info: jest.fn(), warning: jest.fn(), message: jest.fn(), dismiss: jest.fn() };
jest.mock('@/components/ui/hooks', () => ({ ...jest.requireActual('@/components/ui/hooks'), useToast: () => mockToast }));

const mockSwrStore = new Map<string, unknown>();
const mockMutate = jest.fn();
jest.mock('@/lib/hooks/use-tenant-swr', () => ({
    useTenantSWR: (path: string | null, options?: { fallbackData?: unknown }) => ({
        data: path && mockSwrStore.has(path) ? mockSwrStore.get(path) : options?.fallbackData,
        error: undefined, isLoading: false, isValidating: false,
        mutate: () => { mockMutate(path); return Promise.resolve(); },
    }),
}));

jest.mock('@/components/ui/combobox', () => ({
    Combobox: ({ id, options, selected, setSelected }: {
        id: string; options?: Array<{ value: string; label: string }>; selected: { value: string } | null;
        setSelected: (o: { value: string; label: string } | null) => void;
    }) => (
        <select data-testid={id} value={selected?.value ?? '__none'} onChange={(e) => setSelected((options ?? []).find((o) => o.value === e.target.value) ?? null)}>
            <option value="__none">—</option>
            {(options ?? []).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
    ),
}));

jest.mock('@/components/ui/date-picker/date-picker', () => ({
    DatePicker: ({ id, onChange }: { id: string; onChange: (d: Date | null) => void }) => (
        <input data-testid={id} onChange={(e) => onChange(e.target.value ? new Date(`${e.target.value}T00:00:00`) : null)} />
    ),
}));

jest.mock('@/components/ui/tooltip', () => ({
    __esModule: true,
    Tooltip: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    TooltipProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    InfoTooltip: ({ content }: { content: string }) => <span>{content}</span>,
    DynamicTooltipWrapper: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

import { InvoicesClient } from '@/app/t/[tenantSlug]/(app)/erp/invoices/InvoicesClient';
import { InvoiceClient } from '@/app/t/[tenantSlug]/(app)/erp/invoices/[invoiceId]/InvoiceClient';
import { rateProposalPath } from '@/lib/erp/checks/checks-ui';
import { customerSearchPath, invoiceListPath, type InvoiceDetail } from '@/lib/erp/invoices-ui';

const TODAY = '2027-01-13';
const IBAN = 'BG80BNBG96611020345678';
const BOOK = {
    periods: [{ startsOn: '2027-01-01', endsOn: '2027-01-31', status: 'OPEN' }],
    policies: [{ effectiveFrom: '2027-01-01', vatStatus: 'REGISTERED', status: 'APPROVED' }],
};
const customer = (over: Record<string, unknown> = {}) => ({
    id: 'c1', legalName: 'Borovets Ltd', partyKind: 'COMPANY', countryCode: 'BG', facts: { vatNumber: null, companyNumber: '123456786', hasAddress: true }, ...over,
});
const GERMAN = customer({ id: 'c2', legalName: 'Kunde GmbH', countryCode: 'DE', facts: { vatNumber: 'DE129273398', companyNumber: null, hasAddress: true } });
const SWISS = customer({ id: 'c3', legalName: 'Kunde AG', countryCode: 'CH', facts: { vatNumber: null, companyNumber: null, hasAddress: true } });
const POLICIES = BOOK.policies;

const DOC = {
    id: 'd1', bookId: 'b1', kind: 'INVOICE', status: 'ISSUED', advance: false, relatesToDocumentId: null, noteReason: null, documentNumber: '0000000042',
    taxPointDay: '2027-01-12', issueDay: '2027-01-13', dueDay: '2027-01-27', currency: 'EUR', customerId: 'c1',
    buyer: { customerNumber: 'C-1', legalName: 'Borovets Ltd', partyKind: 'COMPANY', countryCode: 'BG', vatNumber: null, companyNumber: '123456786', address: '1 Main Street, Sofia' },
    seller: { entityLabel: 'Our Ltd', taxpayerId: '175074752', vatNumber: 'BG175074752', address: '2 High Street, Sofia', iban: IBAN },
    lines: [{ label: 'Consulting', netMinor: 10000, vatRateBp: 2000, quantity: '2', unit: 'hours', unitPrice: '50' }],
    netMinor: 10000, vatMinor: 2000, grossMinor: 12000, vatRegistered: true, paymentChannel: 'BANK_TRANSFER', holdCode: null, voidCode: null, voidedAt: null,
    journalId: null, version: 1, eurRate: null, eurRateDay: null, eurRateSource: null, cancelProtocolDay: null, replacedByDocumentId: null,
};
const detail = (over: { document?: Record<string, unknown> } & Record<string, unknown> = {}): InvoiceDetail =>
    ({ related: [], relatedTruncated: false, journals: [], voidBlock: null, cancellation: null, ...over, document: { ...DOC, ...over.document } }) as unknown as InvoiceDetail;
const NONE = { post: false, note: false, void: false, cancellation: false };
const showOne = (d: InvoiceDetail, can: Partial<typeof NONE> = {}) => render(<InvoiceClient detail={d} policies={POLICIES} can={{ ...NONE, ...can }} today={TODAY} />);

function respond(status: number, body: unknown) {
    return Promise.resolve({ ok: status < 400, status, json: () => Promise.resolve(body), text: () => Promise.resolve(JSON.stringify(body)) } as Response);
}
const refusal = (reason: string, details: Record<string, unknown> = {}) => respond(409, { error: { code: 'CONFLICT', message: 'Refused.', details: { reason, ...details } } });

let fetchMock: jest.Mock;
beforeEach(() => {
    mockSwrStore.clear();
    for (const m of [mockMutate, mockPush, mockRefresh, mockToast.success, mockToast.error]) m.mockClear();
    fetchMock = jest.fn();
    global.fetch = fetchMock as unknown as typeof fetch;
    mockSwrStore.set('/erp/books/b1', BOOK);
    mockSwrStore.set('/erp/filings/saft/profile?bookId=b1', { details: { profile: { ibans: [IBAN] } } });
});
afterEach(cleanup);

const sent = (call = 0) => ({
    url: String(fetchMock.mock.calls[call][0]),
    body: JSON.parse(String((fetchMock.mock.calls[call][1] as RequestInit).body)) as Record<string, unknown>,
});
const el = (id: string) => document.getElementById(id) as HTMLElement;
const press = async (node: HTMLElement) => { await act(async () => { fireEvent.click(node); }); };
const choose = async (testId: string, value: string) => { await act(async () => { fireEvent.change(screen.getByTestId(testId), { target: { value } }); }); };
const type = (id: string, value: string) => fireEvent.change(el(id), { target: { value } });

const list = (items: unknown[], over: { writableBookIds?: string[] } = {}) => render(
    <InvoicesClient
        books={[{ id: 'b1', entityLabel: 'Our Ltd', bookCode: 'MAIN' }] as never}
        initialBookId="b1"
        initial={{ items, nextCursor: null } as never}
        initialPath={invoiceListPath('b1', {})}
        serverFilters={{}}
        writableBookIds={over.writableBookIds ?? ['b1']}
        canAddCustomers
        today={TODAY}
    />,
);

describe('the invoice list', () => {
    it('says each state in words, why a held one is held, and what is not in the ledger yet', () => {
        list([
            { ...DOC, buyer: DOC.buyer },
            { ...DOC, id: 'd2', documentNumber: null, status: 'HELD', holdCode: 'FISCAL_RECEIPT_CHANNEL_OFF' },
            { ...DOC, id: 'd3', documentNumber: '0000000041', kind: 'CREDIT_NOTE', status: 'VOIDED', advance: true },
        ]);
        const table = el('erp-invoices-table');
        for (const text of ['0000000042', 'Borovets Ltd', '€120.00', 'Not in the ledger yet', 'No number', 'Held', 'Needs a fiscal receipt', 'Credit note', 'Voided', 'Advance payment']) {
            expect(table).toHaveTextContent(text);
        }
        expect(table.textContent).not.toMatch(/FISCAL_RECEIPT|ISSUED|erp\.invoices/);
        expect(el('erp-invoice-new')).toHaveTextContent(/^Invoice$/);
    });

    it('offers no invoice to a reader, and says what an empty list is', () => {
        list([], { writableBookIds: [] });
        expect(el('erp-invoice-new')).toBeNull();
        expect(screen.getByText('No invoices yet')).toBeInTheDocument();
    });
});

describe('a new invoice', () => {
    async function open(rows: unknown[] = [customer(), GERMAN]) {
        mockSwrStore.set(customerSearchPath('b1', ''), { items: rows });
        for (const r of rows as Array<{ legalName: string }>) mockSwrStore.set(customerSearchPath('b1', r.legalName), { items: [r] });
        list([]);
        await press(el('erp-invoice-new'));
    }
    async function fill() {
        await choose('erp-invoice-customer', 'c1');
        type('erp-invoice-line-1-label', 'Consulting');
        type('erp-invoice-line-1-quantity', '1,5');
        type('erp-invoice-line-1-unitPrice', '80');
    }

    it('is checked first, and issued as the route takes it, once however often it is sent', async () => {
        await open();
        await fill();
        await choose('erp-invoice-taxPointDay', '2027-01-12');
        expect(el('erp-invoice-totals-gross')).toHaveTextContent('€144.00');
        expect(el('erp-invoice-iban-shown')).toHaveTextContent(IBAN);
        await press(el('erp-invoice-confirm'));
        expect(fetchMock).not.toHaveBeenCalled();
        expect(el('erp-invoice-review')).toHaveTextContent('Issuing takes the next number');
        expect(el('erp-invoice-review')).toHaveTextContent('€144.00');
        fetchMock.mockReturnValueOnce(Promise.reject(new TypeError('offline'))).mockReturnValueOnce(respond(201, { id: 'd9', documentNumber: '0000000043' }));
        await press(el('erp-invoice-review-confirm'));
        await press(el('erp-invoice-confirm') ?? el('erp-invoice-review-confirm'));
        if (el('erp-invoice-review-confirm')) await press(el('erp-invoice-review-confirm'));
        expect(fetchMock).toHaveBeenCalledTimes(2);
        expect(sent(1)).toEqual({
            url: '/api/t/acme/erp/sales-documents/written',
            body: {
                commandId: sent(0).body.commandId, bookId: 'b1', customerId: 'c1', taxPointDay: '2027-01-12', issueDay: '2027-01-13', dueDay: '2027-01-27',
                paymentChannel: 'BANK_TRANSFER', advance: false, payToIban: IBAN,
                lines: [{ label: 'Consulting', netMinor: 12000, vatRateBp: 2000, quantity: '1.5', unit: 'бр.', unitPrice: '80' }],
            },
        });
        expect(mockToast.success).toHaveBeenCalledWith('Issued under number 0000000043');
    });

    it('says what is missing beside its field and sends nothing', async () => {
        await open();
        await press(el('erp-invoice-confirm'));
        expect(screen.getByText('Choose the customer.')).toBeInTheDocument();
        await choose('erp-invoice-customer', 'c1');
        await press(el('erp-invoice-confirm'));
        expect(screen.getByText('Describe what was sold.')).toBeInTheDocument();
        expect(el('erp-invoice-review')).toBeNull();
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('charges no VAT to a business in the EU, giving the ground in words', async () => {
        await open();
        await fill();
        await choose('erp-invoice-customer', 'c2');
        expect((screen.getByTestId('erp-invoice-line-1-vatRate') as HTMLSelectElement).value).toBe('0');
        expect((screen.getByTestId('erp-invoice-line-1-ground') as HTMLSelectElement).value).toBe('SERVICE_TO_EU');
        expect(screen.getByTestId('erp-invoice-line-1-ground')).toHaveTextContent(/reverse charge, Art\. 21\(2\)/i);
        expect(el('erp-invoice-totals-gross')).toHaveTextContent('€120.00');
        expect(el('erp-invoice-misfit')).toBeNull();
    });

    it('is issued in another currency once a person gives its rate, with its euro figures on screen', async () => {
        mockSwrStore.set(rateProposalPath('USD', '2027-01-12'), {
            proposal: { currency: 'USD', day: '2027-01-12', unitsPerEuro: '1.25', rateDay: '2027-01-11', standing: 'LAST_BEFORE' }, readAt: null, can: { read: false },
        });
        await open();
        await fill();
        await choose('erp-invoice-taxPointDay', '2027-01-12');
        expect(el('erp-invoice-eurRate')).toBeNull();
        await choose('erp-invoice-currency', 'USD');
        expect(el('erp-invoice-totals-gross')).toHaveTextContent(/144\.00/);
        expect(el('erp-invoice-totals-gross')).not.toHaveTextContent('€');
        expect(el('erp-invoice-euro')).toBeNull();
        await press(el('erp-invoice-confirm'));
        expect(screen.getByText(/Give how many units of the currency one euro was/)).toBeInTheDocument();
        expect(el('erp-invoice-review')).toBeNull();
        // The published rate is only offered: nothing is filled in until somebody takes it.
        expect((el('erp-invoice-eurRate') as HTMLInputElement).value).toBe('');
        expect(el('erp-invoice-rate-proposal')).toHaveTextContent(/1 EUR = 1\.25 USD/);
        await press(el('erp-invoice-rate-take'));
        expect((el('erp-invoice-eurRate') as HTMLInputElement).value).toBe('1.25');
        // 120.00 and 24.00 dollars at 1.25 a euro.
        expect(el('erp-invoice-euro')).toHaveTextContent('€96.00');
        expect(el('erp-invoice-euro-gross')).toHaveTextContent('€115.20');
        await press(el('erp-invoice-confirm'));
        for (const text of ['€96.00', '€115.20', /1 EUR = 1\.25 USD/, 'European Central Bank']) expect(el('erp-invoice-review')).toHaveTextContent(text);
        fetchMock.mockReturnValueOnce(respond(201, { id: 'd9', documentNumber: '0000000043' }));
        await press(el('erp-invoice-review-confirm'));
        expect(sent().body).toMatchObject({ currency: 'USD', eurRate: '1.25', eurRateDay: '2027-01-11', eurRateSource: 'ECB' });
    });

    it('keeps no published rate for another tax event day, and says when the rate is a person’s own', async () => {
        mockSwrStore.set(rateProposalPath('USD', '2027-01-12'), {
            proposal: { currency: 'USD', day: '2027-01-12', unitsPerEuro: '1.25', rateDay: '2027-01-12', standing: 'SAME_DAY' }, readAt: null, can: { read: false },
        });
        await open();
        await fill();
        await choose('erp-invoice-taxPointDay', '2027-01-12');
        await choose('erp-invoice-currency', 'USD');
        await press(el('erp-invoice-rate-take'));
        await choose('erp-invoice-taxPointDay', '2027-01-11');
        expect((el('erp-invoice-eurRate') as HTMLInputElement).value).toBe('');
        type('erp-invoice-eurRate', '1,2');
        await choose('erp-invoice-eurRateDay', '2027-01-11');
        await press(el('erp-invoice-confirm'));
        fetchMock.mockReturnValueOnce(refusal('ERP_INVOICE_RATE_NOT_PUBLISHED'));
        await press(el('erp-invoice-review-confirm'));
        expect(sent().body).toMatchObject({ eurRate: '1.2', eurRateDay: '2027-01-11', eurRateSource: 'TYPED' });
        expect(el('erp-invoice-error')).toHaveTextContent('not the rate the European Central Bank published');
    });

    it('asks for the proof that a customer outside the EU is a business where its record holds no number', async () => {
        await open([customer(), SWISS, GERMAN]);
        await fill();
        expect(el('erp-invoice-business-proof')).toBeNull();
        await choose('erp-invoice-customer', 'c3');
        expect((screen.getByTestId('erp-invoice-line-1-ground') as HTMLSelectElement).value).toBe('SERVICE_OUTSIDE_EU');
        expect(el('erp-invoice-business-proof')).toHaveTextContent('Inflect does not check it');
        expect(el('erp-invoice-misfit')).toBeNull();
        await choose('erp-invoice-customer', 'c2');
        expect(el('erp-invoice-business-proof')).toBeNull();
    });

    it('says before the day comes that every invoice will have to show a bank account', async () => {
        await open();
        expect(el('erp-invoice-iban-rule')).toHaveTextContent('From 1 July 2028');
    });

    it.each([
        ['ERP_SALES_PRIVATE_BUYER_ABROAD', 'private people abroad'],
        ['ERP_SALES_GOODS_ABROAD', 'proof of transport'],
        ['ERP_SALES_CASH_OR_CARD', 'fiscal receipt'],
        ['ERP_INVOICE_IBAN_MISSING', 'from 1 July 2028'],
    ])('says in plain words why %s', async (reason, words) => {
        await open();
        await fill();
        await press(el('erp-invoice-confirm'));
        fetchMock.mockReturnValueOnce(refusal(reason));
        await press(el('erp-invoice-review-confirm'));
        expect(el('erp-invoice-error')).toHaveTextContent(words);
        expect(el('erp-invoice-error').textContent).not.toMatch(/ERP_/);
    });

    it('warns before sending about a customer without an address or an EU VAT number', async () => {
        await open([customer({ ...GERMAN, facts: { vatNumber: null, companyNumber: null, hasAddress: false } })]);
        await choose('erp-invoice-customer', 'c2');
        expect(el('erp-invoice-misfit')).toHaveTextContent('EU VAT number');
        expect(el('erp-invoice-address-missing').querySelector('a')).toHaveAttribute('href', '/t/acme/erp/customers?customer=c2');
    });

    it('returns to the filled form on a refusal, with the way to put it right', async () => {
        await open();
        await fill();
        await press(el('erp-invoice-confirm'));
        fetchMock.mockReturnValueOnce(refusal('ERP_SALES_SELLER_DETAILS'));
        await press(el('erp-invoice-review-confirm'));
        expect(el('erp-invoice-review')).toBeNull();
        expect(el('erp-invoice-error')).toHaveTextContent('Add your company’s address and bank account first');
        expect(el('erp-invoice-fix').querySelector('a') ?? el('erp-invoice-fix')).toHaveAttribute('href', '/t/acme/erp/books');
        expect((el('erp-invoice-line-1-label') as HTMLInputElement).value).toBe('Consulting');
    });
});

describe('one invoice', () => {
    it('shows its parties, lines and totals, and one next step', () => {
        showOne(detail(), { post: true, note: true, void: true });
        for (const text of ['1 Main Street, Sofia', 'BG175074752', IBAN, 'Consulting', '€120.00', 'Bank transfer']) expect(document.body).toHaveTextContent(text);
        expect(el('erp-invoice-ledger')).toHaveTextContent('Not in the ledger yet');
        expect(['post', 'note', 'void'].filter((s) => el(`erp-invoice-${s}-open`))).toEqual(['post', 'note', 'void']);
    });

    it('shows one in another currency with its rate and what it comes to in euro', () => {
        showOne(detail({ document: { currency: 'USD', eurRate: '1.25', eurRateDay: '2027-01-11', eurRateSource: 'TYPED' } }));
        expect(el('erp-invoice-euro')).toHaveTextContent('€80.00');
        expect(el('erp-invoice-euro-gross')).toHaveTextContent('€96.00');
        expect(document.body).toHaveTextContent(/1 EUR = 1\.25 USD/);
        cleanup();
        showOne(detail());
        expect(el('erp-invoice-euro')).toBeNull();
    });

    it('is lowered by a note in its own currency and at its own rate, asking for neither', async () => {
        showOne(detail({ document: { currency: 'USD', eurRate: '1.25', eurRateDay: '2027-01-11', eurRateSource: 'ECB' } }), { note: true });
        await press(el('erp-invoice-note-open'));
        expect(screen.queryByTestId('erp-invoice-note-currency')).toBeNull();
        expect(el('erp-invoice-note-eurRate')).toBeNull();
        expect(el('erp-invoice-note-euro-gross')).toHaveTextContent('€96.00');
        await choose('erp-invoice-note-noteReason', 'DISCOUNT');
        await press(el('erp-invoice-note-confirm'));
        expect(el('erp-invoice-note-review')).toHaveTextContent('€96.00');
        fetchMock.mockReturnValueOnce(respond(201, { id: 'd6', documentNumber: '0000000044' }));
        await press(el('erp-invoice-note-review-confirm'));
        for (const key of ['currency', 'eurRate', 'eurRateDay']) expect(sent().body).not.toHaveProperty(key);
    });

    it('opens the PDF in either language', async () => {
        const open = jest.spyOn(window, 'open').mockReturnValue(null);
        showOne(detail());
        await press(el('erp-invoice-pdf-bg'));
        await press(el('erp-invoice-pdf-en'));
        expect(open.mock.calls.map((c) => c[0])).toEqual(['/api/t/acme/erp/sales-documents/d1/pdf?lang=bg', '/api/t/acme/erp/sales-documents/d1/pdf?lang=en']);
        open.mockRestore();
    });

    it('says why a held one was not issued and what to do, and offers nothing else', () => {
        showOne(detail({ document: { status: 'HELD', documentNumber: null, holdCode: 'CROSS_BORDER_UNSUPPORTED' }, voidBlock: 'NOT_ISSUED' }));
        expect(el('erp-invoice-held')).toHaveTextContent(/sale abroad.*Issue a new invoice/);
        for (const id of ['post-open', 'note-open', 'void-open', 'pdf-bg']) expect(el(`erp-invoice-${id}`)).toBeNull();
    });

    it('says why it can no longer be voided, and links to the ledger entry and its notes', () => {
        showOne(detail({
            document: { journalId: 'j1' }, voidBlock: 'POSTED', journals: [{ effectType: 'ISSUE', id: 'j1', number: 7, status: 'POSTED', entryDate: '2027-01-12' }],
            related: [{ ...DOC, id: 'd5', kind: 'CREDIT_NOTE', documentNumber: '0000000044' }],
        }), { note: true });
        expect(el('erp-invoice-void-open')).toBeNull();
        expect(el('erp-invoice-void-block')).toHaveTextContent('Correct a mistake with a note');
        expect(el('erp-invoice-ledger').querySelector('a')?.getAttribute('href')).toMatch(/^\/t\/acme\/erp\/journals.*j1/);
        expect(el('erp-invoice-related').querySelector('a')).toHaveAttribute('href', '/t/acme/erp/invoices/d5');
    });

    const CHART = { items: [
        { code: '411', label: 'Customers', controlKind: 'RECEIVABLE' }, { code: '412', label: 'Advances', controlKind: 'NONE' }, { code: '703', label: 'Services', controlKind: 'NONE' },
        { code: '751', label: 'Later income', controlKind: 'NONE' }, { code: '4532', label: 'VAT on sales', controlKind: 'VAT' },
    ] };

    it('is entered in the ledger with the usual accounts, asking for no accrual account it does not need', async () => {
        mockSwrStore.set('/erp/books/b1/accounts?kind=POSTING', CHART);
        showOne(detail(), { post: true });
        await press(el('erp-invoice-post-open'));
        expect(screen.queryByTestId('erp-invoice-post-accrualAccount')).toBeNull();
        fetchMock.mockReturnValueOnce(respond(201, {}));
        await press(el('erp-invoice-post-confirm'));
        expect(sent()).toEqual({ url: '/api/t/acme/erp/sales-documents/d1/post', body: { expectedVersion: 1, receivableAccount: '411', revenueAccount: '703', vatAccount: '4532' } });
        expect(mockRefresh).toHaveBeenCalled();
    });

    it('asks an advance where its income waits', async () => {
        mockSwrStore.set('/erp/books/b1/accounts?kind=POSTING', CHART);
        showOne(detail({ document: { advance: true } }), { post: true });
        await press(el('erp-invoice-post-open'));
        expect((screen.getByTestId('erp-invoice-post-accrualAccount') as HTMLSelectElement).value).toBe('412');
        fetchMock.mockReturnValueOnce(refusal('ERP_POSTING_PAUSED'));
        await press(el('erp-invoice-post-confirm'));
        expect(sent().body).toMatchObject({ accrualAccount: '412' });
        expect(el('erp-invoice-post-error')).toHaveTextContent('Nothing was entered');
    });

    it('is corrected by a note that starts from its lines', async () => {
        showOne(detail(), { note: true });
        await press(el('erp-invoice-note-open'));
        expect((el('erp-invoice-note-line-1-label') as HTMLInputElement).value).toBe('Consulting');
        await press(el('erp-invoice-note-confirm'));
        expect(screen.getByText('Choose the reason. It is printed on the note.')).toBeInTheDocument();
        await choose('erp-invoice-note-noteReason', 'DISCOUNT');
        type('erp-invoice-note-line-1-quantity', '1');
        await press(el('erp-invoice-note-confirm'));
        expect(el('erp-invoice-note-review')).toHaveTextContent('It lowers your VAT');
        fetchMock.mockReturnValueOnce(respond(201, { id: 'd6', documentNumber: '0000000044' }));
        await press(el('erp-invoice-note-review-confirm'));
        expect(sent()).toEqual({
            url: '/api/t/acme/erp/sales-documents/d1/notes',
            body: {
                commandId: expect.any(String), kind: 'CREDIT_NOTE', noteReason: 'DISCOUNT', taxPointDay: '2027-01-13', issueDay: '2027-01-13', paymentChannel: 'BANK_TRANSFER',
                lines: [{ label: 'Consulting', netMinor: 5000, vatRateBp: 2000, quantity: '1', unit: 'hours', unitPrice: '50' }],
            },
        });
    });

    it('is voided with a reason, naming the version on screen', async () => {
        showOne(detail(), { post: true, void: true });
        await press(el('erp-invoice-void-open'));
        await choose('erp-invoice-void-code', 'DUPLICATE');
        fetchMock.mockReturnValueOnce(respond(200, {}));
        await press(el('erp-invoice-void-confirm'));
        expect(sent()).toEqual({ url: '/api/t/acme/erp/sales-documents/d1/void', body: { expectedVersion: 1, voidCode: 'DUPLICATE' } });
    });

    const LATER = { id: 'd9', documentNumber: '0000000043', issueDay: '2027-01-14', buyerName: 'Borovets Ltd' };
    const voided = (document: Record<string, unknown> = {}, cancellation: Record<string, unknown> = {}) => detail({
        document: { status: 'VOIDED', voidCode: 'ISSUED_IN_ERROR', voidedAt: '2027-01-14T08:00:00.000Z', version: 2, ...document },
        voidBlock: 'NOT_ISSUED', cancellation: { replacement: null, candidates: [LATER], candidatesTruncated: false, ...cancellation },
    });

    it('once voided, draws up its cancellation protocol naming the document in its place', async () => {
        showOne(voided(), { cancellation: true });
        expect(el('erp-invoice-cancellation-facts')).toHaveTextContent('to deduct the tax on the new one');
        expect(el('erp-invoice-cancellation-pdf-bg')).toBeNull();
        await press(el('erp-invoice-cancellation-open'));
        expect(el('erp-invoice-cancellation-confirm')).toBeDisabled();
        await choose('erp-invoice-cancellation-replacement', 'd9');
        expect(el('erp-invoice-cancellation-same-day')).toBeNull();
        fetchMock.mockReturnValueOnce(respond(200, {}));
        await press(el('erp-invoice-cancellation-confirm'));
        expect(sent()).toEqual({ url: '/api/t/acme/erp/sales-documents/d1/cancellation-protocol', body: { expectedVersion: 2, replacedByDocumentId: 'd9' } });
    });

    it('says a replacement of the same day needs no protocol, and takes none at all as an answer', async () => {
        showOne(voided({}, { candidates: [{ ...LATER, issueDay: '2027-01-13' }] }), { cancellation: true });
        await press(el('erp-invoice-cancellation-open'));
        await choose('erp-invoice-cancellation-replacement', 'd9');
        expect(el('erp-invoice-cancellation-same-day')).not.toBeNull();
        await choose('erp-invoice-cancellation-replacement', 'none');
        fetchMock.mockReturnValueOnce(respond(200, {}));
        await press(el('erp-invoice-cancellation-confirm'));
        expect(sent().body).toEqual({ expectedVersion: 2, replacedByDocumentId: null });
    });

    it('prints a protocol already drawn up, also for a reader who may change nothing', async () => {
        const open = jest.spyOn(window, 'open').mockReturnValue(null);
        showOne(voided({ cancelProtocolDay: '2027-01-15', replacedByDocumentId: 'd9' }, { replacement: LATER }));
        expect(el('erp-invoice-cancellation-facts').querySelector('a')).toHaveAttribute('href', '/t/acme/erp/invoices/d9');
        expect(el('erp-invoice-cancellation-open')).toBeNull();
        await press(el('erp-invoice-cancellation-pdf-bg'));
        expect(open.mock.calls[0][0]).toBe('/api/t/acme/erp/sales-documents/d1/cancellation-protocol?lang=bg');
        open.mockRestore();
        cleanup();
        showOne(voided());
        expect(el('erp-invoice-cancellation-facts')).toBeNull();
    });
});
