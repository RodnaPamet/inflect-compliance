/**
 * The bank's transactions and matches (Inflect Business P20.3), rendered over
 * one book with a payment that fits an invoice.
 *
 *   1. The transaction list shows what is unmatched, the best suggestion and
 *      a match that already waits; a row opens the transaction.
 *   2. A suggestion says why it is proposed and what it leaves open, and is
 *      offered only to somebody the server lets propose, never while a match
 *      waits. A retry of the same proposal keeps its command id.
 *   3. A match made by hand shows the difference still to explain and is
 *      proposed only at zero, with the fee, the rate and the money kept on
 *      account in the body the route takes.
 *   4. A match offers exactly the steps the server says (`can`), names the
 *      version on screen, shows a refusal in the server's words, and is read
 *      again when somebody decided it meanwhile. Approving shows the new
 *      balance and the journal.
 *   5. Both languages hold every sentence these screens use.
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

jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), back: jest.fn(), forward: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/erp/bank/transactions',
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
        useCurrentUserId: () => 'u-ivo',
    };
});

const mockSwrStore = new Map<string, unknown>();
const mockSwrErrors = new Set<string>();
const mockSwrPaths: string[] = [];
const mockMutate = jest.fn();
const mockListeners = new Set<() => void>();
jest.mock('@/lib/hooks/use-tenant-swr', () => {
    const react = jest.requireActual('react') as typeof React;
    return {
        useTenantSWR: (path: string | null, options?: { fallbackData?: unknown }) => {
            const [, redraw] = react.useReducer((n: number) => n + 1, 0);
            react.useEffect(() => {
                mockListeners.add(redraw);
                return () => void mockListeners.delete(redraw);
            }, []);
            const mutate = react.useCallback(
                (next?: unknown) => {
                    mockMutate(path, next);
                    if (path && next !== undefined) {
                        mockSwrStore.set(path, next);
                        mockListeners.forEach((l) => l());
                    }
                    return Promise.resolve();
                },
                [path],
            );
            if (path) mockSwrPaths.push(path);
            return {
                data: path && mockSwrStore.has(path) ? mockSwrStore.get(path) : options?.fallbackData,
                error: path && mockSwrErrors.has(path) ? new Error('refused') : undefined,
                isLoading: false,
                isValidating: false,
                mutate,
            };
        },
    };
});

jest.mock('@/components/ui/user-combobox', () => {
    const members = { data: [{ id: 'u-ana', name: 'Ana Petrova', email: 'ana@example.test' }, { id: 'u-ivo', name: 'Ivo Dimitrov', email: 'ivo@example.test' }] };
    return { useTenantMembers: () => members };
});

const mockApiGet = jest.fn();
jest.mock('@/lib/api-client', () => ({ ...jest.requireActual('@/lib/api-client'), apiGet: (url: string) => mockApiGet(url) }));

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

import fs from 'node:fs';
import path from 'node:path';
import { BankMatchesClient } from '@/app/t/[tenantSlug]/(app)/erp/bank/matches/BankMatchesClient';
import { MatchSheet } from '@/app/t/[tenantSlug]/(app)/erp/bank/matches/MatchSheet';
import { BankTransactionsClient } from '@/app/t/[tenantSlug]/(app)/erp/bank/transactions/BankTransactionsClient';
import { TransactionSheet } from '@/app/t/[tenantSlug]/(app)/erp/bank/transactions/TransactionSheet';
import { BANK_MATCH_REASONS, BANK_REJECTION_CODES, BANK_TARGET_KINDS, BANK_UNMATCH_CODES } from '@/lib/erp/bank-match-codes';
import {
    BANK_MATCH_FILTERS,
    BANK_WORK_STATES,
    HAND_LINE_KINDS,
    bankMatchesPath,
    bankMovementsPath,
    bankSuggestionsPath,
    type BankMatchWire,
    type BankMovementRow,
    type BankSuggestionWire,
} from '@/lib/erp/bank-match-ui';
import en from '../../messages/en.json';
import bg from '../../messages/bg.json';

const BOOK = { id: 'b1', code: 'MAIN', entityLabel: 'Acme Ltd', status: 'OPEN' };
const ACCOUNTS = [{ id: 'ba1', name: 'Main account •••• 1234' }];

function movement(id: string, over: Partial<BankMovementRow> = {}): BankMovementRow {
    return {
        id, bankAccountId: 'ba1', bookingDay: '2026-03-10', valueDay: '2026-03-10', amount: '100.00', signedMinor: 10000, currency: 'EUR',
        externalId: `EXT-${id}`, reference: 'INV-7', source: 'STATEMENT', narrative: null, payer: 'Borya OOD', payerAccountTail: '9876',
        remaining: '100.00', matched: false, pendingMatchIds: [], suggestion: { certainty: 'STRONG', kind: 'ITEMS' }, ...over,
    } as BankMovementRow;
}
function suggestion(over: Partial<BankSuggestionWire> = {}): BankSuggestionWire {
    return {
        kind: 'ITEMS', certainty: 'STRONG', score: 90, reasons: ['REFERENCE', 'AMOUNT_PARTIAL'], transferMovementId: null, returnsMatchId: null,
        items: [
            {
                openItemId: 'oi1', amount: '100.00', documentRef: 'INV-7', counterpartyKind: 'CUSTOMER', counterpartyId: 'c1', counterpartyName: 'Borya OOD',
                dueDay: '2026-03-20', open: '120.00', leavesOpen: '20.00',
            },
        ],
        onAccount: null, ...over,
    } as BankSuggestionWire;
}
function match(over: Partial<BankMatchWire> = {}): BankMatchWire {
    const { matched: _m, pendingMatchIds: _p, suggestion: _s, ...core } = movement('m1');
    return {
        id: 'k1', bookId: 'b1', status: 'PROPOSED', source: 'PERSON', proposedByUserId: 'u-ana', reasons: ['REFERENCE'], score: 90, entryDay: '2026-03-10', currency: 'EUR', cash: '100.00', note: null,
        movements: [{ ...core, bankAccountLabel: 'Main account', taken: '100.00', rate: '1', inBookCurrency: '100.00', unmatchedAfter: '0.00' }],
        targets: [
            {
                kind: 'OPEN_ITEM', amount: '100.00', openItemId: 'oi1', documentRef: 'INV-7', counterpartyKind: 'CUSTOMER', counterpartyId: 'c1', counterpartyName: 'Borya OOD',
                accountCode: '411', accountLabel: 'Customers', returnsMatchId: null, openNow: '120.00', openAfter: '20.00',
            },
        ],
        bankBalances: [{ bankAccountId: 'ba1', label: 'Main account', before: '500.00', after: '600.00' }],
        references: { documents: ['INV-7'], payments: ['EXT-m1'], fiscalReceipt: null, filingStatus: 'NOT_PROVEN' },
        decidedByUserId: null, decidedAt: null, decidedAlone: false, rejectionCode: null, journalId: null, unmatch: null, reversalJournalId: null, returnedByMatchId: null,
        version: 4, createdAt: '2026-03-11T08:00:00.000Z', can: { decide: false, withdraw: false, requestUnmatch: false, decideUnmatch: false }, ...over,
    } as unknown as BankMatchWire;
}

function respond(status: number, body: unknown) {
    return Promise.resolve({ ok: status < 400, status, json: () => Promise.resolve(body), text: () => Promise.resolve(JSON.stringify(body)) } as Response);
}

let fetchMock: jest.Mock;
beforeEach(() => {
    mockSwrStore.clear();
    mockSwrErrors.clear();
    mockSwrPaths.length = 0;
    mockMutate.mockClear();
    mockApiGet.mockReset();
    mockApiGet.mockImplementation((url: string) =>
        Promise.resolve({ items: url.includes('/erp/customers') ? [{ id: 'c1', legalName: 'Borya OOD' }] : [{ id: 's1', legalName: 'Doma AD' }], nextCursor: null }),
    );
    window.history.replaceState(null, '', '/t/acme/erp/bank/transactions');
    fetchMock = jest.fn();
    global.fetch = fetchMock as unknown as typeof fetch;
});

function sentBody(call = 0): Record<string, unknown> {
    return JSON.parse(String((fetchMock.mock.calls[call][1] as RequestInit).body)) as Record<string, unknown>;
}
const byId = (id: string) => document.getElementById(id) as HTMLElement;
async function click(element: HTMLElement) {
    await act(async () => {
        fireEvent.click(element);
    });
}
function type(id: string, value: string) {
    fireEvent.change(byId(id), { target: { value } });
}
function choose(id: string, value: string) {
    fireEvent.change(screen.getByTestId(id), { target: { value } });
}

describe('the transaction list', () => {
    const rows = [
        movement('m1'),
        movement('m2', { payer: 'Vesta EOOD', remaining: '40.00', suggestion: { certainty: 'TIED', kind: 'ITEMS' } }),
        movement('m3', { payer: 'Gama AD', pendingMatchIds: ['k9'] }),
    ];
    const props = {
        books: [BOOK], initialBookId: 'b1', initialAccounts: ACCOUNTS, initial: { bookId: 'b1', matchingActive: true, items: rows, nextCursor: null },
        initialPath: bankMovementsPath('b1', {}), serverFilters: {}, mayPropose: true, mayCorrect: false, initialTransactionId: null,
    };

    it('shows how sure the best suggestion is, and links a match that already waits', () => {
        render(<BankTransactionsClient {...props} />);
        expect(screen.getByText('Likely')).toBeTruthy();
        expect(screen.getByText('Tied: choose')).toBeTruthy();
        expect(screen.getByText('Waiting for approval').closest('a')?.getAttribute('href')).toBe('/t/acme/erp/bank/matches?match=k9');
        expect(screen.getByText('€40.00')).toBeTruthy();
    });

    it('opens a row beside the list and keeps it in the address', async () => {
        mockSwrStore.set(bankSuggestionsPath('m1'), { movement: movement('m1'), bookCurrency: 'EUR', itemsTruncated: false, suggestions: [suggestion()] });
        render(<BankTransactionsClient {...props} />);
        await click(screen.getByText('Borya OOD'));
        expect(byId('erp-bank-transaction')).not.toBeNull();
        expect(window.location.search).toBe('?transaction=m1');
    });

    it('says so when the book has no transaction left to match', () => {
        render(<BankTransactionsClient {...props} initial={{ ...props.initial, items: [] }} />);
        expect(screen.getByText('Everything is matched')).toBeTruthy();
    });
});

describe('one transaction and its suggestions', () => {
    const open = (over: { row?: BankMovementRow; mayPropose?: boolean; mayCorrect?: boolean; mayRepeat?: BankMovementRow[]; suggestions?: BankSuggestionWire[]; onProposed?: () => void } = {}) => {
        const row = over.row ?? movement('m1');
        mockSwrStore.set(bankSuggestionsPath('m1'), { movement: row, bookCurrency: 'EUR', itemsTruncated: false, suggestions: over.suggestions ?? [suggestion()], mayRepeat: over.mayRepeat ?? [] });
        render(
            <TransactionSheet transactionId="m1" bookId="b1" row={row} accounts={ACCOUNTS} mayPropose={over.mayPropose ?? true} mayCorrect={over.mayCorrect ?? false} onClose={jest.fn()} onProposed={over.onProposed ?? jest.fn()} />,
        );
    };

    it('says why each match is proposed and what it leaves open', () => {
        open();
        const card = within(screen.getByTestId('erp-bank-suggestion-0'));
        expect(card.getByText('The bank’s reference names this document')).toBeTruthy();
        expect(card.getByText('The amount is less than what is open')).toBeTruthy();
        expect(card.getByText(/leaves €20.00 open/)).toBeTruthy();
        expect(card.getByText('Likely')).toBeTruthy();
    });

    it('reads a payment to a supplier without minus signs', () => {
        const bill = { ...suggestion().items[0], amount: '-30.00', open: '-45.00', leavesOpen: '-15.00', counterpartyKind: 'SUPPLIER' as const };
        open({ row: movement('m1', { amount: '-30.00', signedMinor: -3000, remaining: '-30.00' }), suggestions: [suggestion({ items: [bill] })] });
        expect(screen.getByTestId('erp-bank-suggestion-0').textContent).toContain('Pays €30.00 · leaves €15.00 open');
    });

    it('offers nothing to somebody who may not propose', () => {
        open({ mayPropose: false });
        expect(screen.getByTestId('erp-bank-suggestion-0')).toBeTruthy();
        expect(byId('erp-bank-suggestion-act-0')).toBeNull();
        expect(byId('erp-bank-match-by-hand')).toBeNull();
    });

    it('offers no suggestion while a match for the transaction waits, and links it', () => {
        open({ row: movement('m1', { pendingMatchIds: ['k9'] }) });
        expect(byId('erp-bank-suggestion-act-0')).toBeNull();
        expect(within(byId('erp-bank-transaction-waiting')).getByRole('link').getAttribute('href')).toBe('/t/acme/erp/bank/matches?match=k9');
    });

    it('proposes the suggestion as it stands, and a retry keeps the command id', async () => {
        const onProposed = jest.fn();
        open({ onProposed });
        fetchMock.mockReturnValueOnce(Promise.reject(new Error('offline')));
        await click(byId('erp-bank-suggestion-act-0'));
        expect(byId('erp-bank-transaction-error').textContent).toContain('The match could not be proposed.');
        fetchMock.mockReturnValueOnce(respond(201, { match: match({ id: 'k5' }), replayed: false }));
        await click(byId('erp-bank-suggestion-act-0'));
        expect(fetchMock.mock.calls[1][0]).toBe('/api/t/acme/erp/books/b1/bank-matches');
        const { commandId, ...body } = sentBody(1);
        expect(body).toEqual({ movements: [{ movementId: 'm1' }], targets: [{ kind: 'OPEN_ITEM', openItemId: 'oi1', amount: '100.00' }] });
        expect(commandId).toBe(sentBody(0).commandId);
        expect(onProposed).toHaveBeenCalledTimes(1);
        expect(within(byId('erp-bank-transaction-waiting')).getByRole('link').getAttribute('href')).toBe('/t/acme/erp/bank/matches?match=k5');
        expect(byId('erp-bank-suggestion-act-0')).toBeNull();
    });

    it('shows the server’s refusal in its own words', async () => {
        open();
        fetchMock.mockReturnValueOnce(respond(409, { error: { message: 'The period 2026-03 is closed.', details: { reason: 'ERP_PERIOD_NOT_OPEN' } } }));
        await click(byId('erp-bank-suggestion-act-0'));
        expect(byId('erp-bank-transaction-error').textContent).toContain('The period 2026-03 is closed.');
    });

    it('writes both sides of a transfer in a foreign currency at one rate', async () => {
        open({ row: movement('m1', { currency: 'USD' }), suggestions: [suggestion({ kind: 'TRANSFER', items: [], reasons: ['OWN_ACCOUNTS'], transferMovementId: 'm2' })] });
        await click(byId('erp-bank-suggestion-act-0'));
        expect(fetchMock).not.toHaveBeenCalled();
        type('erp-bank-suggestion-rate-0', '0.92');
        fetchMock.mockReturnValueOnce(respond(201, { match: match(), replayed: false }));
        await click(byId('erp-bank-suggestion-act-0'));
        expect(sentBody()).toMatchObject({ movements: [{ movementId: 'm1', rate: '0.92' }, { movementId: 'm2', rate: '0.92' }], targets: [] });
    });

    it('lets an approver say it repeats another transaction, and then leaves it', async () => {
        const onProposed = jest.fn();
        open({ mayCorrect: true, mayRepeat: [movement('m9')], onProposed });
        expect(screen.getByText('Counted twice?')).toBeTruthy();
        fetchMock.mockReturnValueOnce(respond(200, { replayed: false }));
        await click(byId('erp-bank-transaction-repeats-m9'));
        expect(fetchMock.mock.calls[0][0]).toBe('/api/t/acme/erp/bank-movements/m1/duplicate');
        expect(sentBody()).toEqual({ duplicateOfMovementId: 'm9' });
        expect(onProposed).toHaveBeenCalled();
    });

    it.each([['not an approver', { mayCorrect: false }], ['part of it is matched', { mayCorrect: true, row: movement('m1', { remaining: '1.00' }) }]])(
        'does not offer it: %s', (_why, over) => {
            open({ ...over, mayRepeat: [movement('m9')] });
            expect(byId('erp-bank-transaction-repeats')).toBeNull();
        });

    it('still lets a person match by hand while suggestions are not available', () => {
        const row = movement('m1');
        mockSwrErrors.add(bankSuggestionsPath('m1'));
        render(<TransactionSheet transactionId="m1" bookId="b1" row={row} accounts={ACCOUNTS} mayPropose mayCorrect={false} onClose={jest.fn()} onProposed={jest.fn()} />);
        expect(byId('erp-bank-suggestions-none')).not.toBeNull();
        expect(byId('erp-bank-match-by-hand')).not.toBeNull();
    });
});

describe('a match made by hand', () => {
    const openHand = async (row = movement('m1'), suggestions: BankSuggestionWire[] = []) => {
        const item = (id: string, party: string, owed: string, ref: string) => ({
            id, counterpartyId: party, documentRef: ref, entryDay: '2026-03-01', dueDay: '2026-03-20', currency: 'EUR', owed,
        });
        const account = (code: string, label: string, over = {}) => ({ code, label, restricted: false, requiredDimensions: [], ...over });
        mockSwrStore.set(bankSuggestionsPath('m1'), { movement: row, bookCurrency: 'EUR', itemsTruncated: false, suggestions, mayRepeat: [] });
        mockSwrStore.set('/erp/books/b1', { periods: [{ periodCode: '2026-03', currency: 'EUR' }] });
        mockSwrStore.set('/erp/books/b1/open-items?counterparty=CUSTOMER', { items: [{ ...item('oi1', 'c1', '103.00', 'INV-7'), counterparty: 'CUSTOMER' }] });
        mockSwrStore.set('/erp/books/b1/open-items?counterparty=SUPPLIER', { items: [{ ...item('oi2', 's1', '30.00', 'BILL-2'), counterparty: 'SUPPLIER' }] });
        mockSwrStore.set('/erp/books/b1/accounts?kind=POSTING&controlKind=NONE', { items: [account('629', 'Bank fees'), account('604', 'Payroll', { restricted: true })] });
        mockSwrStore.set('/erp/books/b1/accounts?kind=POSTING&controlKind=RECEIVABLE', { items: [account('411', 'Customers')] });
        mockSwrStore.set('/erp/books/b1/accounts?kind=POSTING&controlKind=PAYABLE', { items: [account('401', 'Suppliers')] });
        render(<TransactionSheet transactionId="m1" bookId="b1" row={row} accounts={ACCOUNTS} mayPropose mayCorrect={false} onClose={jest.fn()} onProposed={jest.fn()} />);
        if (suggestions.length === 0) await click(byId('erp-bank-match-by-hand'));
    };
    const proposeButton = () => byId('erp-bank-hand-propose') as HTMLButtonElement;

    it('is proposed only when the difference is zero, and sends the items and the fee', async () => {
        await openHand();
        expect(proposeButton().disabled).toBe(true);
        choose('erp-bank-hand-add-item', 'oi1');
        type('erp-bank-hand-item-amount-0', '103.00');
        expect(byId('erp-bank-hand-totals').textContent).toContain('-€3.00');
        expect(proposeButton().disabled).toBe(true);
        choose('erp-bank-hand-add-line', 'FEE');
        expect((byId('erp-bank-hand-line-amount-0') as HTMLInputElement).value).toBe('3.00');
        expect(byId('erp-bank-hand-totals').textContent).toContain('€0.00');
        expect(proposeButton().disabled).toBe(false);

        await click(proposeButton());
        expect(fetchMock).not.toHaveBeenCalled();
        expect(byId('erp-bank-hand-error').textContent).toBe('Choose a ledger account for each line.');
        // An account the person may not post to is not offered.
        expect(within(screen.getByTestId('erp-bank-hand-line-account-0')).queryByText(/Payroll/)).toBeNull();
        choose('erp-bank-hand-line-account-0', '629');
        type('erp-bank-hand-receipt', 'FB-55');

        fetchMock.mockReturnValueOnce(Promise.reject(new Error('offline')));
        await click(proposeButton());
        fetchMock.mockReturnValueOnce(respond(201, { match: match({ id: 'k7' }), replayed: false }));
        await click(proposeButton());
        const { commandId, ...body } = sentBody(1);
        expect(commandId).toBe(sentBody(0).commandId);
        expect(body).toEqual({
            movements: [{ movementId: 'm1' }],
            targets: [
                { kind: 'OPEN_ITEM', openItemId: 'oi1', amount: '103.00' },
                { kind: 'FEE', accountCode: '629', amount: '-3.00' },
            ],
            fiscalReceiptRef: 'FB-55',
        });
        expect(within(byId('erp-bank-transaction-waiting')).getByRole('link').getAttribute('href')).toBe('/t/acme/erp/bank/matches?match=k7');
    });

    it('nets a customer’s invoice against a supplier’s bill, and says what each keeps open', async () => {
        await openHand(movement('m1', { remaining: '80.00' }));
        choose('erp-bank-hand-add-item', 'oi1');
        type('erp-bank-hand-item-amount-0', '100');
        choose('erp-bank-hand-add-item', 'oi2');
        expect((byId('erp-bank-hand-item-amount-1') as HTMLInputElement).value).toBe('20.00');
        const [invoice, bill] = screen.getAllByTestId('erp-bank-hand-item');
        expect(invoice.textContent).toContain('leaves €3.00 open');
        expect(bill.textContent).toContain('leaves €10.00 open');
        fetchMock.mockReturnValueOnce(respond(201, { match: match(), replayed: false }));
        await click(proposeButton());
        expect(sentBody().targets).toEqual([
            { kind: 'OPEN_ITEM', openItemId: 'oi1', amount: '100.00' },
            { kind: 'OPEN_ITEM', openItemId: 'oi2', amount: '-20.00' },
        ]);
    });

    it('keeps money on account for a named customer', async () => {
        await openHand();
        choose('erp-bank-hand-add-line', 'ON_ACCOUNT');
        await click(proposeButton());
        expect(byId('erp-bank-hand-error').textContent).toBe('Choose whose money is kept on account.');
        choose('erp-bank-hand-line-party-0', 'CUSTOMER:c1');
        choose('erp-bank-hand-line-account-0', '411');
        fetchMock.mockReturnValueOnce(respond(201, { match: match(), replayed: false }));
        await click(proposeButton());
        expect(sentBody().targets).toEqual([{ kind: 'ON_ACCOUNT', accountCode: '411', amount: '100.00', customerId: 'c1' }]);
    });

    it('asks a foreign transaction for a rate and offers the exchange difference only there', async () => {
        await openHand();
        expect(within(screen.getByTestId('erp-bank-hand-add-line')).queryByText('Exchange difference')).toBeNull();
        expect(byId('erp-bank-hand-rate')).toBeNull();
    });

    it('completes a foreign suggestion by hand with its rate and exchange difference', async () => {
        const usd = movement('m1', { currency: 'USD', remaining: '110.00', amount: '110.00' });
        await openHand(usd, [suggestion({ reasons: ['CURRENCY_DIFFERS'], items: [{ ...suggestion().items[0], amount: '103.00', open: '103.00', leavesOpen: '0.00' }] })]);
        await click(byId('erp-bank-suggestion-act-0'));
        expect(proposeButton().disabled).toBe(true);
        type('erp-bank-hand-rate', '0.95');
        choose('erp-bank-hand-add-line', 'FX_DIFFERENCE');
        choose('erp-bank-hand-line-account-0', '629');
        fetchMock.mockReturnValueOnce(respond(201, { match: match(), replayed: false }));
        await click(proposeButton());
        expect(sentBody()).toMatchObject({
            movements: [{ movementId: 'm1', rate: '0.95' }],
            targets: [
                { kind: 'OPEN_ITEM', openItemId: 'oi1', amount: '103.00' },
                { kind: 'FX_DIFFERENCE', accountCode: '629', amount: '1.50' },
            ],
        });
    });
});

describe('the match list', () => {
    it('shows who proposed each match and opens the one the address names', () => {
        const row = {
            id: 'k1', status: 'PROPOSED', source: 'PERSON', proposedByUserId: 'u-ana', reasons: ['REFERENCE'], score: 90, entryDay: '2026-03-10', currency: 'EUR', cash: '100.00',
            journalId: null, version: 4, createdAt: '2026-03-11T08:00:00.000Z', documents: ['INV-7'], kinds: ['OPEN_ITEM'], movementCount: 1, targetCount: 1,
        };
        mockSwrStore.set('/erp/bank-matches/k1', match());
        render(
            <BankMatchesClient
                books={[BOOK]}
                initialBookId="b1"
                initial={{ items: [row], nextCursor: null } as never}
                initialPath={bankMatchesPath('b1', {})}
                serverFilters={{}}
                initialMatchId="k1"
            />,
        );
        expect(bankMatchesPath('b1', {})).toContain('status=PROPOSED');
        expect(screen.getByText('Ana Petrova')).toBeTruthy();
        expect(byId('erp-bank-match')).not.toBeNull();
    });
});

describe('one match', () => {
    const names = (id: string | null) => (id === 'u-ana' ? 'Ana Petrova' : 'a member');
    const show = (m: BankMatchWire, onChanged = jest.fn()) => {
        mockSwrStore.set('/erp/bank-matches/k1', m);
        render(<MatchSheet matchId="k1" nameOf={names} onClose={jest.fn()} onOpenMatch={jest.fn()} onChanged={onChanged} />);
        return onChanged;
    };
    const steps = ['approve', 'reject', 'withdraw', 'unmatch', 'approve-unmatch', 'decline-unmatch'];
    const offered = () => steps.filter((s) => byId(`erp-bank-match-${s}`) !== null);

    it('shows the evidence, what stays open, the balance and three references that prove no filing', () => {
        show(match());
        expect(byId('erp-bank-match-reasons').textContent).toContain('The bank’s reference names this document');
        expect(screen.getByTestId('erp-bank-match-target').textContent).toContain('€120.00 open now, €20.00 stays open after approval');
        expect(byId('erp-bank-match-balances').textContent).toContain('€500.00 before, €600.00 after');
        const references = byId('erp-bank-match-references').textContent;
        expect(references).toContain('InvoiceINV-7');
        expect(references).toContain('PaymentEXT-m1');
        expect(references).toContain('Fiscal receiptNone given');
        expect(references).toContain('A bank match proves no filing.');
    });

    it.each([
        [match({ can: { decide: true, withdraw: false, requestUnmatch: false, decideUnmatch: false } }), ['approve', 'reject']],
        [match({ status: 'APPROVED', bankBalances: null, can: { decide: false, withdraw: false, requestUnmatch: true, decideUnmatch: false } }), ['unmatch']],
        [match({ status: 'UNMATCH_REQUESTED', bankBalances: null, can: { decide: false, withdraw: false, requestUnmatch: false, decideUnmatch: true } }), ['approve-unmatch', 'decline-unmatch']],
        [match({ can: { decide: false, withdraw: true, requestUnmatch: false, decideUnmatch: false } }), ['withdraw']],
        // One person may do both here: their own match is approved or taken back, never rejected.
        [match({ can: { decide: true, withdraw: true, requestUnmatch: false, decideUnmatch: false } }), ['approve', 'withdraw']],
        [match(), []],
    ])('offers exactly the steps the server lets this person take (%#)', (m, expected) => {
        show(m);
        expect(offered()).toEqual(expected);
    });

    it('says when one person prepared, approved and undid it', () => {
        show(match({
            status: 'UNMATCHED', proposedByUserId: 'u-ana', decidedByUserId: 'u-ana', decidedAt: '2026-03-12T08:00:00.000Z', decidedAlone: true, bankBalances: null, journalId: 'j9', reversalJournalId: 'j10',
            unmatch: { code: 'WRONG_ITEM', day: '2026-03-13', requestedByUserId: 'u-ana', requestedAt: '2026-03-13T08:00:00.000Z', decidedByUserId: 'u-ana', decidedAt: '2026-03-13T09:00:00.000Z', decidedAlone: true },
        }));
        expect(document.body.textContent).toContain('Prepared and approved by Ana Petrova on');
        expect(document.body.textContent).toContain('Unmatch asked for and approved by Ana Petrova on');
        expect(document.body.textContent).not.toContain('Unmatch approved by');
    });

    it('tells the person who proposed a match that somebody else decides it', () => {
        show(match({ proposedByUserId: 'u-ivo' }));
        expect(byId('erp-bank-match-waiting').textContent).toBe('You asked for this. Somebody else has to decide it.');
    });

    const decidable = match({ can: { decide: true, withdraw: false, requestUnmatch: false, decideUnmatch: false } });

    it('approves with the version on screen, then shows the new balances and the journal', async () => {
        const onChanged = show(decidable);
        const approved = match({
            status: 'APPROVED', version: 5, bankBalances: null, journalId: 'j9', decidedByUserId: 'u-ivo', decidedAt: '2026-03-12T08:00:00.000Z',
            targets: [{ ...match().targets[0], openNow: '20.00', openAfter: null }],
        });
        fetchMock.mockReturnValueOnce(respond(200, { match: approved, replayed: false }));
        await click(byId('erp-bank-match-approve'));
        await click(byId('erp-bank-match-confirm'));
        expect(fetchMock.mock.calls[0][0]).toBe('/api/t/acme/erp/bank-matches/k1/approve');
        expect(sentBody()).toEqual({ expectedVersion: 4 });
        expect(byId('erp-bank-match-balances').textContent).toContain('New bank balance in the books');
        expect(byId('erp-bank-match-balances').textContent).toContain('€600.00 after');
        expect(screen.getByTestId('erp-bank-match-target').textContent).toContain('€20.00 is open now');
        expect(byId('erp-bank-match-journal').getAttribute('href')).toBe('/t/acme/erp/journals/j9');
        expect(offered()).toEqual([]);
        expect(onChanged).toHaveBeenCalled();
    });

    it('rejects only with a reason', async () => {
        show(decidable);
        await click(byId('erp-bank-match-reject'));
        await click(byId('erp-bank-match-confirm'));
        expect(byId('erp-bank-match-step-error').textContent).toBe('Choose a reason.');
        choose('erp-bank-match-code', 'WRONG_AMOUNT');
        fetchMock.mockReturnValueOnce(respond(200, { match: match({ status: 'REJECTED' }), replayed: false }));
        await click(byId('erp-bank-match-confirm'));
        expect(fetchMock.mock.calls[0][0]).toBe('/api/t/acme/erp/bank-matches/k1/reject');
        expect(sentBody()).toEqual({ expectedVersion: 4, rejectionCode: 'WRONG_AMOUNT' });
    });

    it('lets the person who proposed a match withdraw it, with a reason', async () => {
        show(match({ proposedByUserId: 'u-ivo', can: { decide: false, withdraw: true, requestUnmatch: false, decideUnmatch: false } }));
        expect(byId('erp-bank-match-waiting')).not.toBeNull();
        await click(byId('erp-bank-match-withdraw'));
        await click(byId('erp-bank-match-confirm'));
        expect(byId('erp-bank-match-step-error').textContent).toBe('Choose a reason.');
        choose('erp-bank-match-code', 'WRONG_ITEM');
        fetchMock.mockReturnValueOnce(respond(200, { match: match({ status: 'REJECTED' }), replayed: false }));
        await click(byId('erp-bank-match-confirm'));
        expect(fetchMock.mock.calls[0][0]).toBe('/api/t/acme/erp/bank-matches/k1/reject');
        expect(sentBody()).toEqual({ expectedVersion: 4, rejectionCode: 'WRONG_ITEM' });
        expect(byId('erp-bank-match-notice').textContent).toContain('withdrawn');
        expect(offered()).toEqual([]);
    });

    it('asks to unmatch with a reason and a day', async () => {
        show(match({ status: 'APPROVED', bankBalances: null, can: { decide: false, withdraw: false, requestUnmatch: true, decideUnmatch: false } }));
        await click(byId('erp-bank-match-unmatch'));
        choose('erp-bank-match-code', 'WRONG_ACCOUNT');
        fireEvent.change(screen.getByTestId('erp-bank-match-unmatch-day'), { target: { value: '2026-03-15' } });
        fetchMock.mockReturnValueOnce(respond(200, { match: match({ status: 'UNMATCH_REQUESTED' }), replayed: false }));
        await click(byId('erp-bank-match-confirm'));
        expect(fetchMock.mock.calls[0][0]).toBe('/api/t/acme/erp/bank-matches/k1/unmatch');
        expect(sentBody()).toEqual({ expectedVersion: 4, unmatchCode: 'WRONG_ACCOUNT', unmatchDay: '2026-03-15' });
    });

    it.each([
        ['approve-unmatch', 'APPROVE'],
        ['decline-unmatch', 'DECLINE'],
    ])('decides an unmatch request (%s)', async (button, decision) => {
        show(match({ status: 'UNMATCH_REQUESTED', bankBalances: null, can: { decide: false, withdraw: false, requestUnmatch: false, decideUnmatch: true } }));
        await click(byId(`erp-bank-match-${button}`));
        fetchMock.mockReturnValueOnce(respond(200, { match: match({ status: 'APPROVED' }), replayed: false }));
        await click(byId('erp-bank-match-confirm'));
        expect(fetchMock.mock.calls[0][0]).toBe('/api/t/acme/erp/bank-matches/k1/unmatch-decision');
        expect(sentBody()).toEqual({ expectedVersion: 4, decision });
    });

    it('shows a self-approval refusal in the server’s words', async () => {
        show(decidable);
        const sentence = 'A bank match is decided by somebody other than the person who asked for it.';
        fetchMock.mockReturnValueOnce(respond(403, { error: { message: sentence, details: { reason: 'ERP_BANK_SELF_APPROVAL' } } }));
        await click(byId('erp-bank-match-approve'));
        await click(byId('erp-bank-match-confirm'));
        expect(byId('erp-bank-match-step-error').textContent).toBe(sentence);
    });

    it.each(['ERP_STALE_VERSION', 'ERP_BANK_MATCH_DECIDED'])('reads the match again after %s and says so', async (reason) => {
        const onChanged = show(decidable);
        fetchMock.mockReturnValueOnce(respond(409, { error: { message: 'Changed.', details: { reason } } }));
        await click(byId('erp-bank-match-approve'));
        await click(byId('erp-bank-match-confirm'));
        expect(byId('erp-bank-match-notice').textContent).toContain('This match changed in the meantime.');
        expect(mockMutate).toHaveBeenCalledWith('/erp/bank-matches/k1', undefined);
        expect(onChanged).toHaveBeenCalled();
        expect(byId('erp-bank-match-confirm')).toBeNull();
    });
});

describe('the copy', () => {
    type Tree = { [key: string]: string | Tree };
    const leaves = (tree: Tree, at = ''): string[] => Object.entries(tree).flatMap(([k, v]) => (typeof v === 'string' ? [`${at}${k}`] : leaves(v, `${at}${k}.`)));
    const work = (m: unknown) => (m as { modules: { erp: { bankWork: Tree; bankNav: Tree } } }).modules.erp;

    it('is the same set of sentences in both languages', () => {
        expect(leaves(work(bg).bankWork)).toEqual(leaves(work(en).bankWork));
        expect(leaves(work(bg).bankNav)).toEqual(leaves(work(en).bankNav));
    });

    it('holds every sentence the screens name', () => {
        const dir = path.resolve(__dirname, '../../src/app/t/[tenantSlug]/(app)/erp/bank');
        const sources = ['transactions', 'matches'].flatMap((d) => fs.readdirSync(path.join(dir, d)).map((f) => fs.readFileSync(path.join(dir, d, f), 'utf8')));
        const known = new Set(leaves(work(en).bankWork));
        const named = sources.flatMap((s) => [...s.matchAll(/'erp\.bankWork\.([\w.]+)'/g)].map((m) => m[1]));
        expect(named.length).toBeGreaterThan(50);
        expect([...new Set(named)].filter((key) => !known.has(key))).toEqual([]);
        // Sentences chosen by a value the server returns.
        const byValue = [
            ...BANK_MATCH_REASONS.map((v) => `transactions.reason.${v}`),
            ...['STRONG', 'UNSURE', 'TIED'].map((v) => `transactions.certainty.${v}`),
            ...HAND_LINE_KINDS.map((v) => `transactions.lineKind.${v}`),
            ...BANK_WORK_STATES.map((v) => `transactions.state.${v}`),
            ...BANK_MATCH_FILTERS.map((v) => `matches.status.${v}`),
            ...BANK_TARGET_KINDS.map((v) => `matches.targetKind.${v}`),
            ...BANK_REJECTION_CODES.map((v) => `matches.rejection.${v}`),
            ...BANK_UNMATCH_CODES.map((v) => `matches.unmatchReason.${v}`),
        ];
        expect(byValue.filter((key) => !known.has(key))).toEqual([]);
    });
});
