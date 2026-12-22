/**
 * The ERP bank overview and account screens (Inflect Business P20.3c),
 * rendered over the views the API returns.
 *
 *   1. The overview shows each account's state and its feed, and offers a
 *      new account only in a book the server says this person may connect in.
 *   2. The reconciliation reads as its named parts, and a closing rate shows
 *      an exchange difference without sending anything.
 *   3. An import checks the file first, keeps one command id across a retry,
 *      and says by how much a file does not balance.
 *   4. A line in doubt stands beside its candidate, and the decision names it.
 *   5. A feed offers what both its state and this person allow, names the
 *      version on screen, and is read again when it changed meanwhile.
 *   6. Every key exists in both languages.
 */
import * as React from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';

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
    usePathname: () => '/t/acme/erp/bank',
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
jest.mock('@/components/ui/hooks', () => ({
    ...jest.requireActual('@/components/ui/hooks'),
    useToast: () => mockToast,
}));

const mockSwrStore = new Map<string, unknown>();
const mockSwrPaths: string[] = [];
const mockMutate = jest.fn();
jest.mock('@/lib/hooks/use-tenant-swr', () => ({
    useTenantSWR: (path: string | null, options?: { fallbackData?: unknown }) => {
        if (path) mockSwrPaths.push(path);
        return {
            data: path && mockSwrStore.has(path) ? mockSwrStore.get(path) : options?.fallbackData,
            error: undefined,
            isLoading: false,
            isValidating: false,
            mutate: () => {
                mockMutate(path);
                return Promise.resolve();
            },
        };
    },
}));

jest.mock('@/components/ui/combobox', () => ({
    Combobox: ({
        id,
        options,
        selected,
        setSelected,
    }: {
        id: string;
        options: Array<{ value: string; label: string }>;
        selected: { value: string } | null;
        setSelected: (o: { value: string; label: string } | null) => void;
    }) => (
        <select data-testid={id} value={selected?.value ?? '__none'} onChange={(e) => setSelected(options.find((o) => o.value === e.target.value) ?? null)}>
            <option value="__none">—</option>
            {options.map((o) => (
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

import { BankOverviewClient, type BankOverviewWire } from '@/app/t/[tenantSlug]/(app)/erp/bank/BankOverviewClient';
import { BankAccountClient, type BankFeedWire, type BankReconciliationWire, type BankStatementsWire } from '@/app/t/[tenantSlug]/(app)/erp/bank/accounts/[bankAccountId]/BankAccountClient';
import { bankProfilesPath, bankReconciliationPath, bankReviewPath } from '@/lib/erp/bank-ui';

const ACCOUNT = {
    id: 'ba1', bookId: 'b1', label: 'Main account', identifierKind: 'IBAN', identifierTail: '4321', currency: 'EUR', ledgerAccountId: 'acc-503',
    ledgerAccountCode: '503', ledgerAccountLabel: 'Bank', status: 'ACTIVE', closedAt: null, version: 1, createdAt: '2026-01-01T08:00:00.000Z',
} as unknown as BankReconciliationWire['account'];

function reconciliation(over: Partial<BankReconciliationWire> = {}): BankReconciliationWire {
    return {
        account: ACCOUNT, asOfDay: '2026-03-31', state: 'RECONCILED_WITH_ITEMS',
        statement: { id: 's2', periodFrom: '2026-03-01', periodTo: '2026-03-31', closing: '1500.00' },
        ledgerBalance: '1200.00', difference: '300.00',
        explained: { startingDifference: '0.00', unmatched: '350.00', onlyInBooks: '50.00' }, unexplained: '0.00',
        outstanding: [
            {
                id: 'm1', bookingDay: '2026-03-20', valueDay: '2026-03-20', amount: '350.00', currency: 'EUR', externalId: 'X1', reference: 'INV-7', source: 'FILE',
                narrative: 'Payment', payer: 'Beta Ltd', payerAccountTail: '9999', outstanding: '350.00', postedLater: false,
            },
        ],
        outstandingCount: 1, outstandingTruncated: false,
        onlyInBooks: [{ lineId: 'l1', journalId: 'j9', journalNumber: 12, entryDay: '2026-03-05', documentRef: 'FEE-1', amount: '50.00' }],
        linesInReview: 0, otherCurrencyLines: 0, gaps: [], exchange: null,
        ...over,
    } as unknown as BankReconciliationWire;
}

const STATEMENTS = {
    bankAccountId: 'ba1', nextCursor: null, gaps: [],
    items: [
        { id: 's2', bookId: 'b1', bankAccountId: 'ba1', source: 'FILE', profileId: 'p1', feedConnectionId: null, periodFrom: '2026-03-01', periodTo: '2026-03-31', currency: 'EUR', opening: '1000.00', closing: '1500.00', credits: '600.00', debits: '100.00', closingMinor: 150000, lineCount: 4, importedByUserId: 'u1', createdAt: '2026-04-01T08:00:00.000Z' },
        { id: 's1', bookId: 'b1', bankAccountId: 'ba1', source: 'FILE', profileId: 'p1', feedConnectionId: null, periodFrom: '2026-02-01', periodTo: '2026-02-28', currency: 'EUR', opening: '900.00', closing: '1000.00', credits: '100.00', debits: '0.00', closingMinor: 100000, lineCount: 1, importedByUserId: 'u1', createdAt: '2026-03-01T08:00:00.000Z' },
    ],
} as unknown as BankStatementsWire;

function feedOf(over: Partial<BankFeedWire> = {}): BankFeedWire {
    return {
        id: 'f1', bookId: 'b1', bankAccountId: 'ba1', provider: 'SYNTHETIC',
        consent: { scope: 'READ_STATEMENTS', reference: 'CONS-1', consentedByUserId: 'u1', consentedAt: '2026-03-01T08:00:00.000Z', expiresOn: '2026-08-01', expired: false },
        lastRead: { at: '2026-04-01T06:00:00.000Z', outcome: 'CAUGHT_UP' }, lastSuccessAt: '2026-04-01T06:00:00.000Z', gapCheckpointId: null, paused: false, revoked: null,
        version: 5, createdAt: '2026-03-01T08:00:00.000Z',
        checkpoints: [
            { id: 'c2', sequence: 2, statementId: 's2', throughDay: '2026-03-31', closing: '1500.00', verified: true, gap: null, acceptedAt: null, rolledBackAt: null, canRollBackTo: true },
            { id: 'c1', sequence: 1, statementId: 's1', throughDay: '2026-02-28', closing: '1000.00', verified: true, gap: null, acceptedAt: null, rolledBackAt: null, canRollBackTo: true },
        ],
        can: { read: true, pause: true, resume: false, revoke: true, settleGap: false },
        ...over,
    } as unknown as BankFeedWire;
}

const GAPPED: Partial<BankFeedWire> = {
    gapCheckpointId: 'c2',
    checkpoints: [
        { id: 'c2', sequence: 2, statementId: 's2', throughDay: '2026-03-31', closing: '1500.00', verified: false, gap: '25.00', acceptedAt: null, rolledBackAt: null, canRollBackTo: false },
        { id: 'c1', sequence: 1, statementId: 's1', throughDay: '2026-02-28', closing: '1000.00', verified: true, gap: null, acceptedAt: null, rolledBackAt: null, canRollBackTo: true },
    ] as unknown as BankFeedWire['checkpoints'],
    can: { read: false, pause: true, resume: false, revoke: true, settleGap: true },
};

const MANAGE = { manage: true, approve: false, reopen: false };
const APPROVE = { manage: true, approve: true, reopen: false };
const NOTHING = { manage: false, approve: false, reopen: false };

function respond(status: number, body: unknown) {
    return Promise.resolve({ ok: status < 400, status, headers: new Headers(), json: () => Promise.resolve(body), text: () => Promise.resolve(JSON.stringify(body)) } as Response);
}
const refusal = (reason: string, message: string, details: Record<string, unknown> = {}) => ({ error: { code: 'CONFLICT', message, details: { reason, ...details } } });

let fetchMock: jest.Mock;
beforeEach(() => {
    mockSwrStore.clear();
    mockSwrPaths.length = 0;
    mockPush.mockClear();
    mockMutate.mockClear();
    fetchMock = jest.fn();
    global.fetch = fetchMock as unknown as typeof fetch;
});

const el = (id: string) => document.getElementById(id);
const need = (id: string): HTMLElement => {
    const found = el(id);
    if (!found) throw new Error(`#${id} is not on the page`);
    return found;
};
const click = async (target: HTMLElement) => {
    await act(async () => {
        fireEvent.click(target);
    });
};
const sentTo = (call = 0) => String(fetchMock.mock.calls[call][0]);
const sentBody = (call = 0) => JSON.parse(String((fetchMock.mock.calls[call][1] as RequestInit).body)) as Record<string, unknown>;
const sentForm = (call = 0) => (fetchMock.mock.calls[call][1] as RequestInit).body as FormData;

interface AccountProps {
    view?: BankReconciliationWire;
    feed?: BankFeedWire | null;
    feedsActive?: boolean;
    can?: { manage: boolean; approve: boolean; reopen: boolean };
}
function renderAccount({ view = reconciliation(), feed = null, feedsActive = true, can = APPROVE }: AccountProps = {}) {
    return render(<BankAccountClient initialReconciliation={view} initialStatements={STATEMENTS} initialFeed={feed} feedsActive={feedsActive} can={can} />);
}
const openTab = (name: RegExp) => click(screen.getByRole('tab', { name }));

describe('the bank overview', () => {
    const overview = {
        bookId: 'b1', asOfDay: '2026-04-01', feedsActive: true, matchingActive: true, matchesToDecide: 3, unmatchesToDecide: 1,
        accounts: [
            { account: ACCOUNT, state: 'RECONCILED_WITH_ITEMS', asOfDay: '2026-03-31', bankBalance: '1500.00', ledgerBalance: '1200.00', unmatched: '350.00', unmatchedCount: 1, linesInReview: 2, gapCount: 0, feed: { id: 'f1', lastSuccessAt: '2026-04-01T06:00:00.000Z', lastOutcome: 'GAP', gapOpen: true, paused: false, consentExpiresOn: '2026-08-01' } },
            { account: { ...ACCOUNT, id: 'ba2', label: 'Lev account', identifierTail: '7777' }, state: 'NO_STATEMENT', asOfDay: null, bankBalance: null, ledgerBalance: '0.00', unmatched: '0.00', unmatchedCount: 0, linesInReview: 0, gapCount: 0, feed: null },
        ],
        overdue: { customers: [{ currency: 'EUR', amount: '900.00', counterparties: 2 }], suppliers: [] },
    } as unknown as BankOverviewWire;
    const props = (canConnect: boolean, over: Partial<BankOverviewWire> = {}) => ({
        books: [{ id: 'b1', code: 'MAIN', entityLabel: 'Acme Ltd', status: 'OPEN', canConnect }],
        initialBookId: 'b1', initial: { ...overview, ...over } as BankOverviewWire, serverFilters: { book: 'b1' },
    });

    it('shows each account in its own state, and opens one', async () => {
        render(<BankOverviewClient {...props(false)} />);
        const table = need('erp-bank-accounts-table');
        expect(within(table).getByText('Reconciled with items')).toBeTruthy();
        expect(within(table).getByText('Stopped at a gap')).toBeTruthy();
        expect(within(table).getByText('No statement')).toBeTruthy();
        expect(within(table).getByText('No feed')).toBeTruthy();
        expect(screen.getByTestId('erp-bank-kpi-matches').closest('a')?.getAttribute('href') ?? screen.getByTestId('erp-bank-kpi-matches').querySelector('a')?.getAttribute('href')).toBe(
            '/t/acme/erp/bank/matches?status=PROPOSED&book=b1',
        );
        await click(within(table).getByText('Main account'));
        expect(mockPush).toHaveBeenCalledWith('/t/acme/erp/bank/accounts/ba1');
    });

    it('offers a new account only where the server would take one', () => {
        const { unmount } = render(<BankOverviewClient {...props(false)} />);
        expect(el('erp-bank-connect')).toBeNull();
        unmount();
        render(<BankOverviewClient {...props(true)} />);
        expect(el('erp-bank-connect')).not.toBeNull();
    });

    it('says when feeds are paused', () => {
        render(<BankOverviewClient {...props(false, { feedsActive: false })} />);
        expect(need('erp-bank-feeds-paused').textContent).toContain('paused');
    });

    it('says nothing of feeds while they are off and no account has one', () => {
        const { accounts } = props(false).initial;
        const { container } = render(<BankOverviewClient {...props(false, { feedsActive: false, accounts: accounts.map((r) => ({ ...r, feed: null })) })} />);
        expect(el('erp-bank-feeds-paused')).toBeNull();
        expect(container.textContent).not.toMatch(/feed/i);
    });

    it('connects an account and opens it, showing a refusal first', async () => {
        mockSwrStore.set('/erp/books/b1/accounts?kind=POSTING&controlKind=BANK', {
            items: [
                { id: 'acc-503', code: '503', label: 'Bank', currency: 'EUR' },
                { id: 'acc-504', code: '504', label: 'Second bank', currency: null },
                { id: 'acc-505', code: '505', label: 'Dollar bank', currency: 'USD' },
            ],
            truncated: false,
        });
        render(<BankOverviewClient {...props(true)} />);
        await click(need('erp-bank-connect'));
        await click(need('erp-bank-connect-save'));
        expect(need('erp-bank-connect-error').textContent).toBe('Name the bank account.');
        expect(fetchMock).not.toHaveBeenCalled();
        fireEvent.change(need('erp-bank-connect-label'), { target: { value: ' Second ' } });
        fireEvent.change(need('erp-bank-connect-identifier'), { target: { value: 'BG80BNBG96611020345678' } });
        fireEvent.change(need('erp-bank-connect-currency'), { target: { value: 'eur' } });
        // One bank account is kept in one ledger account, in its own currency: 503 is taken and 505 holds dollars.
        const offered = within(screen.getByTestId('erp-bank-connect-ledger')).getAllByRole('option').map((o) => (o as HTMLOptionElement).value);
        expect(offered).toEqual(['__none', '504']);
        fireEvent.change(screen.getByTestId('erp-bank-connect-ledger'), { target: { value: '504' } });
        fetchMock.mockReturnValueOnce(respond(409, refusal('ERP_BANK_ACCOUNT_EXISTS', 'That account is already connected.')));
        await click(need('erp-bank-connect-save'));
        expect(need('erp-bank-connect-error').textContent).toBe('That account is already connected.');
        fetchMock.mockReturnValueOnce(respond(201, { id: 'ba9' }));
        await click(need('erp-bank-connect-save'));
        expect(sentTo(1)).toBe('/api/t/acme/erp/books/b1/bank-accounts');
        expect(sentBody(1)).toEqual({ label: 'Second', identifierKind: 'IBAN', identifier: 'BG80BNBG96611020345678', currency: 'EUR', ledgerAccountCode: '504' });
        expect(mockPush).toHaveBeenCalledWith('/t/acme/erp/bank/accounts/ba9');
    });
});

describe('the reconciliation', () => {
    it('reads as its named parts, with both lists', () => {
        renderAccount();
        const equation = need('erp-bank-equation').textContent ?? '';
        for (const figure of ['€1,500.00', '€1,200.00', '€300.00', '€350.00', '€50.00', '€0.00']) expect(equation).toContain(figure);
        expect(need('erp-bank-part-unexplained').className).not.toContain('text-content-error');
        expect(within(need('erp-bank-outstanding-table')).getByText('Beta Ltd')).toBeTruthy();
        expect(within(need('erp-bank-only-in-books-table')).getByRole('link').getAttribute('href')).toBe('/t/acme/erp/journals/j9');
    });

    it('marks what nothing explains', () => {
        renderAccount({ view: reconciliation({ state: 'NOT_RECONCILED', unexplained: '-7.00' }) });
        expect(need('erp-bank-part-unexplained').className).toContain('text-content-error');
    });

    it('says there is nothing to compare with before the first statement', () => {
        renderAccount({ view: reconciliation({ state: 'NO_STATEMENT', statement: null }) });
        expect(el('erp-bank-equation')).toBeNull();
        expect(need('erp-bank-ledger-only').textContent).toContain('€1,200.00');
    });

    it('reads another statement from the server', async () => {
        mockSwrStore.set(bankReconciliationPath('ba1', { statementId: 's1' }), reconciliation({ asOfDay: '2026-02-28', difference: '0.00', ledgerBalance: '1000.00' }));
        renderAccount();
        await act(async () => {
            fireEvent.change(screen.getByTestId('erp-bank-statement-picker'), { target: { value: 's1' } });
        });
        expect(mockSwrPaths).toContain('/erp/bank-accounts/ba1/reconciliation?statementId=s1');
        expect(need('erp-bank-difference').textContent).toBe('€0.00');
    });

    it('shows the exchange difference at a typed rate and posts nothing', async () => {
        const exchange = { bookCurrency: 'BGN', bookValue: '2900.00', closingRate: null, valueAtRate: null, difference: null };
        mockSwrStore.set(bankReconciliationPath('ba1', { closingRate: '1.95583' }), reconciliation({ exchange: { ...exchange, closingRate: '1.95583', valueAtRate: '2933.75', difference: '33.75' } } as never));
        renderAccount({ view: reconciliation({ exchange } as never) });
        expect(el('erp-bank-exchange-difference')).toBeNull();
        fireEvent.change(need('erp-bank-rate'), { target: { value: '1,9' } });
        await click(need('erp-bank-rate-apply'));
        expect(screen.getByText(/Enter the rate as a number/)).toBeTruthy();
        fireEvent.change(need('erp-bank-rate'), { target: { value: '1.95583' } });
        await click(need('erp-bank-rate-apply'));
        expect(need('erp-bank-exchange-difference').textContent).toContain('33.75');
        expect(screen.getByText(/is not posted/)).toBeTruthy();
        expect(fetchMock).not.toHaveBeenCalled();
    });
});

describe('importing a statement', () => {
    const PROFILE = {
        id: 'p1', bookId: 'b1', label: 'DSK', status: 'ACTIVE', version: 4, mappingHash: 'h', updatedAt: '2026-03-01T08:00:00.000Z',
        mapping: { delimiter: ';', encoding: 'utf-8', headerLine: 1, dateFormat: 'DD.MM.YYYY', decimalSeparator: ',', amountStyle: 'SIGNED', columns: { bookingDay: 'Date', amount: 'Amount' } },
    };
    const PREVIEW = {
        bankAccountId: 'ba1', currency: 'EUR', periodFrom: '2026-04-01', periodTo: '2026-04-30', opening: '1500.00', closing: '1600.00', credits: '100.00', debits: '0.00', lineCount: 3,
        counts: { new: 1, same: 1, review: 1 },
        lines: [{ lineNo: 1, bookingDay: '2026-04-02', amount: '100.00', reference: null, narrative: 'Fee back', payer: 'Gamma', state: 'NEW' }],
    };

    async function openFilled() {
        mockSwrStore.set(bankProfilesPath('b1'), { bookId: 'b1', items: [PROFILE] });
        renderAccount({ can: MANAGE });
        await openTab(/^Statements/);
        await click(need('erp-bank-import'));
        await act(async () => {
            fireEvent.change(need('erp-bank-import-file'), { target: { files: [new File(['Date;Amount'], 'april.csv', { type: 'text/csv' })] } });
        });
        fireEvent.change(screen.getByTestId('erp-bank-import-profile'), { target: { value: 'p1' } });
        fireEvent.change(screen.getByTestId('erp-bank-import-from'), { target: { value: '2026-04-01' } });
        fireEvent.change(screen.getByTestId('erp-bank-import-to'), { target: { value: '2026-04-30' } });
        fireEvent.change(need('erp-bank-import-opening'), { target: { value: '1500.00' } });
        fireEvent.change(need('erp-bank-import-closing'), { target: { value: '1600.00' } });
    }

    it('is offered only to somebody who may import', async () => {
        renderAccount({ can: NOTHING });
        await openTab(/^Statements/);
        expect(within(need('erp-bank-statements-table')).getAllByText('File')).toHaveLength(2);
        expect(el('erp-bank-import')).toBeNull();
    });

    it('checks the file first, then imports it under one command id across a retry', async () => {
        await openFilled();
        fetchMock.mockReturnValueOnce(respond(200, PREVIEW));
        await click(need('erp-bank-import-send'));
        expect(sentTo(0)).toBe('/api/t/acme/erp/bank-accounts/ba1/statements');
        expect(sentForm(0).get('preview')).toBe('true');
        expect(need('erp-bank-import-preview').textContent).toContain('New: 1. Already held: 1. To decide: 1.');
        expect(within(need('erp-bank-preview-table')).getByText('Gamma')).toBeTruthy();

        fetchMock.mockReturnValueOnce(Promise.reject(new Error('offline')));
        await click(need('erp-bank-import-send'));
        expect(need('erp-bank-import-error').textContent).toBe('The file could not be sent. Try again.');
        fetchMock.mockReturnValueOnce(respond(201, { statement: STATEMENTS.items[0], replayed: false, counts: PREVIEW.counts }));
        await click(need('erp-bank-import-send'));
        const [first, second] = [sentForm(1), sentForm(2)];
        expect(first.get('preview')).toBeNull();
        expect(first.get('commandId')).toBeTruthy();
        expect(second.get('commandId')).toBe(first.get('commandId'));
        expect([second.get('profileId'), second.get('periodFrom'), second.get('periodTo'), second.get('opening'), second.get('closing')]).toEqual(['p1', '2026-04-01', '2026-04-30', '1500.00', '1600.00']);
        expect((second.get('file') as File).name).toBe('april.csv');
        expect(el('erp-bank-import-send')).toBeNull();
        expect(need('erp-bank-import-done').textContent).toContain('To decide: 1');
        expect(mockMutate).toHaveBeenCalled();
    });

    it('checks again after a change, and a changed import takes a new command id', async () => {
        await openFilled();
        fetchMock.mockReturnValueOnce(respond(200, PREVIEW));
        await click(need('erp-bank-import-send'));
        fetchMock.mockReturnValueOnce(Promise.reject(new Error('offline')));
        await click(need('erp-bank-import-send'));
        fireEvent.change(need('erp-bank-import-closing'), { target: { value: '1601.00' } });
        expect(el('erp-bank-import-preview')).toBeNull();
        fetchMock.mockReturnValueOnce(respond(200, PREVIEW));
        await click(need('erp-bank-import-send'));
        expect(sentForm(2).get('preview')).toBe('true');
        expect(sentForm(2).get('commandId')).not.toBe(sentForm(1).get('commandId'));
    });

    it('says by how much a statement does not balance, and which line was wrong', async () => {
        await openFilled();
        fetchMock.mockReturnValueOnce(respond(409, refusal('ERP_BANK_STATEMENT_UNBALANCED', 'The statement does not add up.', { expectedClosing: '1590.00', statedClosing: '1600.00', difference: '10.00' })));
        await click(need('erp-bank-import-send'));
        const said = need('erp-bank-import-error').textContent ?? '';
        expect(said).toContain('The statement does not add up.');
        expect(said).toContain('€10.00');
        expect(el('erp-bank-import-preview')).toBeNull();
        fetchMock.mockReturnValueOnce(respond(400, refusal('ERP_BANK_FILE_LINE_INVALID', 'A line could not be read.', { line: 7, column: 'amount' })));
        await click(need('erp-bank-import-send'));
        expect(need('erp-bank-import-error').textContent).toBe('A line could not be read. Line 7, Amount.');
    });

    it('sends nothing while something is missing', async () => {
        mockSwrStore.set(bankProfilesPath('b1'), { bookId: 'b1', items: [] });
        renderAccount({ can: MANAGE });
        await openTab(/^Statements/);
        await click(need('erp-bank-import'));
        await click(need('erp-bank-import-send'));
        expect(need('erp-bank-import-error').textContent).toBe('Choose the statement file.');
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('changes a profile naming its version, and comes back to the import with it chosen', async () => {
        await openFilled();
        await click(need('erp-bank-import-edit-profile'));
        expect((need('erp-bank-mapping-column-bookingDay') as HTMLInputElement).value).toBe('Date');
        fireEvent.change(need('erp-bank-mapping-column-payer'), { target: { value: 'Name' } });
        fetchMock.mockReturnValueOnce(respond(200, { ...PROFILE, version: 5 }));
        await click(need('erp-bank-mapping-save'));
        expect(sentTo(0)).toBe('/api/t/acme/erp/bank-profiles/p1');
        expect((fetchMock.mock.calls[0][1] as RequestInit).method).toBe('PATCH');
        expect(sentBody(0)).toEqual({ expectedVersion: 4, label: 'DSK', mapping: { ...PROFILE.mapping, columns: { bookingDay: 'Date', amount: 'Amount', payer: 'Name' } } });
        expect(mockMutate).toHaveBeenCalledWith(bankProfilesPath('b1'));
        expect((screen.getByTestId('erp-bank-import-profile') as HTMLSelectElement).value).toBe('p1');
        expect((need('erp-bank-import-closing') as HTMLInputElement).value).toBe('1600.00');
    });

    it('creates a profile, saying first what is missing', async () => {
        await openFilled();
        await click(need('erp-bank-import-new-profile'));
        await click(need('erp-bank-mapping-save'));
        expect(need('erp-bank-mapping-error').textContent).toBe('Name the profile.');
        fireEvent.change(need('erp-bank-mapping-label'), { target: { value: 'UBB' } });
        fireEvent.change(need('erp-bank-mapping-column-bookingDay'), { target: { value: 'Day' } });
        fireEvent.change(need('erp-bank-mapping-column-amount'), { target: { value: 'Sum' } });
        fetchMock.mockReturnValueOnce(respond(201, { ...PROFILE, id: 'p2', label: 'UBB', version: 1 }));
        await click(need('erp-bank-mapping-save'));
        expect(sentTo(0)).toBe('/api/t/acme/erp/books/b1/bank-profiles');
        expect(sentBody(0)).toMatchObject({ label: 'UBB', mapping: { columns: { bookingDay: 'Day', amount: 'Sum' } } });
        expect(el('erp-bank-mapping-save')).toBeNull();
    });
});

describe('lines to decide', () => {
    const side = { bookingDay: '2026-03-20', valueDay: '2026-03-20', amount: '350.00', currency: 'EUR', externalId: null, reference: null, narrative: 'Payment', payer: 'Beta Ltd', payerAccountTail: '9999' };
    const heldAs = (id: string) => ({ ...side, id, source: 'FEED', payer: 'Beta' });
    const line = (id: string, candidates: string[]) => ({ ...side, id, statementId: 's2', reviewCode: 'POSSIBLE_DUPLICATE', candidateMovementId: 'm1', balanceAfter: null, candidates: candidates.map(heldAs), moreCandidates: 0 });
    const store = (over: Record<string, unknown> = {}) => mockSwrStore.set(bankReviewPath('ba1'), {
        bankAccountId: 'ba1', truncated: false, items: [line('rl1', ['m1', 'm2']), line('rl2', [])], takenAsSame: [], duplicates: [], ...over,
    });

    it('names the one of several it is, or everything it was compared with', async () => {
        store({ items: [{ ...line('rl1', ['m1', 'm2']), moreCandidates: 3 }, line('rl2', [])] });
        renderAccount({ can: MANAGE });
        await openTab(/^To decide/);
        expect(screen.getAllByText('On the statement')).toHaveLength(2);
        expect(screen.getAllByText(/more transactions of this amount look alike/)).toHaveLength(1);
        expect(screen.getAllByText('Already held')).toHaveLength(2);
        fetchMock.mockReturnValueOnce(respond(200, { line: {}, replayed: false }));
        await click(need('erp-bank-review-same-rl1-2'));
        expect(sentTo(0)).toBe('/api/t/acme/erp/bank-lines/rl1/decision');
        expect(sentBody(0)).toEqual({ decision: 'SAME', movementId: 'm2' });
        expect(mockMutate).toHaveBeenCalledWith(bankReviewPath('ba1'));
        fetchMock.mockReturnValueOnce(respond(409, refusal('ERP_BANK_LINE_LOOK_ALIKE', 'This line also looks like another transaction.')));
        await click(need('erp-bank-review-distinct-rl1'));
        expect(sentBody(1)).toEqual({ decision: 'DISTINCT', seenMovementIds: ['m1', 'm2'] });
        expect(screen.getByText('This line also looks like another transaction.')).toBeTruthy();
        // With no transaction to point at, it can only be a different one.
        expect(el('erp-bank-review-same-rl2')).toBeNull();
        fetchMock.mockReturnValueOnce(respond(200, { line: {}, replayed: false }));
        await click(need('erp-bank-review-distinct-rl2'));
        expect(sentBody(2)).toEqual({ decision: 'DISTINCT', seenMovementIds: [] });
    });

    it('lets an approver take back what was taken for one transaction, and nobody else', async () => {
        const taken = { items: [], takenAsSame: [{ ...line('rl3', []), of: heldAs('m1') }], duplicates: [{ ...heldAs('m5'), of: heldAs('m1') }] };
        store(taken);
        const { unmount } = renderAccount({ can: MANAGE });
        await openTab(/^To decide/);
        expect(need('erp-bank-review-corrections')).toBeTruthy();
        expect(el('erp-bank-review-apart-rl3')).toBeNull();
        unmount();
        renderAccount({ can: APPROVE });
        await openTab(/^To decide/);
        fetchMock.mockReturnValue(respond(200, {}));
        await click(need('erp-bank-review-apart-rl3'));
        expect(sentTo(0)).toBe('/api/t/acme/erp/bank-lines/rl3/separate');
        await click(need('erp-bank-review-apart-m5'));
        expect(sentTo(1)).toBe('/api/t/acme/erp/bank-movements/m5/duplicate');
        expect(sentBody(1)).toEqual({ duplicateOfMovementId: null });
    });

    it('offers no decision to a reader', async () => {
        store();
        renderAccount({ can: NOTHING });
        await openTab(/^To decide/);
        expect(need('erp-bank-review-list')).toBeTruthy();
        expect(el('erp-bank-review-same-rl1')).toBeNull();
        expect(el('erp-bank-review-distinct-rl1')).toBeNull();
    });
});

describe('the feed', () => {
    it('is connected by an approver under a consent, after saying the bank is synthetic', async () => {
        const { unmount } = renderAccount({ can: MANAGE });
        await openTab(/^Feed/);
        expect(el('erp-bank-feed-connect')).toBeNull();
        expect(screen.getByText(/can never pay/)).toBeTruthy();
        unmount();

        renderAccount({ can: APPROVE });
        await openTab(/^Feed/);
        await click(need('erp-bank-feed-connect'));
        expect(need('erp-bank-feed-synthetic').textContent).toContain('synthetic');
        await click(need('erp-bank-feed-connect-save'));
        expect(need('erp-bank-feed-connect-error').textContent).toBe('Enter the consent reference.');
        fireEvent.change(need('erp-bank-feed-reference'), { target: { value: 'CONS-9' } });
        fireEvent.change(screen.getByTestId('erp-bank-feed-expires'), { target: { value: '2026-08-01' } });
        fetchMock.mockReturnValueOnce(respond(201, feedOf()));
        await click(need('erp-bank-feed-connect-save'));
        expect(sentTo(0)).toBe('/api/t/acme/erp/bank-accounts/ba1/feed');
        expect(sentBody(0)).toEqual({ provider: 'SYNTHETIC', consentReference: 'CONS-9', consentExpiresOn: '2026-08-01' });
        expect(need('erp-bank-feed-facts').textContent).toContain('CONS-1');
        expect(el('erp-bank-feed-connect')).toBeNull();
    });

    it('shows no feed tab while feeds are off and the account has none', () => {
        renderAccount({ feedsActive: false });
        expect(screen.queryByRole('tab', { name: /^Feed/ })).toBeNull();
        expect(el('erp-bank-feed-connect')).toBeNull();
    });

    it('keeps the feed tab of an account that has a feed while feeds are off, and offers no connection', async () => {
        renderAccount({ feedsActive: false, feed: feedOf() });
        await openTab(/^Feed/);
        expect(el('erp-bank-feed-off')).not.toBeNull();
        expect(el('erp-bank-feed-connect')).toBeNull();
    });

    it('offers a reader nothing, whatever the feed allows', async () => {
        renderAccount({ feed: feedOf(GAPPED), can: NOTHING });
        await openTab(/^Feed/);
        expect(need('erp-bank-feed-gap')).toBeTruthy();
        for (const id of ['read', 'pause', 'resume', 'revoke', 'roll-back', 'accept-gap', 'roll-back-1']) expect(el(`erp-bank-feed-${id}`)).toBeNull();
    });

    it('reads now and says what came', async () => {
        renderAccount({ feed: feedOf(), can: MANAGE });
        await openTab(/^Feed/);
        fetchMock.mockReturnValueOnce(respond(200, { outcome: 'CAUGHT_UP', failure: null, statements: 1, replayed: 0, counts: { new: 2, same: 1, review: 0 }, restarted: false, feed: feedOf({ version: 6 }) }));
        await click(need('erp-bank-feed-read'));
        expect(sentTo(0)).toBe('/api/t/acme/erp/bank-feeds/f1/read');
        expect(need('erp-bank-feed-said').textContent).toContain('New transactions: 2');
        // The next act names the version the reading left.
        fetchMock.mockReturnValueOnce(respond(200, feedOf({ version: 7, paused: true, can: { read: false, pause: false, resume: true, revoke: true, settleGap: false } })));
        await click(need('erp-bank-feed-pause'));
        expect(sentBody(1)).toEqual({ expectedVersion: 6, paused: true });
        expect(el('erp-bank-feed-read')).toBeNull();
        expect(el('erp-bank-feed-resume')).not.toBeNull();
    });

    it('lets a manager roll a gap back to the last checkpoint that held, and only an approver accept it', async () => {
        const { unmount } = renderAccount({ feed: feedOf(GAPPED), can: MANAGE });
        await openTab(/^Feed/);
        expect(need('erp-bank-feed-gap').textContent).toContain('€25.00');
        expect(el('erp-bank-feed-accept-gap')).toBeNull();
        fetchMock.mockReturnValueOnce(respond(200, feedOf({ version: 6 })));
        await click(need('erp-bank-feed-roll-back'));
        expect(sentTo(0)).toBe('/api/t/acme/erp/bank-feeds/f1/settle');
        expect(sentBody(0)).toEqual({ expectedVersion: 5, action: 'ROLL_BACK', checkpointId: 'c1' });
        expect(el('erp-bank-feed-gap')).toBeNull();
        unmount();

        renderAccount({ feed: feedOf(GAPPED), can: APPROVE });
        await openTab(/^Feed/);
        fetchMock.mockReturnValueOnce(respond(200, feedOf({ version: 6 })));
        await click(need('erp-bank-feed-accept-gap'));
        expect(sentBody(1)).toEqual({ expectedVersion: 5, action: 'ACCEPT_GAP' });
    });

    it('goes back to the start when no checkpoint held, and to an earlier one from the table', async () => {
        const only = (GAPPED.checkpoints as BankFeedWire['checkpoints']).slice(0, 1);
        const { unmount } = renderAccount({ feed: feedOf({ ...GAPPED, checkpoints: only }), can: MANAGE });
        await openTab(/^Feed/);
        fetchMock.mockReturnValueOnce(respond(200, feedOf({ version: 6 })));
        await click(need('erp-bank-feed-roll-back'));
        expect(sentBody(0)).toEqual({ expectedVersion: 5, action: 'ROLL_BACK', checkpointId: null });
        unmount();

        renderAccount({ feed: feedOf(), can: MANAGE });
        await openTab(/^Feed/);
        // Nothing was read after the newest checkpoint, so there is nothing to go back over.
        expect(el('erp-bank-feed-roll-back-2')).toBeNull();
        fetchMock.mockReturnValueOnce(respond(200, feedOf({ version: 6 })));
        await click(need('erp-bank-feed-roll-back-1'));
        expect(sentBody(1)).toEqual({ expectedVersion: 5, action: 'ROLL_BACK', checkpointId: 'c1' });
    });

    it('reads the feed again when it changed meanwhile, and asks for the act again', async () => {
        renderAccount({ feed: feedOf(), can: MANAGE });
        await openTab(/^Feed/);
        fetchMock.mockReturnValueOnce(respond(409, refusal('ERP_STALE_VERSION', 'The feed changed.')));
        fetchMock.mockReturnValueOnce(respond(200, feedOf({ version: 9 })));
        await click(need('erp-bank-feed-pause'));
        expect(sentTo(1)).toBe('/api/t/acme/erp/bank-feeds/f1');
        expect(need('erp-bank-feed-error').textContent).toContain('changed meanwhile');
        fetchMock.mockReturnValueOnce(respond(200, feedOf({ version: 10 })));
        await click(need('erp-bank-feed-pause'));
        expect(sentBody(2)).toEqual({ expectedVersion: 9, paused: true });
    });

    it('revokes only after asking, and says when the bank did not confirm', async () => {
        renderAccount({ feed: feedOf(), can: APPROVE });
        await openTab(/^Feed/);
        await click(need('erp-bank-feed-revoke'));
        expect(fetchMock).not.toHaveBeenCalled();
        const dialog = screen.getByRole('dialog');
        const revoked = feedOf({ version: 6, revoked: { at: '2026-04-02T08:00:00.000Z', byUserId: 'u1', code: 'REVOKED_BY_PERSON' } as never, can: { read: false, pause: false, resume: false, revoke: false, settleGap: false } });
        fetchMock.mockReturnValueOnce(respond(200, { feed: revoked, providerReleased: false }));
        await click(within(dialog).getByRole('button', { name: 'Revoke consent' }));
        expect(sentTo(0)).toBe('/api/t/acme/erp/bank-feeds/f1/revoke');
        expect(sentBody(0)).toEqual({ expectedVersion: 5 });
        expect(need('erp-bank-feed-said').textContent).toContain('did not confirm');
        // The ended feed stays readable, and a new consent may follow it.
        expect(need('erp-bank-feed-facts')).toBeTruthy();
        expect(el('erp-bank-feed-connect')).not.toBeNull();
    });
});

describe('a closed account', () => {
    it('says so and offers no change', async () => {
        renderAccount({ view: reconciliation({ account: { ...ACCOUNT, status: 'CLOSED' } as never }), can: NOTHING });
        expect(el('erp-bank-account-closed')).not.toBeNull();
        await openTab(/^Statements/);
        expect(el('erp-bank-import')).toBeNull();
        await openTab(/^Feed/);
        expect(el('erp-bank-feed-connect')).toBeNull();
    });
});

describe('the words', () => {
    type Tree = { [key: string]: string | Tree };
    const leaves = (tree: Tree, at = ''): Array<[string, string]> => Object.entries(tree).flatMap(([k, v]) => (typeof v === 'string' ? [[at + k, v] as [string, string]] : leaves(v, `${at}${k}.`)));
    const read = (language: string) => {
        const erp = (jest.requireActual(`../../messages/${language}.json`) as { modules: { erp: { bank: Tree; bankNav: Tree; nav: Tree } } }).modules.erp;
        return new Map(leaves({ bank: erp.bank, bankNav: erp.bankNav, nav: erp.nav }));
    };
    const params = (text: string) => [...new Set([...text.matchAll(/\{(\w+)[,}]/g)].map((m) => m[1]))].sort();

    it('exist in both languages with the same values to fill in', () => {
        const [en, bg] = [read('en'), read('bg')];
        expect([...bg.keys()].sort()).toEqual([...en.keys()].sort());
        expect(en.size).toBeGreaterThan(200);
        for (const [key, text] of en) {
            expect({ key, params: params(bg.get(key) as string) }).toEqual({ key, params: params(text) });
        }
    });

    it('cover every code the server can answer with', () => {
        const en = read('en');
        for (const outcome of ['CAUGHT_UP', 'MORE_TO_READ', 'GAP', 'FAILED', 'UNREADABLE', 'ACCOUNT_MISMATCH', 'CONSENT_EXPIRED', 'REVOKED', 'INTERRUPTED']) expect(en.has(`bank.feed.outcome.${outcome}`)).toBe(true);
        for (const failure of ['UNAVAILABLE', 'TIMEOUT', 'REFUSED', 'GRANT_REVOKED', 'CURSOR_EXPIRED']) expect(en.has(`bank.feed.failure.${failure}`)).toBe(true);
    });

    it('is opened again by an accountant, naming the version on screen', async () => {
        renderAccount({ view: reconciliation({ account: { ...ACCOUNT, status: 'CLOSED', version: 4 } as never }), can: { ...NOTHING, reopen: true } });
        fetchMock.mockReturnValueOnce(respond(409, refusal('ERP_STALE_VERSION', 'The bank account changed. Reload it.')));
        await click(need('erp-bank-account-reopen'));
        expect(sentTo(0)).toBe('/api/t/acme/erp/bank-accounts/ba1');
        expect(sentBody(0)).toEqual({ expectedVersion: 4, reopen: true });
        expect(need('erp-bank-account-reopen-error').textContent).toContain('The bank account changed. Reload it.');
    });
});
