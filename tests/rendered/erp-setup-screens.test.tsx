/**
 * The books' set-up screen (Inflect Business), rendered.
 *
 *   1. A new company sees nine steps, of which only the first can be done.
 *   2. Each form sends exactly what its route takes, and a refusal points at
 *      the field and keeps what was typed.
 *   3. The person who prepared something is told who has to approve it, and
 *      the second person gets the two answers.
 *   4. Whoever may not do a step still sees it, with who does it.
 *   5. No form for the hand-off to НАП asks for a secret, and the code of the
 *      record is shown once.
 */
import * as React from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';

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

jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), back: jest.fn(), forward: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/erp/books',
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

jest.mock('@/components/ui/user-combobox', () => ({
    ...jest.requireActual('@/components/ui/user-combobox'),
    useTenantMembers: () => ({ data: [{ id: 'u-ana', name: 'Ana Ivanova', email: 'ana@example.test' }] }),
}));

import { SetupClient } from '@/app/t/[tenantSlug]/(app)/erp/books/SetupClient';
import { bookPath, NAP_AUTHORITIES_PATH, routesPath, type SetupCan, type SetupFacts } from '@/lib/erp/setup-ui';

const EIK = '123456786';
const HASH = 'a'.repeat(64);
const ALL: SetupCan = { manage: true, approve: true, file: true };
const NONE: SetupCan = { manage: false, approve: false, file: false };
const EMPTY: SetupFacts = { book: null, routing: null, accounts: null, company: null, opening: null, authorities: [], rules: null };

const policy = (over: Record<string, unknown> = {}) => ({
    id: 'p1', revision: 1, effectiveFrom: '2027-01-01', vatStatus: 'REGISTERED', status: 'DRAFT', canDecide: false, contentHash: HASH, draftedByUserId: 'u-ana', rejectionCode: null,
    documentSeries: [{ documentKind: 'INVOICE', prefix: '', nextNumber: 42 }, { documentKind: 'PROTOCOL', prefix: '', nextNumber: 1 }], ...over,
});
const bookOf = (over: Record<string, unknown> = {}) => ({
    id: 'b1', code: 'BG01', entityLabel: 'Example EOOD', taxpayerId: EIK, vatNumber: `BG${EIK}`, status: 'OPEN', timeZone: 'Europe/Sofia', version: 1,
    periods: [{ id: 'm1', periodCode: '2027-01', status: 'OPEN', version: 1 }], policies: [], ...over,
});
const ACCOUNTS = { items: [{ code: '101', label: 'Capital', controlKind: 'NONE' }, { code: '411', label: 'Customers', controlKind: 'RECEIVABLE' }, { code: '503', label: 'Bank', controlKind: 'NONE' }], truncated: false };
const authority = (over: Record<string, unknown> = {}) => ({
    id: 'n1', taxpayerId: EIK, representativeRef: 'Ledger House', services: ['VAT_RETURN'], validFrom: '2027-01-01', validTo: '2027-12-31', state: 'REQUESTED', canActivate: true, credentialKind: null, remindersDue: [],
    requestedByUserId: 'u-ana', lastCheckedAt: null, lastCheckOutcome: null, version: 3, ...over,
});

function respond(status: number, body: unknown) {
    return Promise.resolve({ ok: status < 400, status, json: () => Promise.resolve(body), text: () => Promise.resolve(JSON.stringify(body)) } as Response);
}
const refused = (status: number, reason: string, details: Record<string, unknown> = {}) =>
    respond(status, { error: { code: 'CONFLICT', message: 'The server says so.', details: { reason, ...details } } });

let fetchMock: jest.Mock;
beforeEach(() => {
    mockSwrStore.clear();
    mockMutate.mockClear();
    mockToast.success.mockClear();
    mockToast.error.mockClear();
    fetchMock = jest.fn();
    global.fetch = fetchMock as unknown as typeof fetch;
});
afterEach(cleanup);

const sent = (call = 0) => ({
    url: String(fetchMock.mock.calls[call][0]),
    body: JSON.parse(String((fetchMock.mock.calls[call][1] as RequestInit).body)) as Record<string, unknown>,
});
const el = (id: string) => document.getElementById(id) as HTMLElement;
const press = async (id: string) => { await act(async () => { fireEvent.click(el(id)); }); };
const type = (id: string, value: string) => fireEvent.change(el(id), { target: { value } });
const choose = (testId: string, value: string) => fireEvent.change(screen.getByTestId(testId), { target: { value } });
const step = (key: string) => within(screen.getByTestId(`erp-setup-${key}`));

function show(over: Partial<Record<keyof SetupFacts, unknown>> = {}, can: SetupCan = ALL) {
    const facts = { ...EMPTY, book: bookOf(), routing: { routes: [] }, accounts: { items: [], truncated: false }, company: { can: true, details: null }, opening: { items: [] }, ...over } as unknown as SetupFacts;
    const book = facts.book;
    render(<SetupClient books={book ? [book as never] : []} initialBookId={book?.id ?? null} today="2026-12-31" serverFilters={{}} initial={facts} can={can} />);
}

describe('a workspace with no company yet', () => {
    it('shows every step, and only the first can be done', () => {
        show({ book: null });
        expect(screen.getAllByRole('heading', { level: 2 })).toHaveLength(9);
        expect(screen.getByTestId('erp-setup-books')).toHaveAttribute('aria-current', 'step');
        expect(step('books').getByText('Next')).toBeInTheDocument();
        expect(el('erp-setup-books-act')).toHaveTextContent('Add your company');
        expect(el('erp-setup-months-act')).toBeNull();
        expect(el('erp-setup-months-blocked')).toHaveTextContent('Add the company first.');
        expect(el('erp-setup-add-company')).toBeNull();
    });

    it('adds the company with the number typed once, points at a wrong field and shows the code only when it is taken', async () => {
        show({ book: null });
        await press('erp-setup-books-act');
        type('erp-setup-book-name', 'Example EOOD');
        type('erp-setup-book-eik', '12');
        await press('erp-setup-book-confirm');
        expect(fetchMock).not.toHaveBeenCalled();
        expect(screen.getByText('The company number has 9 digits, or 13 for a branch.')).toBeInTheDocument();

        type('erp-setup-book-eik', EIK);
        expect(el('erp-setup-book-vat')).toHaveValue(`BG${EIK}`);
        expect(el('erp-setup-book-code')).toBeNull();
        fetchMock.mockReturnValueOnce(refused(409, 'ERP_BOOK_CODE_TAKEN')).mockReturnValueOnce(respond(201, { id: 'b1', entityLabel: 'Example EOOD' }));
        await press('erp-setup-book-confirm');
        expect(sent()).toEqual({ url: '/api/t/acme/erp/books', body: { code: 'BG01', entityLabel: 'Example EOOD', taxpayerId: EIK, vatNumber: `BG${EIK}`, openingPeriod: '2027-01' } });
        expect(el('erp-setup-book-error')).toHaveTextContent('Another company already uses this short code.');
        type('erp-setup-book-code', 'EX1');
        await press('erp-setup-book-confirm');
        expect(sent(1).body.code).toBe('EX1');
        expect(mockToast.success).toHaveBeenCalledWith('Example EOOD is added.');
    });
});

describe('VAT and numbering', () => {
    it('sends the two numbers, and says at the field when one is missing', async () => {
        show();
        await press('erp-setup-policy-act');
        type('erp-setup-policy-protocol', '1');
        await press('erp-setup-policy-form-confirm');
        expect(fetchMock).not.toHaveBeenCalled();
        expect(screen.getByText('Enter the number of the next invoice, digits only.')).toBeInTheDocument();
        type('erp-setup-policy-invoice', '42');
        expect(screen.getByText('It will read 0000000042.')).toBeInTheDocument();
        fetchMock.mockReturnValueOnce(respond(201, {}));
        await press('erp-setup-policy-form-confirm');
        expect(sent()).toEqual({
            url: '/api/t/acme/erp/books/b1/policies',
            body: {
                effectiveFrom: '2027-01-01', vatStatus: 'REGISTERED',
                documentSeries: [{ documentKind: 'INVOICE', prefix: '', nextNumber: 42 }, { documentKind: 'PROTOCOL', prefix: '', nextNumber: 1 }],
            },
        });
        expect(el('erp-setup-policy-form')).toBeNull();
        expect(mockMutate).toHaveBeenCalledWith(bookPath('b1'));
    });

    it('tells whoever prepared it that somebody else approves, and offers them no approval', () => {
        show({ book: bookOf({ policies: [policy()] }) });
        expect(el('erp-setup-policy-waiting')).toHaveTextContent('You prepared this, so somebody else who approves in Accounting has to approve it.');
        expect(el('erp-setup-policy-act')).toHaveTextContent('Prepare it again');
        expect(el('erp-setup-policy-reject')).toBeNull();
        expect(step('policy').getByText('Waiting for a second person')).toBeInTheDocument();
    });

    it('gives the second person both answers, over exactly what was read', async () => {
        show({ book: bookOf({ policies: [policy({ canDecide: true })] }) });
        expect(el('erp-setup-policy-waiting')).toHaveTextContent('Prepared by Ana Ivanova.');
        await press('erp-setup-policy-act');
        fetchMock.mockReturnValueOnce(refused(409, 'ERP_POLICY_HASH_MISMATCH'));
        await press('erp-setup-policy-decision-confirm');
        expect(sent()).toEqual({ url: '/api/t/acme/erp/policies/p1/decision', body: { decision: 'APPROVE', contentHash: HASH } });
        expect(el('erp-setup-policy-decision-error')).toHaveTextContent('It changed after you opened it.');
        cleanup();

        show({ book: bookOf({ policies: [policy({ canDecide: true })] }) });
        await press('erp-setup-policy-reject');
        choose('erp-setup-policy-code', 'WRONG_DATE');
        fetchMock.mockReturnValueOnce(respond(200, {}));
        await press('erp-setup-policy-decision-confirm');
        expect(sent(1).body).toEqual({ decision: 'REJECT', contentHash: HASH, rejectionCode: 'WRONG_DATE' });
    });

    it('says why it was sent back', () => {
        show({ book: bookOf({ policies: [policy({ status: 'REJECTED', rejectionCode: 'WRONG_SERIES' })] }) });
        expect(el('erp-setup-policy-rejected')).toHaveTextContent('The numbers are wrong.');
        expect(screen.getByTestId('erp-setup-policy')).toHaveAttribute('aria-current', 'step');
    });
});

describe('months, accounts and who issues the invoices', () => {
    it('opens the next month', async () => {
        show();
        expect(el('erp-setup-months-act')).toHaveTextContent('Open February 2027');
        await press('erp-setup-months-act');
        fetchMock.mockReturnValueOnce(respond(201, {}));
        await press('erp-setup-month-confirm');
        expect(sent()).toEqual({ url: '/api/t/acme/erp/books/b1/periods', body: { periodCode: '2027-02' } });
    });

    it('adds the usual accounts to an empty chart, and links to them once there are some', async () => {
        show();
        await press('erp-setup-chart-act');
        fetchMock.mockReturnValueOnce(respond(201, { created: 23, kept: 0 }));
        await press('erp-setup-chart-form-confirm');
        expect(sent().url).toBe('/api/t/acme/erp/books/b1/starter-chart');
        expect(mockToast.success).toHaveBeenCalledWith('Accounts added: 23.');
        cleanup();
        show({ accounts: ACCOUNTS });
        expect(el('erp-setup-chart-count')).toHaveTextContent('Accounts in the chart: 3');
        expect(el('erp-setup-chart-act')).toHaveAttribute('href', '/t/acme/erp/ledger?book=b1');
    });

    it('names the first day invoices are issued here, and says when that day will not do', async () => {
        show();
        await press('erp-setup-route-act');
        fetchMock.mockReturnValueOnce(refused(409, 'ERP_ROUTE_BEHIND_BOUND_SOURCES')).mockReturnValueOnce(respond(201, {}));
        await press('erp-setup-route-form-confirm');
        expect(sent()).toEqual({ url: `/api/t/acme${routesPath('b1')}`, body: { issuer: 'NATIVE_ERP', effectiveFrom: '2027-01-01' } });
        expect(el('erp-setup-route-form-error')).toHaveTextContent('Choose a later day.');
        choose('erp-setup-route-from', '2027-02-01');
        await press('erp-setup-route-form-confirm');
        expect(sent(1).body.effectiveFrom).toBe('2027-02-01');
    });
});

describe('the company’s details', () => {
    it('opens the form they are kept in, and shows what is recorded', async () => {
        show({ company: { can: true, details: null, book: { id: 'b1', entityLabel: 'Example EOOD', taxpayerId: EIK, vatNumber: `BG${EIK}` } } });
        expect(el('erp-setup-company-act')).toHaveTextContent('Enter the details');
        cleanup();
        const profile = {
            companyName: 'Example EOOD', ibans: [], contact: { firstName: 'Ana', lastName: 'Ivanova', telephone: '+359 2 000 000', email: null },
            address: { street: 'Vitosha', number: '1', detail: null, building: null, city: 'Sofia', postalCode: '1000', country: 'BG', region: null },
        };
        show({ company: { can: true, details: { revision: 1, profile } } });
        expect(el('erp-setup-company-facts')).toHaveTextContent('Vitosha');
        expect(el('erp-setup-company-facts')).toHaveTextContent('No bank account, so customers do not see where to pay');
    });
});

describe('the opening balances', () => {
    it('can wait, and go out only once they agree', async () => {
        show({ accounts: ACCOUNTS });
        expect(step('opening').getByText('Can wait')).toBeInTheDocument();
        await press('erp-setup-opening-act');
        choose('erp-setup-opening-account-0', '503');
        type('erp-setup-opening-amount-0', '1 000,50');
        choose('erp-setup-opening-account-1', '101');
        type('erp-setup-opening-amount-1', '1000');
        expect(el('erp-setup-opening-totals')).toHaveTextContent('They must be equal.');
        await press('erp-setup-opening-form-confirm');
        expect(fetchMock).not.toHaveBeenCalled();
        expect(el('erp-setup-opening-form-error')).toHaveTextContent('Debit and credit must be equal.');
        type('erp-setup-opening-amount-1', '1000.50');
        expect(el('erp-setup-opening-totals')).toHaveTextContent('They agree.');
        fetchMock.mockReturnValueOnce(refused(409, 'ERP_PERIOD_NOT_OPEN')).mockReturnValueOnce(respond(201, {}));
        await press('erp-setup-opening-form-confirm');
        expect(sent()).toEqual({
            url: '/api/t/acme/erp/books/b1/opening',
            body: { entryDate: '2027-01-01', lines: [{ accountCode: '503', side: 'DEBIT', amount: '1000.50' }, { accountCode: '101', side: 'CREDIT', amount: '1000.50' }] },
        });
        expect(screen.getByText('Choose a day in an open month.')).toBeInTheDocument();
        expect(el('erp-setup-opening-amount-0')).toHaveValue('1 000,50');
    });

    it('need the chart first, and link to the entry that waits', () => {
        show();
        expect(el('erp-setup-opening-blocked')).toHaveTextContent('Add the chart of accounts first.');
        cleanup();
        show({ accounts: ACCOUNTS, opening: { items: [{ id: 'j1', status: 'DRAFT', entryDate: '2027-01-01' }] } });
        expect(el('erp-setup-opening-act')).toHaveAttribute('href', '/t/acme/erp/journals/j1');
        expect(el('erp-setup-opening-now')).toHaveTextContent('Another person has to check and post them.');
    });
});

describe('who files with НАП', () => {
    it('takes names only, warns against secrets, and shows the code once', async () => {
        show();
        await press('erp-setup-authority-act');
        expect(screen.getByText(/Never enter a password, a PIN or the signature itself here/)).toBeInTheDocument();
        expect(document.querySelectorAll('input[type="password"]')).toHaveLength(0);
        type('erp-setup-nap-who', 'Ledger House');
        type('erp-setup-nap-proof', 'No 12 of 03.01.2027');
        type('erp-setup-nap-kept', 'office-safe');
        // What the representative signs with is asked for, never guessed.
        await press('erp-setup-nap-confirm');
        expect(fetchMock).not.toHaveBeenCalled();
        choose('erp-setup-nap-credential', 'KEP');
        fetchMock.mockReturnValueOnce(refused(400, 'ERP_FIELD_INVALID', { field: 'delegationEvidenceRef' })).mockReturnValueOnce(respond(201, { authority: authority(), activationCode: 'QX7-TEST' }));
        await press('erp-setup-nap-confirm');
        expect(sent()).toEqual({
            url: `/api/t/acme${NAP_AUTHORITIES_PATH}`,
            body: {
                taxpayerId: EIK, representativeRef: 'Ledger House', services: ['VAT_RETURN', 'VIES_RETURN'], credentialKind: 'KEP', secretRef: 'vault://kep/office-safe',
                delegationEvidenceRef: 'No 12 of 03.01.2027', validFrom: '2026-12-31', validTo: '2027-12-31',
            },
        });
        expect(screen.getByText(/Enter the document’s number and date/)).toBeInTheDocument();
        await press('erp-setup-nap-confirm');
        expect(el('erp-setup-nap-code')).toHaveTextContent('QX7-TEST');
        await press('erp-setup-nap-confirm');
        expect(el('erp-setup-nap')).toBeNull();
        expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it('lets a second person confirm it with the code, and tells the first one who has to', async () => {
        show({ authorities: [authority({ canActivate: false })] });
        expect(screen.getByTestId('erp-setup-nap-row')).toHaveTextContent('Somebody else has to confirm it with the code you were shown.');
        expect(el('erp-setup-nap-activate-n1')).toBeNull();
        cleanup();
        show({ authorities: [authority()] });
        await press('erp-setup-authority-act');
        type('erp-setup-nap-activate-code', ' QX7-TEST ');
        fetchMock.mockReturnValueOnce(refused(409, 'ERP_NAP_ACTIVATION_CODE_INVALID'));
        await press('erp-setup-nap-activate-confirm');
        expect(sent()).toEqual({ url: `/api/t/acme${NAP_AUTHORITIES_PATH}/n1/activate`, body: { activationCode: 'QX7-TEST', expectedVersion: 3 } });
        expect(el('erp-setup-nap-activate-error')).toHaveTextContent('The code is wrong or older than 24 hours.');
    });

    it('records a check and ends the record', async () => {
        show({ authorities: [authority({ state: 'ACTIVE' })] });
        await press('erp-setup-nap-check-n1');
        choose('erp-setup-nap-outcome', 'MISMATCH');
        fetchMock.mockReturnValueOnce(respond(200, {})).mockReturnValueOnce(refused(409, 'ERP_STALE_VERSION'));
        await press('erp-setup-nap-check-confirm');
        expect(sent()).toEqual({ url: `/api/t/acme${NAP_AUTHORITIES_PATH}/n1/check`, body: { outcome: 'MISMATCH' } });
        await press('erp-setup-nap-revoke-n1');
        await press('erp-setup-nap-revoke-confirm');
        expect(sent(1)).toEqual({ url: `/api/t/acme${NAP_AUTHORITIES_PATH}/n1/revoke`, body: { revocationCode: 'MANDATE_ENDED', expectedVersion: 3 } });
        // It moved meanwhile: the window closes, the page reads again, and the person looks first.
        expect(el('erp-setup-nap-revoke')).toBeNull();
        expect(mockToast.error).toHaveBeenCalledWith('Somebody changed it meanwhile. Look at it again, then repeat the change.');
    });
});

describe('somebody who only reads', () => {
    it('sees every step and who does it, and is offered nothing to change', () => {
        show({ book: bookOf({ policies: [policy({ canDecide: true })] }), authorities: [authority()], rules: { approved: false } }, NONE);
        for (const key of ['months', 'policy', 'chart', 'route', 'company', 'opening', 'authority']) expect(el(`erp-setup-${key}-act`)).toBeNull();
        expect(el('erp-setup-route-blocked')).toHaveTextContent('Somebody who approves in Accounting does this.');
        expect(el('erp-setup-authority-blocked')).toHaveTextContent('Somebody who prepares the tax filings does this.');
        expect(el('erp-setup-nap-revoke-n1')).toBeNull();
        expect(el('erp-setup-add-company')).toBeNull();
        // Reading the rules is for everybody.
        expect(el('erp-setup-rules-act')).toHaveAttribute('href', '/t/acme/erp/tax?view=setup&book=b1&period=2027-01');
        expect(el('erp-setup-rules-now')).toHaveTextContent('Not checked yet for January 2027.');
    });

    it('is shown neither a step nor a verdict while something is still being read', () => {
        show({ routing: null, accounts: null, opening: null });
        expect(el('erp-setup-loading')).toBeInTheDocument();
        expect(el('erp-setup-chart')).toBeNull();
    });

    it('may only read an archived company', () => {
        show({ book: bookOf({ status: 'ARCHIVED' }) });
        expect(screen.getByText(/books are archived/)).toBeInTheDocument();
        expect(el('erp-setup-months-act')).toBeNull();
        expect(el('erp-setup-add-company')).toHaveTextContent(/^Company$/);
    });
});
