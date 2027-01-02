/**
 * The supplier bill screens (Infleqt ERP), rendered.
 *
 *   1. The list shows a bill nobody reviewed as such, a missing protocol as a
 *      badge, and "Bill" only to who may bring one in. The same file again
 *      opens the bill there already is and says so.
 *   2. Approving sends what the person checked, once every question has a
 *      tick. Whoever uploaded the bill is told somebody else approves it.
 *   3. A refusal is a sentence at its field, never a code.
 *   4. Posting sends the accounts; a rejection and a voiding send a reason.
 *   5. A protocol shows its base and tax before it is issued, and what the
 *      server says about it afterwards.
 */
import * as React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';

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
    usePathname: () => '/t/acme/erp/bills',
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

import { BillClient } from '@/app/t/[tenantSlug]/(app)/erp/bills/[billId]/BillClient';
import { BillsClient } from '@/app/t/[tenantSlug]/(app)/erp/bills/BillsClient';
import { ProtocolsClient } from '@/app/t/[tenantSlug]/(app)/erp/bills/protocols/ProtocolsClient';
import { billListPath, protocolListPath, protocolPath, supplierPickerPath, type BillAccounts, type BillCan, type BillTaxToCost, type BillWire, type ProtocolWire } from '@/lib/erp/bills-ui';

const empty = { value: null, confidenceBp: 0 };
const NOTHING_READ = {
    provider: 'TEXT_1', supplierVat: empty, billNumber: empty, documentDay: empty, dueDay: empty, currency: empty,
    ibanTail: empty, ibanValid: null, lines: empty, totalNetMinor: empty, totalVatMinor: empty, totalGrossMinor: empty,
};
const READ = {
    ...NOTHING_READ,
    billNumber: { value: 'INV-7', confidenceBp: 9000 }, documentDay: { value: '2026-12-03', confidenceBp: 9000 },
    lines: { value: [{ vatRateBp: 2000, netMinor: 10_000 }], confidenceBp: 9000 }, totalGrossMinor: { value: 12_000, confidenceBp: 9000 },
};
const HOME = { id: 's1', supplierNumber: 1, legalName: 'Sofia Hosting', countryCode: 'BG', paymentTermsDays: 14 };
const ABROAD = { ...HOME, id: 's2', legalName: 'Cloud Inc', countryCode: 'US' };

const billOf = (over: Record<string, unknown> = {}): BillWire => ({
    id: 'b1', bookId: 'k1', supplierId: 's1', supplier: HOME, status: 'CAPTURED', version: 1, billNumber: null, documentDay: null, dueDay: null, currency: null,
    eurRate: null, eurRateDay: null, netMinor: null, vatMinor: null, grossMinor: null, linesJson: null, expenseAccountCode: null, ibanTail: null,
    captureFlags: [], acknowledgedFlags: [], reading: READ, duplicateOfBillId: null, journalId: null, rejectCode: null, protocol: null, needsProtocol: false,
    mimeType: 'application/pdf', sizeBytes: 2048, uploadedByUserId: 'u1', createdAt: '2026-12-04T08:00:00.000Z', approvedAt: null, ...over,
}) as unknown as BillWire;
const approved = (over: Record<string, unknown> = {}) => billOf({
    status: 'APPROVED', version: 2, billNumber: 'INV-7', documentDay: '2026-12-03', dueDay: '2026-12-17', currency: 'EUR', netMinor: 10_000, vatMinor: 2_000, grossMinor: 12_000,
    linesJson: [{ vatRateBp: 2000, netMinor: 10_000, vatMinor: 2_000 }], expenseAccountCode: '602', approvedAt: '2026-12-05T08:00:00.000Z', ...over,
});
const fromAbroad = (over: Record<string, unknown> = {}) => approved({
    supplierId: 's2', supplier: ABROAD, currency: 'USD', eurRate: '1.25', eurRateDay: '2026-12-03', netMinor: 10_000, vatMinor: 0, grossMinor: 10_000,
    linesJson: [{ vatRateBp: 0, netMinor: 10_000, vatMinor: 0 }], journalId: 'j1', needsProtocol: true, ...over,
});
const protocolOf = (over: Record<string, unknown> = {}): ProtocolWire => ({
    id: 'p1', documentNumber: '0000000015', protocolStatus: 'ISSUED', version: 1, voidCode: null, protocolDay: '2026-12-10', taxPointDay: '2026-12-03', supplyLabel: 'Cloud hosting',
    groundCode: 'ART_82_2_3_SERVICE', baseMinor: 8_000, vatMinor: 1_600, currency: 'EUR', supplier: { legalName: 'Cloud Inc' }, billId: 'b1', bill: { number: 'INV-7' }, ...over,
}) as unknown as ProtocolWire;

const NO: BillCan = { approve: false, ownUpload: false, reject: false, post: false, moveTax: false, protocol: false };
const ACCOUNTS: BillAccounts = {
    expense: [{ value: '601', label: '601 Materials' }, { value: '602', label: '602 Services' }],
    payable: [{ value: '401', label: '401 Suppliers' }], vat: [{ value: '4531', label: '4531 VAT on purchases' }],
};

function respond(status: number, body: unknown) {
    return Promise.resolve({ ok: status < 400, status, json: () => Promise.resolve(body), text: () => Promise.resolve(JSON.stringify(body)) } as Response);
}
const refuse = (reason: string, details: Record<string, unknown> = {}) => respond(409, { error: { code: 'CONFLICT', message: 'Raw server sentence.', details: { reason, ...details } } });

let fetchMock: jest.Mock;
beforeEach(() => {
    mockSwrStore.clear();
    for (const m of [mockMutate, mockPush, mockRefresh, ...Object.values(mockToast)]) m.mockClear();
    fetchMock = jest.fn();
    // Who uploaded a bill is read by name from the workspace's people, which is no act of the screen.
    global.fetch = ((url: RequestInfo | URL, init?: RequestInit) =>
        String(url).endsWith('/users/assignable') ? respond(200, []) : fetchMock(url, init)) as typeof fetch;
});

const sent = (call = 0) => ({
    url: String(fetchMock.mock.calls[call][0]),
    body: JSON.parse(String((fetchMock.mock.calls[call][1] as RequestInit).body)) as Record<string, unknown>,
});
const el = (id: string) => document.getElementById(id) as HTMLElement;
const press = async (id: string) => { await act(async () => { fireEvent.click(el(id)); }); };
const type = (id: string, value: string) => fireEvent.change(el(id), { target: { value } });
const choose = (testId: string, value: string) => fireEvent.change(screen.getByTestId(testId), { target: { value } });
const openBill = (bill: BillWire, can: Partial<BillCan> = {}, taxToCost: BillTaxToCost = { state: 'NOTHING' }) =>
    render(<BillClient bill={bill} can={{ ...NO, ...can }} taxToCost={taxToCost} accounts={ACCOUNTS} today="2026-12-20" />);

describe('the list of bills', () => {
    const books = [{ id: 'k1', label: 'Main' }];
    const props = {
        books, defaultBookId: 'k1', suppliers: [{ id: 's1', label: 'Sofia Hosting' }], suppliersCut: false,
        initial: { items: [billOf(), fromAbroad({ id: 'b2' })], nextCursor: null }, initialPath: billListPath({ bookId: 'k1' }), initialFilters: {}, canManage: true, today: '2026-12-20',
    };

    it('says what nobody has reviewed, and which bill still needs a protocol', () => {
        render(<BillsClient {...props} />);
        expect(screen.getByText('Not reviewed yet')).toBeInTheDocument();
        expect(screen.getByText('Cloud Inc')).toBeInTheDocument();
        expect(screen.getAllByText('Needs a protocol')).toHaveLength(1);
        expect(el('erp-bill-new')).toHaveTextContent(/^Bill$/);
        expect(el('erp-bills-protocols')).toHaveAttribute('href', '/t/acme/erp/bills/protocols');
    });

    it('offers nothing to add to somebody who may only read, and says what an empty list is', () => {
        render(<BillsClient {...props} canManage={false} initial={{ items: [], nextCursor: null }} />);
        expect(el('erp-bill-new')).toBeNull();
        expect(screen.getByText('No bills yet')).toBeInTheDocument();
    });

    it('sends the file with its supplier, and opens the bill that is there when the file is not new', async () => {
        mockSwrStore.set(supplierPickerPath(''), { items: [{ id: 's1', legalName: 'Sofia Hosting', supplierNumber: 1 }] });
        fetchMock.mockReturnValue(respond(200, { bill: { id: 'b9' }, sameFile: true }));
        render(<BillsClient {...props} />);
        await press('erp-bill-new');
        await press('erp-bill-capture-confirm');
        expect(el('erp-bill-capture-error')).toHaveTextContent('Choose the file with the bill');
        const file = new File(['%PDF-1.4'], 'bill.pdf', { type: 'application/pdf' });
        await act(async () => { fireEvent.change(el('erp-bill-capture-file'), { target: { files: [file] } }); });
        await press('erp-bill-capture-confirm');
        expect(fetchMock).not.toHaveBeenCalled();
        choose('erp-bill-capture-supplier', 's1');
        await press('erp-bill-capture-confirm');
        expect(String(fetchMock.mock.calls[0][0])).toBe('/api/t/acme/erp/supplier-bills');
        const form = (fetchMock.mock.calls[0][1] as RequestInit).body as FormData;
        expect([...form.keys()].sort()).toEqual(['bookId', 'commandId', 'file', 'supplierId']);
        expect(form.get('bookId')).toBe('k1');
        expect(form.get('supplierId')).toBe('s1');
        expect((form.get('file') as File).name).toBe('bill.pdf');
        expect(mockToast.info).toHaveBeenCalledTimes(1);
        expect(mockPush).toHaveBeenCalledWith('/t/acme/erp/bills/b9');
    });
});

describe('a bill waiting for review', () => {
    it('opens with what was read, and sends what the person confirmed', async () => {
        fetchMock.mockReturnValue(respond(200, { bill: { id: 'b1' } }));
        openBill(billOf({ captureFlags: ['IBAN_CHANGED'] }), { approve: true, reject: true });
        expect(el('erp-bill-number')).toHaveValue('INV-7');
        expect(el('erp-bill-sum')).toHaveTextContent(/120/);
        await press('erp-bill-approve');
        expect(fetchMock).not.toHaveBeenCalled();
        await press('erp-bill-flag-IBAN_CHANGED');
        await press('erp-bill-approve');
        expect(sent().url).toBe('/api/t/acme/erp/supplier-bills/b1/approve');
        expect(sent().body).toEqual({
            expectedVersion: 1, billNumber: 'INV-7', documentDay: '2026-12-03', dueDay: '2026-12-17', currency: 'EUR',
            lines: [{ vatRateBp: 2000, net: '100.00' }], total: '120.00', iban: null, expenseAccountCode: '602', acknowledgedFlags: ['IBAN_CHANGED'],
        });
        expect(mockRefresh).toHaveBeenCalled();
    });

    it('asks for the rate of another currency and shows the bill in euro', async () => {
        fetchMock.mockReturnValue(respond(200, { bill: { id: 'b1' } }));
        openBill(billOf({ supplier: ABROAD, supplierId: 's2', reading: { ...READ, lines: { value: [{ vatRateBp: 0, netMinor: 10_000 }], confidenceBp: 9000 }, totalGrossMinor: { value: 10_000, confidenceBp: 9000 } } }), { approve: true });
        expect(el('erp-bill-rate')).toBeNull();
        choose('erp-bill-currency', 'USD');
        await press('erp-bill-approve');
        expect(fetchMock).not.toHaveBeenCalled();
        type('erp-bill-rate', '1,25');
        choose('erp-bill-rate-day', '2026-12-03');
        expect(el('erp-bill-euro')).toHaveTextContent(/80/);
        await press('erp-bill-approve');
        expect(sent().body).toMatchObject({ currency: 'USD', eurRate: '1.25', eurRateDay: '2026-12-03', lines: [{ vatRateBp: 0, net: '100.00' }] });
    });

    it('says at once that a total does not agree with the amounts, and does not send it', async () => {
        openBill(billOf(), { approve: true });
        type('erp-bill-gross', '125');
        expect(el('erp-bill-sum')).toHaveTextContent(/5\.00/);
        await press('erp-bill-approve');
        expect(fetchMock).not.toHaveBeenCalled();
        expect(el('erp-bill-review-error')).toBeInTheDocument();
    });

    it('words a refusal, links the bill it is about, and shows no code', async () => {
        fetchMock.mockReturnValue(refuse('ERP_BILL_DUPLICATE', { billId: 'b0' }));
        openBill(billOf(), { approve: true });
        await press('erp-bill-approve');
        const said = el('erp-bill-review-error').textContent ?? '';
        expect(said).not.toMatch(/ERP_|Raw server/);
        expect(el('erp-bill-review-twin')).toHaveAttribute('href', '/t/acme/erp/bills/b0');
    });

    it('asks the question the server added on the last try', async () => {
        fetchMock.mockReturnValue(refuse('ERP_BILL_FLAGS_UNACKNOWLEDGED', { flags: ['DUPLICATE_NUMBER'] }));
        openBill(billOf(), { approve: true });
        expect(el('erp-bill-flag-DUPLICATE_NUMBER')).toBeNull();
        await press('erp-bill-approve');
        expect(el('erp-bill-flag-DUPLICATE_NUMBER')).toBeInTheDocument();
        expect(el('erp-bill-review-error').textContent).not.toMatch(/ERP_|Raw server/);
    });

    it('tells who uploaded it that somebody else approves, and still lets them reject it', async () => {
        fetchMock.mockReturnValue(respond(200, { bill: { id: 'b1' } }));
        openBill(billOf(), { ownUpload: true, reject: true });
        expect(el('erp-bill-approve')).toBeNull();
        expect(el('erp-bill-waits')).toHaveTextContent(/another person|somebody else|someone else/i);
        await press('erp-bill-reject');
        expect(el('erp-bill-reject-form-confirm')).toBeDisabled();
        choose('erp-bill-reject-code', 'NOT_OURS');
        await press('erp-bill-reject-form-confirm');
        expect(sent()).toEqual({ url: '/api/t/acme/erp/supplier-bills/b1/reject', body: { expectedVersion: 1, rejectCode: 'NOT_OURS' } });
    });
});

describe('an approved bill', () => {
    it('is posted with the accounts of the book, the VAT recovered or not', async () => {
        fetchMock.mockReturnValue(respond(200, { bill: { id: 'b1' } }));
        const { unmount } = openBill(approved(), { post: true });
        await press('erp-bill-post');
        await press('erp-bill-post-form-confirm');
        expect(sent()).toEqual({ url: '/api/t/acme/erp/supplier-bills/b1/post', body: { expectedVersion: 2, payableAccount: '401', vatRecoverable: true, vatAccount: '4531' } });
        unmount();
        openBill(approved(), { post: true });
        await press('erp-bill-post');
        await press('erp-bill-post-recovered');
        await press('erp-bill-post-form-confirm');
        expect(sent(1).body).toEqual({ expectedVersion: 2, payableAccount: '401', vatRecoverable: false });
    });

    it('sends whoever posts to the purchase orders when the bill waits for one', async () => {
        fetchMock.mockReturnValue(refuse('ERP_BILL_NEEDS_MATCH', { waitsFor: 'MATCH', orders: [{ label: 'PO-0003' }] }));
        openBill(approved(), { post: true });
        await press('erp-bill-post');
        await press('erp-bill-post-form-confirm');
        expect(el('erp-bill-post-form-error')).toHaveTextContent('PO-0003');
        expect(el('erp-bill-post-matches')).toHaveAttribute('href', '/t/acme/erp/purchasing/bill-matches');
    });

    it('offers no posting and no protocol where the server offers none', () => {
        openBill(approved({ journalId: 'j1' }));
        expect(el('erp-bill-post')).toBeNull();
        expect(el('erp-bill-protocol')).toBeNull();
    });

    describe('whose VAT cannot all be claimed', () => {
        const ready = (over: Partial<Extract<BillTaxToCost, { state: 'READY' }>> = {}): BillTaxToCost => ({
            state: 'READY', amountMinor: 960, currency: 'EUR', entryDate: '2026-12-03', ownMonth: true, costAccountCode: '602', vatAccountCode: '4531', ...over,
        });
        const posted = approved({ journalId: 'j1' });

        it('says how much belongs to the cost, and adds it with the amount on the screen and the account chosen', async () => {
            fetchMock.mockReturnValue(respond(200, { journalId: 'j2' }));
            openBill(posted, { moveTax: true }, ready());
            expect(el('erp-bill-tax-to-cost')).toHaveTextContent(/9\.60 of the VAT on this bill cannot be claimed/);
            await press('erp-bill-move-tax');
            expect(screen.getByRole('dialog')).toHaveTextContent(/9\.60.*account 4531.*3 Dec 2026|9\.60.*account 4531.*03.12.2026/);
            choose('erp-bill-move-tax-account', '601');
            await press('erp-bill-move-tax-form-confirm');
            expect(sent()).toEqual({ url: '/api/t/acme/erp/supplier-bills/b1/tax-to-cost', body: { expectedAmountMinor: 960, costAccount: '601' } });
            expect(mockToast.success).toHaveBeenCalledWith('The VAT is added to the cost.');
            expect(mockRefresh).toHaveBeenCalled();
        });

        it('says that the bill\'s month is closed, and offers nothing to who may only read', async () => {
            const { unmount } = openBill(posted, { moveTax: true }, ready({ ownMonth: false, entryDate: '2027-01-01' }));
            await press('erp-bill-move-tax');
            expect(screen.getByRole('dialog')).toHaveTextContent(/own month is closed/);
            unmount();
            openBill(posted, {}, ready());
            expect(el('erp-bill-tax-to-cost')).toBeInTheDocument();
            expect(el('erp-bill-move-tax')).toBeNull();
        });

        it('reads the page again when the amount changed meanwhile, and words any other refusal', async () => {
            fetchMock.mockReturnValueOnce(refuse('ERP_ACCOUNT_NOT_POSTABLE')).mockReturnValueOnce(refuse('ERP_TAX_TO_COST_CHANGED'));
            openBill(posted, { moveTax: true }, ready());
            await press('erp-bill-move-tax');
            await press('erp-bill-move-tax-form-confirm');
            expect(el('erp-bill-move-tax-form-error').textContent).not.toMatch(/ERP_|Raw server/);
            expect(mockRefresh).not.toHaveBeenCalled();
            await press('erp-bill-move-tax-form-confirm');
            expect(mockRefresh).toHaveBeenCalled();
            expect(el('erp-bill-move-tax-form')).toBeNull();
        });

        it('links the entry once it is made, and says what stands in the way', () => {
            const made = { journalId: 'j2', amountMinor: 960, currency: 'EUR' };
            const { unmount } = openBill(posted, {}, { state: 'MOVED', ...made });
            expect(el('erp-bill-tax-journal')).toHaveAttribute('href', '/t/acme/erp/journals/j2');
            expect(el('erp-bill-tax-journal')).toHaveTextContent(/9\.60/);
            expect(el('erp-bill-tax-to-cost')).toBeNull();
            unmount();
            for (const [tax, said] of [
                [{ state: 'SHARE_MISSING' }, /year’s share of partial credit/], [{ state: 'NO_OPEN_MONTH' }, /Open the next month/],
                [{ state: 'WAITS_FOR_SECOND_PERSON', ...made }, /second person has to post it/], [{ state: 'MOVED_OTHERWISE', ...made }, /9\.60.*Reverse that entry/],
                [{ state: 'KEPT_BY_ASSET', ...made }, /9\.60.*cannot be reversed while the asset carries it/],
            ] as Array<[BillTaxToCost, RegExp]>) {
                const shown = openBill(posted, {}, tax);
                expect(el('erp-bill-tax-to-cost')).toHaveTextContent(said);
                shown.unmount();
            }
            openBill(posted, {}, { state: 'UNDECIDED' });
            expect(el('erp-bill-tax-to-cost')).toBeNull();
        });
    });

    it('issues the protocol of a bill from abroad, its figures shown first', async () => {
        fetchMock.mockReturnValue(respond(201, { id: 'p1' }));
        openBill(fromAbroad(), { protocol: true });
        await press('erp-bill-protocol-issue');
        expect(el('erp-protocol-figures')).toHaveTextContent(/80\.00/);
        expect(el('erp-protocol-figures')).toHaveTextContent(/16\.00/);
        await press('erp-protocol-form-confirm');
        expect(fetchMock).not.toHaveBeenCalled();
        type('erp-protocol-supply', 'Cloud hosting');
        choose('erp-protocol-day', '2026-12-10');
        await press('erp-protocol-form-confirm');
        expect(sent()).toEqual({
            url: '/api/t/acme/erp/protocols',
            body: {
                commandId: expect.any(String), billId: 'b1', groundCode: expect.any(String), supplyLabel: 'Cloud hosting', taxPointDay: '2026-12-03', protocolDay: '2026-12-10',
            },
        });
    });

    it('shows an issued protocol with both PDFs, and voids it with a reason', async () => {
        fetchMock.mockReturnValue(respond(200, { id: 'p1' }));
        mockSwrStore.set(protocolPath('p1'), { ...protocolOf(), can: { void: true } });
        openBill(fromAbroad({ needsProtocol: false, protocol: { id: 'p1', documentNumber: '0000000015', protocolDay: '2026-12-10', taxPointDay: '2026-12-03' } }));
        expect(el('erp-bill-protocol-issue')).toBeNull();
        expect(el('erp-protocol-facts')).toHaveTextContent('0000000015');
        expect(el('erp-protocol-pdf-bg')).toHaveAttribute('href', '/api/t/acme/erp/protocols/p1/pdf?lang=bg');
        await press('erp-protocol-void');
        choose('erp-protocol-void-code', 'ISSUED_IN_ERROR');
        await press('erp-protocol-void-form-confirm');
        expect(sent()).toEqual({ url: '/api/t/acme/erp/protocols/p1/void', body: { expectedVersion: 1, voidCode: 'ISSUED_IN_ERROR' } });
    });
});

describe('the list of protocols', () => {
    const props = { books: [{ id: 'k1', label: 'Main' }], defaultBookId: 'k1', initialPath: protocolListPath({ bookId: 'k1' }), initialFilters: {} };

    it('opens a protocol beside the list, with a way to its bill and no voiding where none is offered', async () => {
        mockSwrStore.set(protocolPath('p1'), { ...protocolOf(), can: { void: false } });
        render(<ProtocolsClient {...props} initial={{ items: [protocolOf()], nextCursor: null }} />);
        await act(async () => { fireEvent.click(screen.getByText('0000000015')); });
        expect(el('erp-protocol-facts')).toHaveTextContent('Cloud hosting');
        expect(el('erp-protocol-bill')).toHaveAttribute('href', '/t/acme/erp/bills/b1');
        expect(el('erp-protocol-void')).toBeNull();
    });

    it('says when there are none', () => {
        render(<ProtocolsClient {...props} initial={{ items: [], nextCursor: null }} />);
        expect(screen.getByText('No protocols yet')).toBeInTheDocument();
    });
});
