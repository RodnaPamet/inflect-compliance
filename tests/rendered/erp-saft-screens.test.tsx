/**
 * The SAF-T page (Inflect Business P19), rendered over one book.
 *
 *   1. What a period still lacks is listed with the place where it is set,
 *      and no file is offered until nothing is missing.
 *   2. The company's and a counterparty's details are checked before they are
 *      sent, and name the version on screen.
 *   3. A suggestion is applied by a person, and only the ones they left ticked.
 *   4. A reader sees everything and is offered no change.
 *   5. A stored file shows each of its totals beside the books' own.
 *   6. Details that no longer read are entered again, at their own version.
 *   7. Every code the server can answer has words in both languages.
 */
import * as React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';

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
            if (typeof v !== 'string' && ns.startsWith('modules.erp.')) throw new Error(`No words for ${ns}.${key}`);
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
    usePathname: () => '/t/acme/erp/filings/saft',
    useSearchParams: () => new URLSearchParams(window.location.search),
}));

jest.mock('@/lib/tenant-context-provider', () => {
    const context = { tenantSlug: 'acme', userId: 'u-me' };
    const apiUrl = (path: string) => `/api/t/acme${path}`;
    return {
        ...jest.requireActual('@/lib/tenant-context-provider'),
        useTenantContext: () => context,
        useTenantHref: () => (path: string) => `/t/acme${path}`,
        useTenantApiUrl: () => apiUrl,
    };
});

const mockToast = { success: jest.fn(), error: jest.fn(), info: jest.fn(), warning: jest.fn(), message: jest.fn(), dismiss: jest.fn() };
jest.mock('@/components/ui/hooks', () => ({
    ...jest.requireActual('@/components/ui/hooks'),
    useToast: () => mockToast,
}));

const mockSwrStore = new Map<string, unknown>();
const mockMutate = jest.fn(() => Promise.resolve());
jest.mock('@/lib/hooks/use-tenant-swr', () => ({
    useTenantSWR: (path: string | null, options?: { fallbackData?: unknown }) => ({
        data: path && mockSwrStore.has(path) ? mockSwrStore.get(path) : options?.fallbackData,
        error: undefined,
        isLoading: false,
        isValidating: false,
        mutate: mockMutate,
    }),
}));

jest.mock('@/components/ui/combobox', () => ({
    Combobox: ({
        id,
        options,
        selected,
        setSelected,
    }: {
        id: string;
        options?: Array<{ value: string; label: string }>;
        selected: { value: string } | null;
        setSelected: (o: { value: string; label: string } | null) => void;
    }) => (
        <select data-testid={id} value={selected?.value ?? '__none'} onChange={(e) => setSelected((options ?? []).find((o) => o.value === e.target.value) ?? null)}>
            <option value="__none">—</option>
            {(options ?? []).map((o) => (
                <option key={o.value} value={o.value}>
                    {o.label}
                </option>
            ))}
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

import { SaftClient } from '@/app/t/[tenantSlug]/(app)/erp/filings/saft/SaftClient';
import { SaftPacketContent } from '@/app/t/[tenantSlug]/(app)/erp/filings/saft/SaftPacketContent';
import { filingPacketsPath } from '@/lib/erp/filing/filing-ui';
import { SAFT_ACCOUNTING_BASES, SAFT_GROUP_POSITIONS, SAFT_IDENTIFIER_KINDS } from '@/lib/erp/saft/contract';
import { SAFT_MAPPING_KINDS, SAFT_VAT_KEYS } from '@/lib/erp/saft/mappings';
import { SAFT_RULES } from '@/lib/erp/saft/rules';
import { SAFT_WARNING_CODES } from '@/lib/erp/saft/warnings';
import {
    defaultSaftPeriod,
    identifierKindsFor,
    SAFT_COUNTS,
    SAFT_FIELDS,
    SAFT_GAP_GOAL,
    SAFT_KINDS_UI,
    SAFT_REFUSALS,
    SAFT_STARTS,
    SAFT_SUGGESTION_REASONS,
    SAFT_TIES,
    SAFT_VAT_CODES,
    countryOptions,
    saftMappingsPath,
    saftPartiesPath,
    saftPartyPath,
    saftPeriods,
    saftPlaceOf,
    saftProfilePath,
    saftReadinessPath,
    vatKeyParts,
    type SaftView,
} from '@/lib/erp/saft/saft-ui';

const BOOK = { id: 'b1', code: 'MAIN', entityLabel: 'Проба ЕООД' };
const PERIODS = ['2026', '2026-02', '2026-01'];
const API = '/api/t/acme/erp/filings/saft';

const profile = {
    companyName: 'Проба ЕООД',
    address: { street: 'Витоша', number: '1', detail: null, building: null, city: 'София', postalCode: '1000', region: null, country: 'BG' },
    contact: { firstName: 'Ана', lastName: 'Пробна', telephone: '+35921234567', email: 'ana@example.com' },
    ibans: ['BG80BNBG96611020345678'],
    groupPosition: 5,
    parents: [],
    accountingBasis: 'A',
};
const profileWire = (over: Record<string, unknown> = {}) => ({
    book: { id: 'b1', taxpayerId: '175074752', vatNumber: 'BG175074752', entityLabel: 'Проба ЕООД' },
    details: { revision: 2, savedAt: '2026-03-01T08:00:00.000Z', profile },
    can: { edit: true },
    ...over,
});
const codeRow = (sourceKey: string, over: Record<string, unknown> = {}) => ({
    sourceKey, label: `Account ${sourceKey}`, targetCode: null, targetName: null, detail: null, revision: 0,
    suggestion: { targetCode: sourceKey, targetName: `Agency ${sourceKey}`, detail: null, reason: 'SAME_CODE' }, ...over,
});

const mockFetch = jest.fn();
const answer = (status: number, body: unknown) =>
    ({ ok: status < 400, status, headers: { get: () => 'application/json' }, json: async () => body, text: async () => JSON.stringify(body) }) as unknown as Response;
const sent = (i = 0) => ({ url: mockFetch.mock.calls[i][0] as string, method: (mockFetch.mock.calls[i][1] as RequestInit).method, body: JSON.parse((mockFetch.mock.calls[i][1] as RequestInit).body as string) as Record<string, unknown> });

beforeEach(() => {
    mockSwrStore.clear();
    mockMutate.mockClear();
    mockFetch.mockReset();
    Object.values(mockToast).forEach((f) => f.mockClear());
    global.fetch = mockFetch as unknown as typeof fetch;
    window.history.replaceState(null, '', '/t/acme/erp/filings/saft');
    mockSwrStore.set(filingPacketsPath('b1', 'SAF_T', '2026-02'), { rows: [], can: { prepare: true } });
});

function renderPage(view: SaftView = 'file', over: Record<string, unknown> = {}) {
    return render(
        <SaftClient
            tenantSlug="acme"
            books={[BOOK]}
            initialBookId="b1"
            initialPeriods={PERIODS}
            today="2026-03-10"
            initialPlace={{ view, party: 'CUSTOMER', kind: 'ACCOUNT' }}
            serverFilters={{}}
            {...over}
        />,
    );
}
const ready = (gaps: unknown[], complete = true, warnings: unknown[] = []) =>
    mockSwrStore.set(saftReadinessPath('b1', '2026-02'), { bookId: 'b1', periodLabel: '2026-02', period: null, locked: true, gaps, warnings, ready: complete && gaps.length === 0, complete });

describe('the file of a period', () => {
    it('lists what is missing with where it is set, and offers no file', () => {
        ready([
            { code: 'PERIOD_NOT_LOCKED', count: 1, subjects: [] },
            { code: 'ACCOUNT_UNMAPPED', count: 14, subjects: Array.from({ length: 14 }, (_, i) => `41${i}`) },
            { code: 'CUSTOMER_DETAILS_MISSING', count: 2, subjects: ['cmsecretrecordid000000001'] },
        ]);
        renderPage();
        expect(screen.getByRole('link', { name: 'Open the month close' })).toHaveAttribute('href', '/t/acme/erp/close');
        const accounts = screen.getByTestId('erp-saft-gap-ACCOUNT_UNMAPPED');
        expect(accounts).toHaveTextContent('14 in all');
        expect(accounts).toHaveTextContent('and 2 more');
        // A record known only by its id is counted, never printed.
        expect(screen.queryByText(/cmsecretrecordid/)).toBeNull();
        expect(document.getElementById('erp-packet-prepare')).toBeNull();
        expect(screen.getByText('The file can be prepared once everything listed as missing is set.')).toBeInTheDocument();
    });

    it('opens the list a missing thing belongs to and says so in the URL', () => {
        ready([{ code: 'SUPPLIER_DETAILS_MISSING', count: 1, subjects: [] }]);
        mockSwrStore.set(saftPartiesPath('b1', 'SUPPLIER'), { items: [{ partyId: 's1', legalName: 'Доставчик ООД', countryCode: 'BG', complete: false, revision: 0 }], nextCursor: null, can: { edit: true } });
        renderPage();
        fireEvent.click(screen.getByRole('button', { name: 'Open suppliers' }));
        expect(screen.getAllByText('Доставчик ООД').length).toBeGreaterThan(0);
        expect(window.location.search).toBe('?view=parties&party=SUPPLIER');
    });

    it('offers the file once nothing is missing', () => {
        ready([]);
        renderPage();
        expect(document.getElementById('erp-packet-prepare')).toBeEnabled();
        expect(screen.getByText(/Nothing is missing/)).toBeInTheDocument();
    });

    it('says what is worth a look without holding the file back, and prints no record’s id', () => {
        ready([], true, [{ code: 'DOCUMENT_REVERSED', count: 2, subjects: ['cmsecretrecordid000000002'] }]);
        renderPage();
        expect(screen.getByTestId('erp-saft-warning-DOCUMENT_REVERSED')).toHaveTextContent('Documents whose entry was reversed');
        expect(screen.getByTestId('erp-saft-warning-DOCUMENT_REVERSED')).toHaveTextContent('2 in all');
        expect(screen.queryByText(/cmsecretrecordid/)).toBeNull();
        expect(document.getElementById('erp-packet-prepare')).toBeEnabled();
    });

    it('never says nothing is missing when it did not read everything', () => {
        ready([], false);
        renderPage();
        expect(screen.queryByText(/^Nothing is missing/)).toBeNull();
        expect(screen.getByText(/Nothing missing was found so far/)).toBeInTheDocument();
    });

    it('offers no file while what is missing is still being read', () => {
        renderPage();
        expect(document.getElementById('erp-packet-prepare')).toBeNull();
        expect(screen.getByText('Checking what is still missing.')).toBeInTheDocument();
    });

    it('says what the product cannot say yet', () => {
        ready([]);
        renderPage();
        expect(screen.getByText(/has not yet confirmed that its own check/)).toBeInTheDocument();
        expect(screen.getByText(/needs the inventory part of the product/)).toBeInTheDocument();
    });

    it('says what comes first where there is no book, and no month', () => {
        const { unmount } = renderPage('file', { books: [], initialBookId: null, initialPeriods: [] });
        expect(screen.getByText('No books yet')).toBeInTheDocument();
        unmount();
        renderPage('file', { initialPeriods: [] });
        expect(screen.getByText('No months yet')).toBeInTheDocument();
    });
});

describe('the company’s details', () => {
    it('marks the field that is not right and sends nothing', () => {
        mockSwrStore.set(saftProfilePath('b1'), profileWire());
        renderPage('company');
        fireEvent.click(screen.getByRole('button', { name: 'Edit details' }));
        fireEvent.change(document.getElementById('erp-saft-company-form-ibans') as HTMLElement, { target: { value: 'BG00WRONG' } });
        fireEvent.click(screen.getByRole('button', { name: 'Save details' }));
        expect(screen.getByText('One of these is not a valid IBAN. Check each line.')).toBeInTheDocument();
        expect(mockFetch).not.toHaveBeenCalled();
    });

    it('sends the whole statement with the version on screen', async () => {
        mockSwrStore.set(saftProfilePath('b1'), profileWire());
        mockFetch.mockResolvedValue(answer(200, { revision: 3, replayed: false }));
        renderPage('company');
        fireEvent.click(screen.getByRole('button', { name: 'Edit details' }));
        fireEvent.change(document.getElementById('erp-saft-company-form-telephone') as HTMLElement, { target: { value: '+359888123456' } });
        fireEvent.click(screen.getByRole('button', { name: 'Save details' }));
        await waitFor(() => expect(mockToast.success).toHaveBeenCalled());
        expect(sent()).toMatchObject({ url: `${API}/profile`, method: 'PUT', body: { bookId: 'b1', expectedRevision: 2 } });
        expect(sent().body.profile).toMatchObject({ ...profile, contact: { ...profile.contact, telephone: '+359888123456' } });
    });

    it('closes and reads again when somebody else saved meanwhile', async () => {
        mockSwrStore.set(saftProfilePath('b1'), profileWire());
        mockFetch.mockResolvedValue(answer(409, { error: { code: 'CONFLICT', message: 'x', details: { reason: 'ERP_STALE_VERSION', revision: 5 } } }));
        renderPage('company');
        fireEvent.click(screen.getByRole('button', { name: 'Edit details' }));
        fireEvent.click(screen.getByRole('button', { name: 'Save details' }));
        await waitFor(() => expect(mockMutate).toHaveBeenCalled());
        expect(screen.queryByRole('dialog')).toBeNull();
    });

    it('opens details that no longer read, says so, and saves over them at their own version', async () => {
        mockSwrStore.set(saftProfilePath('b1'), profileWire({ details: { revision: 6, savedAt: '2026-03-01T08:00:00.000Z', profile: null } }));
        mockFetch.mockResolvedValue(answer(200, { revision: 7, replayed: false }));
        renderPage('company');
        const note = /The saved details can no longer be used\. Enter them again\./;
        expect(screen.getByText(note)).toBeInTheDocument();
        fireEvent.click(document.getElementById('erp-saft-company-edit') as HTMLElement);
        const dialog = screen.getByRole('dialog');
        expect(within(dialog).getByText(note)).toBeInTheDocument();
        const type = (field: string, value: string) => fireEvent.change(document.getElementById(`erp-saft-company-form-${field}`) as HTMLElement, { target: { value } });
        for (const [field, value] of Object.entries({ 'address-city': 'София', 'address-postalCode': '1000', firstName: 'Ана', lastName: 'Пробна', telephone: '+359888123456', email: 'ana@example.com', ibans: 'BG80BNBG96611020345678' })) type(field, value);
        fireEvent.change(screen.getByTestId('erp-saft-company-form-basis'), { target: { value: 'A' } });
        fireEvent.change(screen.getByTestId('erp-saft-company-form-group-position'), { target: { value: '5' } });
        fireEvent.click(screen.getByRole('button', { name: 'Save details' }));
        await waitFor(() => expect(mockToast.success).toHaveBeenCalled());
        expect(sent()).toMatchObject({ method: 'PUT', body: { expectedRevision: 6 } });
    });

    it('offers a reader no change', () => {
        mockSwrStore.set(saftProfilePath('b1'), profileWire({ details: null, can: { edit: false } }));
        renderPage('company');
        expect(screen.getByText('Somebody who keeps the books has to enter them.')).toBeInTheDocument();
        expect(document.getElementById('erp-saft-company-edit')).toBeNull();
    });
});

describe('customers and suppliers', () => {
    const party = { partyId: 'p1', legalName: 'Иван Пробен', countryCode: 'BG', complete: true, revision: 4 };
    const wire = (over: Record<string, unknown> = {}) => ({
        partyId: 'p1', legalName: 'Иван Пробен', countryCode: 'BG', revision: 4,
        details: { address: profile.address, identifier: { kind: 'PERSON_BG', value: '******1234' }, related: false }, can: { edit: true }, ...over,
    });
    const openParty = () => {
        mockSwrStore.set(saftPartiesPath('b1', 'CUSTOMER'), { items: [party], nextCursor: null, can: { edit: true } });
        renderPage('parties');
        fireEvent.click(screen.getAllByText('Иван Пробен')[0]);
    };

    it('keeps a personal number it shows only by its last digits', async () => {
        mockSwrStore.set(saftPartyPath('b1', 'CUSTOMER', 'p1'), wire());
        mockFetch.mockResolvedValue(answer(200, { revision: 5, replayed: false }));
        openParty();
        fireEvent.click(screen.getByRole('button', { name: 'Save details' }));
        await waitFor(() => expect(mockToast.success).toHaveBeenCalled());
        expect(sent()).toMatchObject({ url: `${API}/parties/p1`, method: 'PUT', body: { bookId: 'b1', partyKind: 'CUSTOMER', expectedRevision: 4 } });
        expect((sent().body.details as { identifier: unknown }).identifier).toEqual({ kind: 'PERSON_BG', value: '******1234' });
    });

    it('checks a number that was typed', () => {
        mockSwrStore.set(saftPartyPath('b1', 'CUSTOMER', 'p1'), wire());
        openParty();
        fireEvent.change(document.getElementById('erp-saft-party-form-value') as HTMLElement, { target: { value: '1234567891' } });
        fireEvent.click(screen.getByRole('button', { name: 'Save details' }));
        expect(screen.getByText('This number is not valid for the chosen kind.')).toBeInTheDocument();
        expect(mockFetch).not.toHaveBeenCalled();
    });

    it('opens a record that no longer reads, says so, and saves over it at its own version', async () => {
        mockSwrStore.set(saftPartyPath('b1', 'CUSTOMER', 'p1'), wire({ revision: 7, details: null }));
        mockFetch.mockResolvedValue(answer(200, { revision: 8, replayed: false }));
        openParty();
        expect(screen.getByText(/What was saved here can no longer be used\. Enter it again\./)).toBeInTheDocument();
        fireEvent.change(document.getElementById('erp-saft-party-form-address-city') as HTMLElement, { target: { value: 'София' } });
        fireEvent.change(document.getElementById('erp-saft-party-form-address-postalCode') as HTMLElement, { target: { value: '1000' } });
        fireEvent.click(screen.getByRole('button', { name: 'Save details' }));
        await waitFor(() => expect(mockToast.success).toHaveBeenCalled());
        expect(sent().body.expectedRevision).toBe(7);
    });

    it('says nothing of the kind where nothing was ever saved', () => {
        mockSwrStore.set(saftPartyPath('b1', 'CUSTOMER', 'p1'), wire({ revision: 0, details: null }));
        openParty();
        expect(screen.queryByText(/can no longer be used/)).toBeNull();
    });

    it('asks the server for the names typed and for those still missing, and never narrows a page itself', async () => {
        window.history.replaceState(null, '', '/t/acme/erp/filings/saft?view=parties&partyState=MISSING&q=%D0%BF%D1%80%D0%BE');
        // The server answers with a row this browser would have dropped by either measure.
        mockSwrStore.set(saftPartiesPath('b1', 'CUSTOMER', { search: 'про', state: 'MISSING' }), { items: [{ ...party, legalName: 'Muster GmbH' }], nextCursor: null, can: { edit: true } });
        renderPage('parties');
        expect((await screen.findAllByText('Muster GmbH')).length).toBeGreaterThan(0);
    });

    it('tells a reader who may fill them in, as the server says', () => {
        mockSwrStore.set(saftPartiesPath('b1', 'CUSTOMER'), { items: [party], nextCursor: null, can: { edit: false } });
        renderPage('parties');
        expect(screen.getByText('Somebody who keeps the books has to enter them.')).toBeInTheDocument();
    });

    it('shows a reader the details without a way to change them', () => {
        mockSwrStore.set(saftPartyPath('b1', 'CUSTOMER', 'p1'), wire({ can: { edit: false } }));
        openParty();
        const dialog = screen.getByRole('dialog');
        expect(within(dialog).getByText(/\*{6}1234/)).toBeInTheDocument();
        expect(within(dialog).queryByRole('button', { name: 'Save details' })).toBeNull();
    });
});

describe('the codes', () => {
    const list = (items: unknown[], edit = true) => mockSwrStore.set(saftMappingsPath('b1', 'ACCOUNT'), { mappingKind: 'ACCOUNT', items, nextCursor: null, can: { edit } });

    it('applies only the suggestions a person left ticked, all in one act', async () => {
        list([codeRow('401'), codeRow('411'), codeRow('501', { targetCode: '501', targetName: 'Каса', suggestion: null, revision: 1 })]);
        mockFetch.mockResolvedValue(answer(200, { changed: 1 }));
        renderPage('codes');
        fireEvent.click(screen.getByRole('button', { name: 'Apply suggestions' }));
        const dialog = screen.getByRole('dialog');
        const boxes = within(dialog).getAllByRole('checkbox');
        expect(boxes).toHaveLength(2);
        fireEvent.click(boxes[1]);
        fireEvent.click(within(dialog).getAllByRole('button').slice(-1)[0]);
        await waitFor(() => expect(mockToast.success).toHaveBeenCalled());
        expect(sent()).toMatchObject({ url: `${API}/mappings`, method: 'PUT' });
        expect(sent().body).toEqual({ bookId: 'b1', mappingKind: 'ACCOUNT', changes: [{ sourceKey: '401', targetCode: '401', detail: null, expectedRevision: 0 }] });
    });

    it('takes a code away only after saying what that means', async () => {
        list([codeRow('501', { targetCode: '501', targetName: 'Каса', suggestion: null, revision: 3 })]);
        mockFetch.mockResolvedValue(answer(200, { changed: 1 }));
        renderPage('codes');
        fireEvent.click(screen.getAllByText('Account 501')[0]);
        await screen.findByTestId('erp-saft-code-form-target');
        fireEvent.click(screen.getByRole('button', { name: 'Clear the code' }));
        expect(screen.getByText(/Saving now takes the code away/)).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Save code' }));
        await waitFor(() => expect(mockToast.success).toHaveBeenCalled());
        expect(sent().body.changes).toEqual([{ sourceKey: '501', targetCode: null, detail: null, expectedRevision: 3 }]);
    });

    it('keeps a refusal in the form, naming the code it is about', async () => {
        list([codeRow('401')]);
        mockFetch.mockResolvedValue(answer(400, { error: { code: 'BAD_REQUEST', message: 'x', details: { reason: 'ERP_SAFT_CODE_UNKNOWN', sourceKey: '401' } } }));
        renderPage('codes');
        fireEvent.click(screen.getAllByText('Account 401')[0]);
        await screen.findByTestId('erp-saft-code-form-target');
        fireEvent.click(screen.getByRole('button', { name: 'Save code' }));
        expect(await screen.findByText(/^401: This code is not in the NRA/)).toBeInTheDocument();
        expect(screen.getByRole('dialog')).toBeInTheDocument();
    });

    it('offers a reader neither the suggestions nor a form', () => {
        list([codeRow('401')], false);
        renderPage('codes');
        expect(document.getElementById('erp-saft-codes-apply')).toBeNull();
        fireEvent.click(screen.getAllByText('Account 401')[0]);
        expect(screen.queryByRole('dialog')).toBeNull();
    });
});

describe('a stored file', () => {
    const content = (over: Record<string, unknown> = {}) => ({
        contract: 'inflect-erp-saft-file/1', fileWritten: true,
        ties: [{ code: 'LEDGER_DEBIT', file: '120000', books: '120000' }, { code: 'SALES_COUNT', file: '3', books: '3' }],
        validation: { status: 'VALID', counts: { accounts: 12, customers: 2 } }, ...over,
    });

    it('shows each total beside the books and says they agree', () => {
        render(<SaftPacketContent content={content()} currency="EUR" />);
        const debit = screen.getByTestId('erp-saft-tie-LEDGER_DEBIT');
        expect(debit).toHaveTextContent('Agrees');
        expect(within(debit).getAllByText(/1,200\.00/)).toHaveLength(2);
        expect(screen.getByTestId('erp-saft-tie-SALES_COUNT')).not.toHaveTextContent('€');
        expect(screen.getByText('Every total in the file agrees with the books.')).toBeInTheDocument();
        expect(screen.getByText('12')).toBeInTheDocument();
    });

    it('marks the one that does not, and shows a comparison it does not know', () => {
        render(<SaftPacketContent content={content({ ties: [{ code: 'SALES_NET', file: '100', books: '200' }, { code: 'SOMETHING_NEW', file: '5', books: '5' }] })} currency="EUR" />);
        expect(screen.getByTestId('erp-saft-tie-SALES_NET')).toHaveTextContent('Differs');
        expect(screen.getByTestId('erp-saft-tie-SOMETHING_NEW')).toHaveTextContent('Another comparison');
        expect(screen.queryByText('Every total in the file agrees with the books.')).toBeNull();
    });

    it('never calls a file with no comparisons agreed', () => {
        render(<SaftPacketContent content={content({ ties: [] })} currency="EUR" />);
        expect(screen.queryByText('Every total in the file agrees with the books.')).toBeNull();
    });

    it.each([[null], ['text'], [{}], [{ contract: 'something-else/1' }]])('says it cannot read %p', (bad) => {
        render(<SaftPacketContent content={bad} currency="EUR" />);
        expect(screen.getByText('No figures to show')).toBeInTheDocument();
    });
});

describe('what the page knows by itself', () => {
    it('offers the months a file exists for, a year above its months, and starts from the last ended one', () => {
        const periods = saftPeriods(['2025-12', '2026-01', '2026-02', '2026-13x']);
        expect(periods).toEqual(['2026', '2026-02', '2026-01']);
        expect(defaultSaftPeriod(periods, '2026-02-14')).toBe('2026-01');
        expect(defaultSaftPeriod(periods, '2026-01-14')).toBe('2026-01');
        expect(defaultSaftPeriod([], '2026-01-14')).toBeNull();
    });

    it('reads a place it does not know as the first one', () => {
        expect(saftPlaceOf(() => 'nonsense')).toEqual({ view: 'file', party: 'CUSTOMER', kind: 'ACCOUNT' });
    });

    it('offers every country by its name, never a bare code', () => {
        for (const locale of ['en', 'bg']) {
            const options = countryOptions(locale);
            expect(options[0].value).toBe('BG');
            expect(options.filter((o) => o.label === o.value)).toEqual([]);
        }
    });

    it('offers a number that fits the country', () => {
        expect(identifierKindsFor('BG')).toContain('COMPANY_BG');
        expect(identifierKindsFor('DE')).toContain('VAT_EU');
        expect(identifierKindsFor('US')).toContain('NUMBER_ABROAD');
    });

    it('lists the same kinds and VAT codes as the server', () => {
        expect(SAFT_STARTS).toEqual({ month: SAFT_RULES.monthlyFrom, year: SAFT_RULES.annualFrom });
        expect([...SAFT_KINDS_UI].sort()).toEqual([...SAFT_MAPPING_KINDS].sort());
        expect([...SAFT_VAT_CODES].sort()).toEqual([...new Set(SAFT_VAT_KEYS.map((k) => vatKeyParts(k).code))].sort());
    });

    it.each(['en', 'bg'])('has words for every code in %s', (lang) => {
        const messages = jest.requireActual(`../../messages/${lang}.json`) as { modules: { erp: Record<string, unknown> } };
        const word = (path: string) => path.split('.').reduce<unknown>((o, k) => (o as Record<string, unknown> | undefined)?.[k], messages.modules.erp);
        const wanted = [
            ...[...SAFT_REFUSALS, 'generic'].map((c) => `saft.refusal.${c}`),
            ...[...Object.keys(SAFT_GAP_GOAL), 'OTHER'].flatMap((c) => [`saft.gap.${c}`, `saft.gapHelp.${c}`]),
            ...Object.keys(SAFT_GAP_GOAL).map((c) => `saft.gapAction.${c}`),
            ...SAFT_WARNING_CODES.flatMap((c) => [`saft.warning.${c}`, `saft.warningHelp.${c}`]),
            ...SAFT_TIES.map((c) => `saft.tie.${c}`),
            ...SAFT_COUNTS.map((c) => `saft.count.${c}`),
            ...SAFT_FIELDS.map((c) => `saft.field.${c}`),
            ...SAFT_SUGGESTION_REASONS.map((c) => `saft.reason.${c}`),
            ...SAFT_IDENTIFIER_KINDS.flatMap((c) => [`saft.identifier.${c}`, `saft.identifierHint.${c}`]),
            ...SAFT_KINDS_UI.flatMap((c) => [`saft.kind.${c}`, `saft.codes.colOwn.${c}`, `saft.codes.none.${c}`, `saft.codes.formDesc.${c}`, `saft.codes.target.${c}`]),
            ...SAFT_ACCOUNTING_BASES.map((c) => `saft.basis.${c}`),
            ...SAFT_GROUP_POSITIONS.map((c) => `saft.group.position.p${c}`),
            ...SAFT_VAT_CODES.map((c) => `tax.code.${c}`),
        ];
        expect(wanted.filter((path) => typeof word(path) !== 'string' || word(path) === '')).toEqual([]);
    });
});
