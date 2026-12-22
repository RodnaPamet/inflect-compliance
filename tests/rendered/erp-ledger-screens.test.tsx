/**
 * The ERP ledger screens (Inflect Business P15.3b), rendered over a book with
 * a draft and a posted journal.
 *
 *   1. The journal list offers "Journal" only for a book the server says
 *      this person may draft in, and a row opens its journal.
 *   2. The journal entry builds the body the route takes, refuses an
 *      unbalanced journal in place, keeps one command id across retries and
 *      opens the draft the server made.
 *   3. One journal shows exactly the steps the server offers (`can`), says
 *      why a draft is held, posts with the version on screen and reads the
 *      journal again when it changed meanwhile. A line opens its trace.
 *   4. One account's ledger shows the balance brought forward, the turnover
 *      and the closing balance, and each line's running balance on its side.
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
    usePathname: () => '/t/acme/erp/journals',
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
jest.mock('@/lib/hooks/use-tenant-swr', () => ({
    useTenantSWR: (path: string | null, options?: { fallbackData?: unknown }) => {
        if (path) mockSwrPaths.push(path);
        return {
            data: path && mockSwrStore.has(path) ? mockSwrStore.get(path) : options?.fallbackData,
            error: undefined,
            isLoading: false,
            isValidating: false,
            mutate: () => Promise.resolve(),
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

import { JournalsClient } from '@/app/t/[tenantSlug]/(app)/erp/journals/JournalsClient';
import { JournalEntryModal } from '@/app/t/[tenantSlug]/(app)/erp/journals/JournalEntryModal';
import { JournalClient, type JournalDetailWire } from '@/app/t/[tenantSlug]/(app)/erp/journals/[journalId]/JournalClient';
import { AccountLedgerClient, type AccountLedgerWire } from '@/app/t/[tenantSlug]/(app)/erp/ledger/accounts/[accountId]/AccountLedgerClient';
import { journalListPath } from '@/lib/erp/ledger-ui';

const BOOK = { id: 'b1', code: 'MAIN', entityLabel: 'Acme Ltd', status: 'OPEN' };

function journalRow(id: string, over: Partial<JournalDetailWire> = {}): JournalDetailWire {
    return {
        id, bookId: 'b1', periodId: 'p1', periodCode: '2026-03', number: null, kind: 'MANUAL', status: 'DRAFT',
        entryDate: '2026-03-10', documentDate: null, currency: 'EUR', memo: 'Rent for March', restricted: false,
        total: '1200.00', totalMinor: 120000, lineCount: 2, reversesJournalId: null, correctsJournalId: null,
        controlTotals: null, draftedByUserId: 'u-ana', postedByUserId: null, approvedByUserId: null, discardedByUserId: null,
        postedAt: null, discardedAt: null, version: 3, createdAt: '2026-03-10T08:00:00.000Z', source: null,
        lines: [
            {
                id: 'l1', lineNo: 1, accountId: 'acc-601', accountCode: '601', accountLabel: 'Rent', controlKind: 'NONE',
                debit: '1200.00', credit: '0.00', debitMinor: 120000, creditMinor: 0, amount: '1200.00', currency: 'EUR', rate: null,
                costCenter: null, project: null, department: null, counterpartyKind: null, customerId: null, supplierId: null,
                documentRef: 'INV-7', memo: null,
            },
            {
                id: 'l2', lineNo: 2, accountId: 'acc-503', accountCode: '503', accountLabel: 'Bank', controlKind: 'NONE',
                debit: '0.00', credit: '1200.00', debitMinor: 0, creditMinor: 120000, amount: '1200.00', currency: 'EUR', rate: null,
                costCenter: null, project: null, department: null, counterpartyKind: null, customerId: null, supplierId: null,
                documentRef: null, memo: null,
            },
        ],
        reversal: null,
        openingReview: null,
        ...over,
    } as JournalDetailWire;
}

function respond(status: number, body: unknown) {
    return Promise.resolve({ ok: status < 400, status, json: () => Promise.resolve(body), text: () => Promise.resolve(JSON.stringify(body)) } as Response);
}

let fetchMock: jest.Mock;
beforeEach(() => {
    mockSwrStore.clear();
    mockSwrPaths.length = 0;
    mockPush.mockClear();
    mockRefresh.mockClear();
    mockToast.error.mockClear();
    fetchMock = jest.fn();
    global.fetch = fetchMock as unknown as typeof fetch;
});

function sentBody(call = 0): Record<string, unknown> {
    return JSON.parse(String((fetchMock.mock.calls[call][1] as RequestInit).body)) as Record<string, unknown>;
}

describe('the journal list', () => {
    const page = { items: [journalRow('j1'), journalRow('j2', { number: 41, status: 'POSTED', memo: 'Opening stock' })], nextCursor: null };
    const props = {
        books: [BOOK],
        initialBookId: 'b1',
        initialPeriods: ['2026-03'],
        initial: page,
        initialPath: journalListPath('b1', {}),
        serverFilters: { book: 'b1' },
    };

    it('offers a new journal only where the server lets this person draft', () => {
        const { unmount } = render(<JournalsClient {...props} draftBookIds={[]} />);
        expect(screen.getByText('Opening stock')).toBeTruthy();
        expect(document.getElementById('erp-journals-new')).toBeNull();
        unmount();
        render(<JournalsClient {...props} draftBookIds={['b1']} />);
        expect(document.getElementById('erp-journals-new')).not.toBeNull();
    });

    it('opens a journal from its row', () => {
        render(<JournalsClient {...props} draftBookIds={[]} />);
        fireEvent.click(screen.getByText('Opening stock'));
        expect(mockPush).toHaveBeenCalledWith('/t/acme/erp/journals/j2');
    });
});

describe('the journal entry', () => {
    beforeEach(() => {
        mockSwrStore.set('/erp/books/b1/accounts?kind=POSTING&controlKind=NONE', {
            items: [
                { code: '601', label: 'Rent', controlKind: 'NONE' },
                { code: '503', label: 'Bank', controlKind: 'NONE' },
            ],
            truncated: false,
        });
    });

    function fill(debit: string, credit: string) {
        fireEvent.change(screen.getByTestId('erp-journal-entry-date'), { target: { value: '2026-03-10' } });
        fireEvent.change(screen.getByTestId('erp-journal-entry-account-0'), { target: { value: '601' } });
        fireEvent.change(screen.getByTestId('erp-journal-entry-account-1'), { target: { value: '503' } });
        fireEvent.change(document.getElementById('erp-journal-entry-amount-0') as HTMLInputElement, { target: { value: debit } });
        fireEvent.change(document.getElementById('erp-journal-entry-amount-1') as HTMLInputElement, { target: { value: credit } });
    }

    it('refuses an unbalanced journal in place and sends nothing', async () => {
        render(<JournalEntryModal bookId="b1" open onClose={jest.fn()} onDone={jest.fn()} />);
        fill('100', '99');
        await act(async () => {
            fireEvent.click(document.getElementById('erp-journal-entry-save') as HTMLElement);
        });
        expect(screen.getByRole('alert').textContent).toBe('Debits and credits must agree.');
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('sends the draft the route takes, one command id across retries, and opens it', async () => {
        const onDone = jest.fn();
        fetchMock.mockReturnValueOnce(respond(500, { error: { message: 'Down.' } })).mockReturnValueOnce(respond(201, { id: 'j-new' }));
        render(<JournalEntryModal bookId="b1" open onClose={jest.fn()} onDone={onDone} />);
        fill('100', '100');
        expect(document.getElementById('erp-journal-entry-totals')?.textContent).toContain('100.00');
        await act(async () => {
            fireEvent.click(document.getElementById('erp-journal-entry-save') as HTMLElement);
        });
        expect(onDone).not.toHaveBeenCalled();
        await act(async () => {
            fireEvent.click(document.getElementById('erp-journal-entry-save') as HTMLElement);
        });
        expect(fetchMock.mock.calls[0][0]).toBe('/api/t/acme/erp/books/b1/journals');
        const first = sentBody(0);
        expect(first).toMatchObject({
            entryDate: '2026-03-10',
            lines: [
                { accountCode: '601', side: 'DEBIT', amount: '100' },
                { accountCode: '503', side: 'CREDIT', amount: '100' },
            ],
        });
        expect(sentBody(1).commandId).toBe(first.commandId);
        expect(onDone).toHaveBeenCalledWith('j-new');
    });
});

describe('one journal', () => {
    const book = { id: 'b1', code: 'MAIN', entityLabel: 'Acme Ltd' };

    it('offers only what the server offers, and says why a draft is held', () => {
        render(<JournalClient journal={journalRow('j1', { restricted: true })} book={book} can={{ post: false, discard: true, reverse: false, postBlock: 'SECOND_PERSON' }} />);
        expect(document.getElementById('erp-journal-post')).toBeNull();
        expect(document.getElementById('erp-journal-discard')).not.toBeNull();
        expect(document.getElementById('erp-journal-reverse')).toBeNull();
        expect(document.getElementById('erp-journal-post-block')?.textContent).toBe('A second person who may approve posts this journal.');
    });

    it('offers nothing to a reader', () => {
        render(<JournalClient journal={journalRow('j1')} book={book} can={{ post: false, discard: false, reverse: false, postBlock: 'NOT_ACCOUNTANT' }} />);
        expect(document.getElementById('erp-journal-post')).toBeNull();
        expect(document.getElementById('erp-journal-discard')).toBeNull();
    });

    it('posts with the version on screen and reads the journal again', async () => {
        fetchMock.mockReturnValueOnce(respond(200, { id: 'j1' }));
        render(<JournalClient journal={journalRow('j1')} book={book} can={{ post: true, discard: true, reverse: false, postBlock: null }} />);
        fireEvent.click(document.getElementById('erp-journal-post') as HTMLElement);
        await act(async () => {
            fireEvent.click(document.getElementById('erp-journal-post-confirm') as HTMLElement);
        });
        expect(fetchMock.mock.calls[0][0]).toBe('/api/t/acme/erp/journals/j1/post');
        expect(sentBody(0)).toEqual({ expectedVersion: 3 });
        expect(mockRefresh).toHaveBeenCalled();
    });

    it('reads a journal changed meanwhile again and says so', async () => {
        fetchMock.mockReturnValueOnce(respond(409, { error: { message: 'Changed.', details: { reason: 'ERP_STALE_VERSION' } } }));
        render(<JournalClient journal={journalRow('j1')} book={book} can={{ post: true, discard: true, reverse: false, postBlock: null }} />);
        fireEvent.click(document.getElementById('erp-journal-discard') as HTMLElement);
        await act(async () => {
            fireEvent.click(document.getElementById('erp-journal-discard-confirm') as HTMLElement);
        });
        expect(fetchMock.mock.calls[0][0]).toBe('/api/t/acme/erp/journals/j1/discard');
        expect(mockToast.error).toHaveBeenCalledWith('This journal changed since it was read. It has been read again; repeat the change.');
        expect(mockRefresh).toHaveBeenCalled();
    });

    it('opens a line’s trace, which links the account ledger and the journal', () => {
        mockSwrStore.set('/erp/journal-lines/l1/trace', {
            line: {
                id: 'l1', lineNo: 1, debit: '1200.00', credit: '0.00', currency: 'EUR', sourceAmount: '1200.00', sourceCurrency: 'EUR',
                rate: null, counterpartyKind: null, customerId: null, supplierId: null, documentRef: 'INV-7', memo: null,
                account: { id: 'acc-601', code: '601', label: 'Rent', controlKind: 'NONE' },
            },
            journal: {
                id: 'j1', bookId: 'b1', number: 41, kind: 'MANUAL', status: 'POSTED', entryDate: '2026-03-10', periodCode: '2026-03',
                periodStatus: 'OPEN', restricted: false, draftedByUserId: 'u-ana', postedByUserId: 'u-ana', approvedByUserId: null,
                postedAt: '2026-03-10T09:00:00.000Z', reversesJournalId: null, correctsJournalId: null, reversedBy: null,
            },
            source: null,
            openItem: null,
        });
        render(<JournalClient journal={journalRow('j1', { status: 'POSTED', number: 41 })} book={book} can={{ post: false, discard: false, reverse: true, postBlock: null }} />);
        expect(document.getElementById('erp-journal-reverse')).not.toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Trace line 1' }));
        const trace = document.getElementById('erp-line-trace') as HTMLElement;
        expect(within(trace).getByText('601 Rent').closest('a')?.getAttribute('href')).toBe('/t/acme/erp/ledger/accounts/acc-601');
        expect(within(trace).getByText('This line made no open item.')).toBeTruthy();
    });
});

describe('one account’s ledger', () => {
    it('shows brought forward, turnover, closing and each running balance on its side', () => {
        const ledger = {
            account: { id: 'acc-503', bookId: 'b1', code: '503', label: 'Bank', nature: 'ASSET', controlKind: 'NONE' },
            window: { from: '2026-03', to: '2026-03' },
            currencies: [
                { currency: 'EUR', openingDebit: '500.00', openingCredit: '0.00', debit: '0.00', credit: '1200.00', closingDebit: '0.00', closingCredit: '700.00' },
            ],
            items: [
                {
                    lineId: 'l2', lineNo: 2, journalId: 'j2', journalNumber: 41, kind: 'MANUAL', entryDate: '2026-03-10', documentDate: null,
                    currency: 'EUR', debit: '0.00', credit: '1200.00', balance: '-700.00', sourceAmount: '1200.00', sourceCurrency: 'EUR',
                    rate: null, documentRef: null, memo: 'Rent for March', reversesJournalId: null, correctsJournalId: null, source: null,
                },
            ],
            nextCursor: null,
        } as unknown as AccountLedgerWire;
        render(<AccountLedgerClient ledger={ledger} />);
        expect(screen.getByTestId('erp-account-ledger-opening-EUR').textContent).toContain('€500.00 Dr');
        expect(screen.getByTestId('erp-account-ledger-credit-EUR').textContent).toContain('€1,200.00');
        expect(screen.getByTestId('erp-account-ledger-closing-EUR').textContent).toContain('€700.00 Cr');
        fireEvent.click(screen.getByText('Rent for March'));
        expect(mockPush).toHaveBeenCalledWith('/t/acme/erp/journals/j2');
        expect(screen.getAllByText('€700.00 Cr').length).toBeGreaterThan(1);
    });
});
