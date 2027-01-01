/**
 * Finance's issue screens (Inflect Business P07.3c), rendered over one entry
 * of an accepted €4,800 quote and a synthetic book.
 *
 *   1. The issue dialog offers the books that take writes, sends the entry's
 *      version and one command id per opening, and says what the attempt
 *      settled as. A lost answer is sent again under the SAME id, which the
 *      server replays rather than issue twice.
 *   2. An attempt whose outcome is unknown is shown, blocks issuing again,
 *      and is reconciled from the book: a candidate carrying the attempt's tag
 *      is chosen and linked with the attempt's version; an answer the book
 *      does not bear out is shown with its reason and nothing is recorded.
 *   3. The invoice's standing shows payment with its source and age (stale,
 *      never a zero), delivery, void and dispute; reads the balance from the
 *      book; records and corrects a balance check; and offers only the fact
 *      kinds the server would take.
 *   4. An invoice ERP also issued is named, with its amount only when the
 *      server sent one, and settled by one of the server's choices.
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

jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), back: jest.fn(), forward: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/crm/finance',
    useSearchParams: () => new URLSearchParams(''),
}));

// Stable, as the provider's are (memoised on the slug): the preview effect depends on them.
jest.mock('@/lib/tenant-context-provider', () => {
    const context = { tenantSlug: 'acme', userId: 'u-ana' };
    const href = (path: string) => `/t/acme${path}`;
    const apiUrl = (path: string) => `/api/t/acme${path}`;
    return {
        ...jest.requireActual('@/lib/tenant-context-provider'),
        useTenantContext: () => context,
        useTenantHref: () => href,
        useTenantApiUrl: () => apiUrl,
    };
});

/** What a read of a path returns, and every path read again. */
const mockSwrStore = new Map<string, unknown>();
const mockRereads: string[] = [];
jest.mock('@/lib/hooks/use-tenant-swr', () => {
    const { useReducer } = jest.requireActual('react') as typeof import('react');
    return {
        useTenantSWR: (path: string | null) => {
            const [, reread] = useReducer((n: number) => n + 1, 0);
            return {
                data: path && mockSwrStore.has(path) ? mockSwrStore.get(path) : undefined,
                error: undefined,
                isLoading: false,
                isValidating: false,
                mutate: () => {
                    if (path) mockRereads.push(path);
                    reread();
                    return Promise.resolve();
                },
            };
        },
    };
});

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
        <select
            data-testid={id}
            value={selected?.value ?? '__none'}
            onChange={(e) => setSelected(options.find((o) => o.value === e.target.value) ?? null)}
        >
            <option value="__none">—</option>
            {options.map((o) => (
                <option key={o.value} value={o.value}>
                    {o.label}
                </option>
            ))}
        </select>
    ),
}));

// The accepted lines are the quote screens' table, tested there.
jest.mock('@/app/t/[tenantSlug]/(app)/crm/quotes/QuoteLinesTable', () => ({
    QuoteLinesTable: () => <div data-testid="quote-lines" />,
}));

jest.mock('@/components/ui/tooltip', () => ({
    __esModule: true,
    Tooltip: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    TooltipProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    InfoTooltip: ({ content }: { content: string }) => <span>{content}</span>,
    DynamicTooltipWrapper: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

import { IntentSheet } from '@/app/t/[tenantSlug]/(app)/crm/finance/IntentSheet';
import { BOOK_CONNECTIONS_PATH } from '@/app/t/[tenantSlug]/(app)/crm/finance/accounting/accounting-links-ui';
import {
    attemptCandidatesPath,
    type AttemptWire,
    type CandidatesWire,
    type ConnectionWire,
    type ErpInvoiceWire,
    type FactWire,
    type IntentDetailWire,
    type IntentWire,
    type LinkWire,
    type ObservationWire,
    type StatusWire,
} from '@/app/t/[tenantSlug]/(app)/crm/finance/finance-ui';
import { formatQuoteMinor } from '@/app/t/[tenantSlug]/(app)/crm/quotes/quote-ui';

const eur = (minor: number) => formatQuoteMinor(minor, 'EUR', 'en');

function intent(over: Partial<IntentWire> = {}): IntentWire {
    return {
        id: 'i1',
        quoteId: 'q-i1',
        revisionId: 'r-i1',
        dealId: 'd-i1',
        accountId: 'a-i1',
        contractVersion: 'crm-invoice-intent/1',
        quoteReference: 'Q-0001',
        buyerName: 'Buyer 1',
        quoteNumber: 1,
        revisionNumber: 1,
        currency: 'EUR',
        netMinor: 400_000,
        taxMinor: 80_000,
        grossMinor: 480_000,
        contentHash: 'a'.repeat(64),
        acceptanceDecisionId: 'dec-i1',
        documents: [],
        status: 'QUEUED',
        holdReasonCode: null,
        orderReference: null,
        issuer: null,
        issuerConnectionId: null,
        issuerLockedAt: null,
        version: 2,
        offeredByUserId: 'u-ana',
        offeredAt: '2026-12-14T08:00:00.000Z',
        updatedAt: '2026-12-14T08:00:00.000Z',
        ...over,
    };
}

function connection(id: string, label: string, over: Partial<ConnectionWire> = {}): ConnectionWire {
    return {
        id,
        provider: 'FIXTURE',
        connectionLabel: label,
        writesEnabled: true,
        capability: null,
        disabledAt: null,
        disabledByUserId: null,
        version: 1,
        createdByUserId: 'u-ana',
        createdAt: '2026-12-14T08:00:00.000Z',
        updatedAt: '2026-12-14T08:00:00.000Z',
        linkCounts: { customers: 1, items: 1 },
        ...over,
    } as ConnectionWire;
}

const BOOKS = [connection('c1', 'Test company book'), connection('c2', 'Read-only book', { writesEnabled: false })];

function attempt(over: Partial<AttemptWire> = {}): AttemptWire {
    return {
        id: 'a1',
        intentId: 'i1',
        connectionId: 'c1',
        attemptNumber: 1,
        contractVersion: 'crm-invoice-issue/1',
        requestHash: 'b'.repeat(64),
        attemptReference: 'inflect:a1',
        state: 'UNKNOWN',
        effectiveState: 'UNKNOWN',
        outcomeCode: 'TIMEOUT',
        answerStatus: null,
        providerInvoiceId: null,
        providerInvoiceNumber: null,
        linkId: null,
        dispatchedAt: '2026-12-13T09:00:00.000Z',
        answeredAt: null,
        startedByUserId: 'u-ana',
        version: 2,
        resolvedByUserId: null,
        resolvedAt: null,
        resolutionReasonCode: null,
        note: null,
        bookCheckedAt: null,
        ...over,
    } as AttemptWire;
}

function link(over: Partial<LinkWire> = {}): LinkWire {
    return {
        id: 'l1',
        intentId: 'i1',
        linkSource: 'PROVIDER',
        connectionId: 'c1',
        attemptId: 'a1',
        providerInvoiceId: '100',
        externalIssuer: 'Test company book',
        externalReference: '0000000100',
        sourceTimestamp: '2026-12-13T00:00:00.000Z',
        state: 'EFFECTIVE',
        reviewReasonCode: null,
        conflictingIntentId: null,
        note: null,
        recordedByUserId: 'u-ana',
        recordedAt: '2026-12-13T09:00:01.000Z',
        settledByUserId: null,
        settledAt: null,
        settleReasonCode: null,
        supersededByLinkId: null,
        ...over,
    } as LinkWire;
}

const NO_FACT = { factId: null, code: null, occurredAt: null };

function status(over: { amounts?: StatusWire['amounts']; dimensions?: Partial<StatusWire['dimensions']>; history?: StatusWire['history'] } = {}): StatusWire {
    return {
        amounts: over.amounts ?? 'SHOWN',
        dimensions: {
            issued: 'NOT_ISSUED',
            delivery: { state: 'NOT_RECORDED', ...NO_FACT },
            payment: {
                state: 'NOT_OBSERVED',
                observationId: null,
                source: null,
                currency: null,
                amountMinor: null,
                unpaidMinor: null,
                settledMinor: null,
                asOf: null,
                observedAt: null,
                stale: false,
            },
            void: { state: 'NOT_VOID', ...NO_FACT },
            dispute: { state: 'NONE', ...NO_FACT },
            ...over.dimensions,
        },
        staleAfterMs: 86_400_000,
        history: over.history === undefined ? { observations: [], facts: [], truncated: false } : over.history,
    } as StatusWire;
}

const NOTHING = {
    hold: false,
    release: false,
    openQuote: false,
    recordReference: false,
    decideReview: false,
    issue: false,
    reconcile: false,
    refreshBalance: false,
    recordBalance: false,
    recordFact: false,
    settleErpInvoice: false,
};

function detail(over: Partial<IntentDetailWire> = {}): IntentDetailWire {
    return {
        intent: intent(),
        events: [],
        reconciliation: { state: 'RECONCILED', revisionIntegrity: 'VERIFIED', matchesRevision: true, documents: [] },
        revision: {
            currency: 'EUR',
            buyer: { name: 'Buyer 1', billingAddress: null },
            lines: [],
            net: '4000.00',
            gross: '4800.00',
            taxBreakdown: [],
        } as unknown as IntentDetailWire['revision'],
        acceptance: null,
        handoff: null,
        links: [],
        attempts: [],
        erpInvoices: [],
        reviewVoidedInErp: false,
        status: status(),
        can: NOTHING,
        ...over,
    } as IntentDetailWire;
}

function observation(id: string, over: Partial<ObservationWire> = {}): ObservationWire {
    return {
        id,
        linkId: 'l1',
        source: 'FINANCE_CHECK',
        connectionId: null,
        currency: 'EUR',
        amountMinor: 480_000,
        unpaidMinor: 300_000,
        operationCount: null,
        sourceTimestamp: '2026-12-12T23:59:59.999Z',
        observedAt: '2026-12-13T10:00:00.000Z',
        recordedByUserId: 'u-ana',
        correctsObservationId: null,
        correctionCode: null,
        note: null,
        correctedById: null,
        ...over,
    } as ObservationWire;
}

function fact(id: string, kind: FactWire['kind'], code: string, over: Partial<FactWire> = {}): FactWire {
    return {
        id,
        linkId: 'l1',
        kind,
        code,
        occurredAt: '2026-12-13T00:00:00.000Z',
        externalReference: null,
        retractsFactId: null,
        note: null,
        recordedByUserId: 'u-ana',
        recordedAt: '2026-12-13T10:00:00.000Z',
        retractedById: null,
        ...over,
    } as FactWire;
}

function jsonResponse(status: number, body: unknown) {
    return { ok: status >= 200 && status < 300, status, json: async () => body } as unknown as Response;
}

const DETAIL_PATH = '/crm/finance/intents/i1';
const API = '/api/t/acme/crm/finance/intents/i1';

const originalFetch = global.fetch;
let fetchMock: jest.Mock;
const sent = () => (fetchMock.mock.calls as Array<[string, RequestInit]>).map(([url, init]) => ({ url, body: JSON.parse(String(init.body)) }));

beforeEach(() => {
    fetchMock = jest.fn(async (url: string) => {
        throw new Error(`unexpected request ${url}`);
    });
    global.fetch = fetchMock as unknown as typeof fetch;
    mockSwrStore.clear();
    mockRereads.length = 0;
});
afterAll(() => {
    global.fetch = originalFetch;
});

async function settle() {
    await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
    });
}

async function click(id: string) {
    await act(async () => {
        fireEvent.click(document.getElementById(id)!);
    });
    await settle();
}

function renderSheet(d: IntentDetailWire, onOpenIntent = jest.fn(), books: ConnectionWire[] = BOOKS) {
    mockSwrStore.set(DETAIL_PATH, d);
    mockSwrStore.set(BOOK_CONNECTIONS_PATH, { connections: books });
    const onChanged = jest.fn();
    render(<IntentSheet intentId="i1" memberName={() => 'Ana Petrova'} onClose={jest.fn()} onChanged={onChanged} onOpenIntent={onOpenIntent} />);
    return { onOpenIntent, onChanged };
}

// ─── Issuing through a connection ──────────────────────────────────────────

describe('issuing the invoice through a book', () => {
    it('is offered only where the server says, and sends the entry’s version with the only book that takes writes', async () => {
        fetchMock.mockImplementationOnce(async () =>
            jsonResponse(201, {
                intent: intent({ status: 'LINKED', issuer: 'CONNECTION', issuerConnectionId: 'c1', version: 4 }),
                attempt: attempt({ state: 'ACCEPTED', effectiveState: 'ACCEPTED', outcomeCode: null, providerInvoiceId: '100' }),
                link: link(),
                replayed: false,
            }),
        );
        const { onChanged } = renderSheet(detail({ can: { ...NOTHING, issue: true } }));
        await click('crm-finance-issue');
        // The read-only book is not offered; the one that takes writes is chosen for the person.
        const options = Array.from((screen.getByTestId('crm-finance-issue-connection') as HTMLSelectElement).options).map((o) => o.textContent);
        expect(options).toEqual(['—', 'Test company book (Synthetic test company)']);
        await click('crm-finance-issue-confirm');

        expect(sent()).toEqual([{ url: `${API}/issue`, body: { connectionId: 'c1', expectedVersion: 2, commandId: expect.any(String) } }]);
        expect(document.getElementById('crm-finance-invoice-outcome')!.textContent).toBe('The invoice was issued and read back from the book.');
        expect(mockRereads).toContain(DETAIL_PATH);
        expect(onChanged).toHaveBeenCalled();
    });

    it('sends a lost answer again under the same command id, and says an unknown outcome must be reconciled', async () => {
        fetchMock.mockImplementationOnce(async () => {
            throw new TypeError('network down');
        });
        fetchMock.mockImplementationOnce(async () =>
            jsonResponse(200, { intent: intent({ status: 'ISSUING', issuer: 'CONNECTION', issuerConnectionId: 'c1', version: 3 }), attempt: attempt(), link: null, replayed: true }),
        );
        renderSheet(detail({ can: { ...NOTHING, issue: true } }));
        await click('crm-finance-issue');
        await click('crm-finance-issue-confirm');
        expect(document.getElementById('crm-finance-issue-unanswered')).toBeInTheDocument();
        expect(document.getElementById('crm-finance-issue-confirm')!.textContent).toBe('Send again');

        await click('crm-finance-issue-confirm');
        const [first, second] = sent();
        expect(second.body.commandId).toBe(first.body.commandId);
        expect(document.getElementById('crm-finance-invoice-outcome')!.textContent).toContain('Reconcile the attempt against the book');
    });

    it('names the book an entry is fixed to, and offers only that book', async () => {
        const d = detail({
            intent: intent({ status: 'ISSUING', issuer: 'CONNECTION', issuerConnectionId: 'c1', version: 5 }),
            attempts: [attempt({ state: 'REFUSED', effectiveState: 'REFUSED', outcomeCode: 'INVALID_REQUEST' })],
            can: { ...NOTHING, issue: true },
        });
        renderSheet(d, jest.fn(), [...BOOKS, connection('c3', 'Another book')]);
        expect(screen.getByText('Through the accounting book Test company book')).toBeInTheDocument();
        expect(document.getElementById('crm-finance-attempt-state-a1')!.textContent).toBe('Refused');
        expect(screen.getByText('The book said the request was not valid.')).toBeInTheDocument();
        await click('crm-finance-issue');
        const options = Array.from((screen.getByTestId('crm-finance-issue-connection') as HTMLSelectElement).options).map((o) => o.value);
        expect(options).toEqual(['__none', 'c1']);
    });
});

// ─── An attempt whose outcome is unknown ────────────────────────────────────

const ISSUING = intent({ status: 'ISSUING', issuer: 'CONNECTION', issuerConnectionId: 'c1', version: 3 });

function candidates(rows: CandidatesWire['candidates']): CandidatesWire {
    return {
        attempt: attempt(),
        search: { from: '2026-12-13T08:55:00.000Z', checkedAt: '2026-12-14T10:00:00.000Z', complete: true, incompleteReason: null },
        candidates: rows,
    } as CandidatesWire;
}

describe('an attempt whose outcome is unknown', () => {
    it('is shown, blocks issuing again, and is linked to the book’s tagged invoice with the attempt’s version', async () => {
        mockSwrStore.set(
            attemptCandidatesPath('i1', 'a1'),
            candidates([
                { externalId: '100', invoiceNumber: '0000000100', currency: 'EUR', grossMinor: 480_000, tagged: true, matchesFigures: true, sameCustomer: true, linkedIntentId: null },
                { externalId: '101', invoiceNumber: '0000000101', currency: 'EUR', grossMinor: 120_000, tagged: false, matchesFigures: false, sameCustomer: true, linkedIntentId: null },
                { externalId: '102', invoiceNumber: '0000000102', currency: 'EUR', grossMinor: 480_000, tagged: false, matchesFigures: true, sameCustomer: true, linkedIntentId: 'i2' },
            ]),
        );
        fetchMock.mockImplementationOnce(async () => jsonResponse(200, { outcome: 'LINKED', intent: ISSUING, attempt: attempt(), link: link(), replayed: false }));
        const { onOpenIntent } = renderSheet(detail({ intent: ISSUING, attempts: [attempt()], can: { ...NOTHING, reconcile: true } }));

        expect(document.getElementById('crm-finance-attempt-unknown')).toBeInTheDocument();
        expect(document.getElementById('crm-finance-attempt-state-a1')!.textContent).toBe('Outcome unknown');
        expect(screen.getByText('Attempt 1 · Test company book')).toBeInTheDocument();
        expect(document.getElementById('crm-finance-issue')).toBeNull();

        await click('crm-finance-reconcile');
        expect(document.getElementById('crm-finance-reconcile-tag')!.textContent).toBe('inflect:a1');
        // Only an invoice with the entry's figures that no other entry holds can be chosen; the other entry opens.
        expect(document.getElementById('crm-finance-reconcile-choose-100')).toBeInTheDocument();
        expect(document.getElementById('crm-finance-reconcile-choose-101')).toBeNull();
        expect(document.getElementById('crm-finance-reconcile-choose-102')).toBeNull();
        fireEvent.click(document.getElementById('crm-finance-reconcile-other-102')!);
        expect(onOpenIntent).toHaveBeenCalledWith('i2');

        await click('crm-finance-reconcile-choose-100');
        expect((document.getElementById('crm-finance-reconcile-reference') as HTMLInputElement).value).toBe('100');
        await click('crm-finance-reconcile-confirm');

        expect(sent()).toEqual([
            {
                url: `${API}/reconcile`,
                body: {
                    attemptId: 'a1',
                    expectedVersion: 2,
                    resolution: 'LINK',
                    externalReference: '100',
                    sourceTimestamp: '2026-12-13T00:00:00.000Z',
                    commandId: expect.any(String),
                },
            },
        ]);
        expect(document.getElementById('crm-finance-invoice-outcome')!.textContent).toBe('Reconciled: the book’s invoice is attached to this entry.');
        expect(mockRereads).toContain(DETAIL_PATH);
    });

    it('asks why an untagged invoice is the attempt’s before it sends anything', async () => {
        mockSwrStore.set(
            attemptCandidatesPath('i1', 'a1'),
            candidates([{ externalId: '103', invoiceNumber: null, currency: 'EUR', grossMinor: 480_000, tagged: false, matchesFigures: true, sameCustomer: true, linkedIntentId: null }]),
        );
        renderSheet(detail({ intent: ISSUING, attempts: [attempt()], can: { ...NOTHING, reconcile: true } }));
        await click('crm-finance-reconcile');
        await click('crm-finance-reconcile-choose-103');
        await click('crm-finance-reconcile-confirm');
        expect(fetchMock).not.toHaveBeenCalled();
        expect(document.getElementById('crm-finance-reconcile-error')!.textContent).toBe('Add a note.');
    });

    it('shows an answer the book does not bear out, records nothing, and searches the book again', async () => {
        const path = attemptCandidatesPath('i1', 'a1');
        mockSwrStore.set(path, candidates([]));
        fetchMock.mockImplementationOnce(async () =>
            jsonResponse(200, { outcome: 'UNRESOLVED', intent: ISSUING, attempt: attempt(), link: null, reason: 'CANDIDATES_FOUND', conflictingIntentId: null, replayed: false }),
        );
        renderSheet(detail({ intent: ISSUING, attempts: [attempt()], can: { ...NOTHING, reconcile: true } }));
        await click('crm-finance-reconcile');
        expect(document.getElementById('crm-finance-reconcile-none')!.textContent).toBe('No invoice in the book since the attempt could be this one.');
        await click('crm-finance-reconcile-resolution-not_issued');
        fireEvent.change(screen.getByTestId('crm-finance-reconcile-reason'), { target: { value: 'NOT_IN_BOOK' } });
        await click('crm-finance-reconcile-confirm');

        expect(sent()).toEqual([
            { url: `${API}/reconcile`, body: { attemptId: 'a1', expectedVersion: 2, resolution: 'NOT_ISSUED', reasonCode: 'NOT_IN_BOOK', commandId: expect.any(String) } },
        ]);
        expect(document.getElementById('crm-finance-reconcile-unresolved')!.textContent).toBe(
            'The book holds invoices with this entry’s figures. Check them before recording that none was issued.',
        );
        expect(mockRereads).toContain(path);
        // Nothing was recorded: the dialog stays open and the sheet says nothing changed.
        expect(document.getElementById('crm-finance-reconcile-confirm')).toBeInTheDocument();
        expect(document.getElementById('crm-finance-invoice-outcome')).toBeNull();
    });
});

// ─── The invoice's standing ─────────────────────────────────────────────────

const LINKED = intent({ status: 'LINKED', issuer: 'CONNECTION', issuerConnectionId: 'c1', version: 4 });

function standing(history: { observations?: ObservationWire[]; facts?: FactWire[] } = {}): IntentDetailWire {
    return detail({
        intent: LINKED,
        links: [link()],
        attempts: [attempt({ state: 'ACCEPTED', effectiveState: 'ACCEPTED', outcomeCode: null, providerInvoiceId: '100', providerInvoiceNumber: '0000000100' })],
        status: status({
            dimensions: {
                issued: 'ISSUED',
                delivery: { state: 'DELIVERED', factId: 'f1', code: 'EMAIL', occurredAt: '2026-12-13T00:00:00.000Z' },
                payment: {
                    state: 'PARTIAL',
                    observationId: 'o1',
                    source: 'FINANCE_CHECK',
                    currency: 'EUR',
                    amountMinor: 480_000,
                    unpaidMinor: 300_000,
                    settledMinor: 180_000,
                    asOf: '2026-12-12T23:59:59.999Z',
                    observedAt: '2026-12-13T10:00:00.000Z',
                    stale: true,
                },
            },
            history: { observations: history.observations ?? [observation('o1')], facts: history.facts ?? [fact('f1', 'DELIVERED', 'EMAIL')], truncated: false },
        }),
        can: { ...NOTHING, refreshBalance: true, recordBalance: true, recordFact: true },
    });
}

describe('the invoice’s standing', () => {
    it('shows each fact apart, and a balance with its source and age, marked out of date', () => {
        renderSheet(standing());
        const payment = document.getElementById('crm-finance-standing-payment')!.textContent!;
        expect(payment).toContain('Partly paid');
        expect(payment).toContain(`${eur(300_000)} unpaid of ${eur(480_000)}`);
        expect(payment).toContain('checked by finance');
        expect(document.getElementById('crm-finance-standing-stale')).toBeInTheDocument();
        expect(document.getElementById('crm-finance-standing-delivery')!.textContent).toContain('By email');
        expect(document.getElementById('crm-finance-standing-void')!.textContent).toBe('Not voided');
        expect(document.getElementById('crm-finance-standing-dispute')!.textContent).toBe('No dispute recorded');
        expect(document.getElementById('crm-finance-balance-correct-o1')).toBeInTheDocument();
        expect(document.getElementById('crm-finance-fact-retract-f1')).toBeInTheDocument();
    });

    it('shows somebody other than finance the state and who sees the amounts, never a dash for a figure', () => {
        const finance = standing();
        const payment = { ...finance.status.dimensions.payment, amountMinor: null, unpaidMinor: null, settledMinor: null };
        renderSheet({
            ...finance,
            status: status({ amounts: 'FINANCE_ONLY', dimensions: { ...finance.status.dimensions, payment }, history: null }),
            can: NOTHING,
        });
        const text = document.getElementById('crm-finance-standing-payment')!.textContent!;
        expect(text).toContain('Partly paid');
        expect(text).toContain('Out of date');
        expect(text).toContain('Only finance sees the amounts.');
        expect(text).not.toMatch(/€|—|unpaid of|record a fresh check/);
    });

    it('says no balance was read yet, never a zero, before anything was observed', () => {
        renderSheet(detail({ intent: LINKED, links: [link()], status: status({ dimensions: { issued: 'ISSUED' } }) }));
        expect(document.getElementById('crm-finance-standing-payment')!.textContent).toBe('No balance observed yet');
        expect(document.getElementById('crm-finance-standing-stale')).toBeNull();
    });

    it('reads the balance from the book, says why a reading was not recorded, and reads the entry again', async () => {
        fetchMock.mockImplementationOnce(async () => jsonResponse(200, { outcome: 'MISMATCH', reason: 'AMOUNT_MISMATCH', observation: null, status: status(), replayed: false }));
        renderSheet(standing());
        await click('crm-finance-balance-refresh');
        expect(sent()).toEqual([{ url: `${API}/balance/refresh`, body: { commandId: expect.any(String) } }]);
        expect(document.getElementById('crm-finance-balance-refresh-outcome')!.textContent).toBe(
            'The book shows this invoice with another amount, so its balance was not recorded.',
        );
        expect(mockRereads).toContain(DETAIL_PATH);
    });

    it('records a balance check as of the end of its day, never after now', async () => {
        fetchMock.mockImplementationOnce(async () => jsonResponse(201, { outcome: 'RECORDED', reason: null, observation: observation('o2'), status: status(), replayed: false }));
        renderSheet(standing());
        await click('crm-finance-balance-record');
        expect(document.getElementById('crm-finance-balance-amount')!.textContent).toContain(eur(480_000));
        fireEvent.change(document.getElementById('crm-finance-balance-unpaid')!, { target: { value: '1800.00' } });
        await click('crm-finance-balance-confirm');
        const [{ url, body }] = sent();
        expect(url).toBe(`${API}/balance/checks`);
        expect(body).toEqual({ unpaid: '1800.00', sourceTimestamp: expect.any(String), commandId: expect.any(String) });
        expect(Date.parse(body.sourceTimestamp)).toBeLessThanOrEqual(Date.now());
        expect(mockRereads).toContain(DETAIL_PATH);
    });

    it('withdraws a check entered in error, stating no figures', async () => {
        fetchMock.mockImplementationOnce(async () => jsonResponse(201, { outcome: 'RECORDED', reason: null, observation: observation('o2'), status: status(), replayed: false }));
        renderSheet(standing());
        await click('crm-finance-balance-correct-o1');
        expect(document.getElementById('crm-finance-balance-corrects')!.textContent).toContain(eur(300_000));
        fireEvent.change(screen.getByTestId('crm-finance-balance-correction'), { target: { value: 'ENTERED_IN_ERROR' } });
        await settle();
        expect(document.getElementById('crm-finance-balance-unpaid')).toBeNull();
        await click('crm-finance-balance-confirm');
        expect(sent()).toEqual([
            { url: `${API}/balance/checks`, body: { correctsObservationId: 'o1', correctionCode: 'ENTERED_IN_ERROR', commandId: expect.any(String) } },
        ]);
    });

    it('offers only the fact kinds the server would take, and records a void with its credit note', async () => {
        fetchMock.mockImplementationOnce(async () => jsonResponse(201, { fact: fact('f2', 'VOIDED', 'CREDIT_NOTE'), status: status(), replayed: false }));
        renderSheet(standing({ facts: [fact('f1', 'DELIVERED', 'EMAIL')] }));
        await click('crm-finance-fact-record');
        expect(document.getElementById('crm-finance-fact-kind-delivered')).toBeInTheDocument();
        expect(document.getElementById('crm-finance-fact-kind-voided')).toBeInTheDocument();
        expect(document.getElementById('crm-finance-fact-kind-dispute_opened')).toBeInTheDocument();
        expect(document.getElementById('crm-finance-fact-kind-dispute_closed')).toBeNull();

        await click('crm-finance-fact-kind-voided');
        fireEvent.change(screen.getByTestId('crm-finance-fact-code'), { target: { value: 'CREDIT_NOTE' } });
        fireEvent.change(document.getElementById('crm-finance-fact-reference')!, { target: { value: ' CN-7 ' } });
        await click('crm-finance-fact-confirm');
        const [{ url, body }] = sent();
        expect(url).toBe(`${API}/facts`);
        expect(body).toEqual({ kind: 'VOIDED', code: 'CREDIT_NOTE', occurredAt: expect.stringMatching(/T00:00:00\.000Z$/), externalReference: 'CN-7', commandId: expect.any(String) });
        expect(mockRereads).toContain(DETAIL_PATH);
    });

    it('offers no fact at all once nothing more could be recorded', () => {
        const d = standing();
        renderSheet({ ...d, can: { ...d.can, recordFact: false } });
        expect(document.getElementById('crm-finance-fact-record')).toBeNull();
    });
});

// ─── An invoice ERP also issued ─────────────────────────────────────────────

function erpInvoice(over: Partial<ErpInvoiceWire> = {}): ErpInvoiceWire {
    return {
        id: 'n1', documentNumber: '0000000042', issueDay: '2026-12-13', currency: 'EUR', grossMinor: 480_000, sameFigures: true,
        receivedAt: '2026-12-13T10:00:00.000Z', intentStatus: 'ISSUING', settleCode: null, settledAt: null, settledByUserId: null, note: null,
        options: ['ERP_INVOICE_STANDS', 'OTHER'], ...over,
    };
}

describe('an invoice ERP also issued', () => {
    const notice = () => document.getElementById('crm-finance-erp-invoice-n1')!;
    const waiting = (invoice = erpInvoice()) => detail({ intent: ISSUING, erpInvoices: [invoice], can: { ...NOTHING, settleErpInvoice: true } });
    const choose = (id: string) => act(async () => { fireEvent.click(document.getElementById(id)!); });

    it('is named with its day and amount, says nothing else can be issued, and offers only the server’s choices', async () => {
        renderSheet(waiting(erpInvoice({ sameFigures: false, options: ['OTHER'] })));
        expect(notice()).toHaveTextContent('ERP also issued an invoice');
        expect(notice()).toHaveTextContent(`ERP invoice 0000000042 of 2026-12-13 · ${eur(480_000)}`);
        expect(notice()).toHaveTextContent('No other invoice can be issued for this entry until this one is settled.');
        expect(notice()).toHaveTextContent('Its amount is not this entry’s amount.');
        await click('crm-finance-erp-settle-n1');
        expect(screen.getAllByRole('radio')).toHaveLength(1);
        expect(document.getElementById('crm-finance-erp-void-hint')).toHaveTextContent('void it in ERP instead');
        await click('crm-finance-erp-confirm');
        expect(document.getElementById('crm-finance-erp-error')).toHaveTextContent('Choose which invoice stands.');
        await choose('crm-finance-erp-decision-other');
        await click('crm-finance-erp-confirm');
        expect(document.getElementById('crm-finance-erp-error')).toHaveTextContent('Write why another invoice is safe.');
        expect(sent()).toEqual([]);
    });

    it('sends a lost answer again under the same command id, and a new opening is a new command', async () => {
        fetchMock.mockRejectedValueOnce(new TypeError('network down'));
        fetchMock.mockImplementationOnce(async () => jsonResponse(200, { outcome: 'LINKED', replayed: true }));
        fetchMock.mockImplementationOnce(async () => jsonResponse(409, { error: { code: 'CONFLICT', message: 'changed', details: { reason: 'CRM_STALE_VERSION' } } }));
        const { onChanged } = renderSheet(waiting());
        const send = async () => {
            await click('crm-finance-erp-settle-n1');
            await choose('crm-finance-erp-decision-erp_invoice_stands');
            await click('crm-finance-erp-confirm');
        };
        await send();
        expect(document.getElementById('crm-finance-erp-error')).toBeInTheDocument();
        await click('crm-finance-erp-confirm');
        expect(onChanged).toHaveBeenCalledTimes(1);
        await send();
        const [first, again, next] = sent();
        expect(first).toEqual({ url: `${API}/also-issued`, body: { noticeId: 'n1', settleCode: 'ERP_INVOICE_STANDS', expectedVersion: 3, commandId: expect.any(String) } });
        expect(again.body).toEqual(first.body);
        expect(next.body.commandId).not.toBe(first.body.commandId);
        // The entry changed since: it is read again, and the person decides again.
        expect(document.getElementById('crm-finance-erp-error')).toHaveTextContent('changed');
        expect(mockRereads.filter((p) => p === DETAIL_PATH)).toHaveLength(2);
    });

    it('shows a seller the number and day with no amount and no button, and a settled one as history', () => {
        renderSheet(detail({
            intent: ISSUING,
            erpInvoices: [
                erpInvoice({ currency: null, grossMinor: null, sameFigures: null, options: [] }),
                erpInvoice({ id: 'n2', documentNumber: '0000000043', settleCode: 'ERP_VOIDED', settledAt: '2026-12-14T09:00:00.000Z', options: [] }),
            ],
        }));
        expect(notice()).toHaveTextContent('ERP invoice 0000000042 of 2026-12-13No other invoice');
        expect(document.getElementById('crm-finance-erp-settle-n1')).toBeNull();
        expect(document.getElementById('crm-finance-erp-settled')).toHaveTextContent('Settled: ERP voided it');
    });
});
