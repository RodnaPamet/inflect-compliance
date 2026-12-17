/**
 * Finance's handoff screens (Inflect Business P07.1b), rendered over a queue
 * of three accepted quotes: €7,900 and €12,600, and a third held meanwhile.
 *
 *   1. The hand-off dialog asks the server's preview for the selection in
 *      queue order, shows why the server leaves an entry out, and asks again
 *      when the selection changes.
 *   2. Creating the handoff sends one command id per selection: a lost answer
 *      is sent again under the SAME id (the server replays the first batch),
 *      a changed selection under a new one. The done step offers the batch's
 *      file and tells the queue to read again.
 *   3. The entry's invoice section shows the handoff that took it and its
 *      file, attaches an invoice number with the version read, and, with a
 *      number in review, offers the decision and the other entry.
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

import { HandoffModal } from '@/app/t/[tenantSlug]/(app)/crm/finance/HandoffModal';
import { IntentSheet } from '@/app/t/[tenantSlug]/(app)/crm/finance/IntentSheet';
import {
    queuedForHandoffPath,
    type HandoffCommitWire,
    type HandoffPreviewWire,
    type IntentDetailWire,
    type IntentWire,
    type LinkWire,
} from '@/app/t/[tenantSlug]/(app)/crm/finance/finance-ui';
import { formatQuoteMinor } from '@/app/t/[tenantSlug]/(app)/crm/quotes/quote-ui';

function intent(id: string, n: number, grossMinor: number, over: Partial<IntentWire> = {}): IntentWire {
    const netMinor = Math.round(grossMinor / 1.2);
    return {
        id,
        quoteId: `q-${id}`,
        revisionId: `r-${id}`,
        dealId: `d-${id}`,
        accountId: `a-${id}`,
        contractVersion: 'crm-invoice-intent/1',
        quoteReference: `Q-000${n}`,
        buyerName: `Buyer ${n}`,
        quoteNumber: n,
        revisionNumber: 1,
        currency: 'EUR',
        netMinor,
        taxMinor: grossMinor - netMinor,
        grossMinor,
        contentHash: 'a'.repeat(64),
        acceptanceDecisionId: `dec-${id}`,
        documents: [],
        status: 'QUEUED',
        holdReasonCode: null,
        orderReference: null,
        issuer: null,
        issuerConnectionId: null,
        issuerLockedAt: null,
        version: 1,
        offeredByUserId: 'u-ana',
        offeredAt: '2026-12-14T08:00:00.000Z',
        updatedAt: '2026-12-14T08:00:00.000Z',
        ...over,
    };
}

const QUEUE = [intent('i1', 1, 790_000), intent('i2', 2, 1_260_000), intent('i3', 3, 300_000)];
/** Held after the queue was listed: the preview leaves it out. */
const HELD_MEANWHILE = new Set(['i3']);

function previewOf(ids: string[]): HandoffPreviewWire {
    const rows = ids.map((id, i) => {
        const row = QUEUE.find((q) => q.id === id) ?? null;
        const excluded = !row || HELD_MEANWHILE.has(id);
        return {
            position: i + 1,
            requestedId: id,
            outcome: excluded ? ('EXCLUDED' as const) : ('INCLUDED' as const),
            intent: excluded ? null : row,
            exclusion: excluded ? { code: row ? ('HELD' as const) : ('NOT_FOUND' as const), message: 'Left out.' } : null,
        };
    });
    const included = rows.filter((r) => r.intent).map((r) => r.intent!);
    const sum = (k: 'netMinor' | 'taxMinor' | 'grossMinor') => included.reduce((s, r) => s + r[k], 0);
    return {
        contractVersion: 'crm-invoice-handoff/1',
        issuer: 'MANUAL',
        rows,
        instructionCount: included.length,
        totals: included.length
            ? [{ currency: 'EUR', count: included.length, netMinor: sum('netMinor'), taxMinor: sum('taxMinor'), grossMinor: sum('grossMinor') }]
            : [],
        contentHash: 'b'.repeat(64),
    };
}

function madeOf(ids: string[], replayed: boolean): HandoffCommitWire {
    const preview = previewOf(ids);
    return {
        batch: {
            id: 'b1',
            reference: 'H-0001',
            batchNumber: 1,
            contractVersion: 'crm-invoice-handoff/1',
            issuer: 'MANUAL',
            instructionCount: preview.instructionCount,
            totals: preview.totals,
            contentHash: 'c'.repeat(64),
            createdByUserId: 'u-ana',
            createdAt: '2026-12-14T09:00:00.000Z',
        },
        rows: [],
        replayed,
    };
}

function jsonResponse(status: number, body: unknown) {
    return { ok: status >= 200 && status < 300, status, json: async () => body } as unknown as Response;
}

const PREVIEW_URL = '/api/t/acme/crm/finance/handoffs/preview';
const COMMIT_URL = '/api/t/acme/crm/finance/handoffs';

const originalFetch = global.fetch;
let fetchMock: jest.Mock;
/** The answers the commit route gives, in order; the preview route answers from the body. */
let commitAnswers: Array<() => Promise<Response>>;
const callsTo = (url: string) =>
    (fetchMock.mock.calls as Array<[string, RequestInit]>).filter(([u]) => u === url).map(([, init]) => JSON.parse(String(init.body)));

beforeEach(() => {
    commitAnswers = [];
    fetchMock = jest.fn(async (url: string, init: RequestInit) => {
        if (url === PREVIEW_URL) return jsonResponse(200, previewOf(JSON.parse(String(init.body)).intentIds));
        if (url === COMMIT_URL) {
            const next = commitAnswers.shift();
            if (!next) throw new Error('no commit answer left');
            return next();
        }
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

async function renderHandoff(onDone = jest.fn()) {
    mockSwrStore.set(queuedForHandoffPath(), { items: QUEUE, nextCursor: null });
    render(<HandoffModal open onClose={jest.fn()} onDone={onDone} />);
    await settle();
    return onDone;
}

const eur = (minor: number) => formatQuoteMinor(minor, 'EUR', 'en');

describe('the hand-off dialog', () => {
    it("asks the server's preview in queue order and shows what it leaves out", async () => {
        await renderHandoff();
        expect(callsTo(PREVIEW_URL)).toEqual([{ intentIds: ['i1', 'i2', 'i3'] }]);

        const rows = screen.getAllByRole('listitem').filter((li) => li.closest('#crm-finance-handoff-rows'));
        expect(rows).toHaveLength(3);
        expect(within(rows[2]).getByText('Held for review: release it first')).toBeInTheDocument();
        expect(within(rows[0]).queryByText('Held for review: release it first')).toBeNull();

        // Two instructions, €7,900 + €12,600 = €20,500; the held one is not counted.
        const summary = document.getElementById('crm-finance-handoff-summary')!;
        expect(summary.textContent).toContain(eur(2_050_000));
    });

    it('asks again when the selection changes', async () => {
        await renderHandoff();
        await act(async () => {
            fireEvent.click(document.getElementById('crm-finance-handoff-row-i2')!);
        });
        await settle();
        expect(callsTo(PREVIEW_URL).at(-1)).toEqual({ intentIds: ['i1', 'i3'] });
        expect(document.getElementById('crm-finance-handoff-summary')!.textContent).toContain(eur(790_000));
    });

    it('sends a lost answer again under the same command id, and a new selection under a new one', async () => {
        const onDone = await renderHandoff();
        commitAnswers.push(() => Promise.reject(new TypeError('network down')));
        await act(async () => {
            fireEvent.click(document.getElementById('crm-finance-handoff-confirm')!);
        });
        await settle();
        expect(document.getElementById('crm-finance-handoff-error')).toBeInTheDocument();
        expect(onDone).not.toHaveBeenCalled();

        commitAnswers.push(() => Promise.reject(new TypeError('network down')));
        await act(async () => {
            fireEvent.click(document.getElementById('crm-finance-handoff-confirm')!);
        });
        await settle();
        const [first, second] = callsTo(COMMIT_URL);
        expect(first.intentIds).toEqual(['i1', 'i2', 'i3']);
        expect(second).toEqual(first);
        expect(typeof first.commandId).toBe('string');

        // Leave one out: a new command.
        await act(async () => {
            fireEvent.click(document.getElementById('crm-finance-handoff-row-i3')!);
        });
        await settle();
        commitAnswers.push(async () => jsonResponse(201, madeOf(['i1', 'i2'], false)));
        await act(async () => {
            fireEvent.click(document.getElementById('crm-finance-handoff-confirm')!);
        });
        await settle();
        const third = callsTo(COMMIT_URL)[2];
        expect(third.intentIds).toEqual(['i1', 'i2']);
        expect(third.commandId).not.toBe(first.commandId);

        // The done step: the batch's file, and the queue reads again.
        expect(document.getElementById('crm-finance-handoff-made-notice')!.textContent).toBe('Handoff H-0001 is ready.');
        expect(document.getElementById('crm-finance-handoff-download')!.getAttribute('href')).toBe(
            '/api/t/acme/crm/finance/handoffs/b1/download',
        );
        expect(document.getElementById('crm-finance-handoff-made-totals')!.textContent).toContain(eur(2_050_000));
        expect(onDone).toHaveBeenCalledTimes(1);
    });

    it('says a replay was the first batch', async () => {
        await renderHandoff();
        commitAnswers.push(async () => jsonResponse(200, madeOf(['i1', 'i2', 'i3'], true)));
        await act(async () => {
            fireEvent.click(document.getElementById('crm-finance-handoff-confirm')!);
        });
        await settle();
        expect(document.getElementById('crm-finance-handoff-made-notice')!.textContent).toBe(
            'Handoff H-0001 was already made. Here it is again.',
        );
    });

    it('offers nothing to create when the server would hand off nothing', async () => {
        mockSwrStore.set(queuedForHandoffPath(), { items: [QUEUE[2]], nextCursor: null });
        render(<HandoffModal open onClose={jest.fn()} onDone={jest.fn()} />);
        await settle();
        expect(document.getElementById('crm-finance-handoff-nothing')).toBeInTheDocument();
        expect(document.getElementById('crm-finance-handoff-confirm')).toBeDisabled();
    });
});

// ─── The entry's invoice section ────────────────────────────────────────────

function link(id: string, over: Partial<LinkWire> = {}): LinkWire {
    return {
        id,
        intentId: 'i1',
        linkSource: 'MANUAL',
        connectionId: null,
        attemptId: null,
        providerInvoiceId: null,
        externalIssuer: 'Microinvest',
        externalReference: '0000001234',
        sourceTimestamp: '2026-12-14T00:00:00.000Z',
        state: 'EFFECTIVE',
        reviewReasonCode: null,
        conflictingIntentId: null,
        note: null,
        recordedByUserId: 'u-ana',
        recordedAt: '2026-12-14T09:30:00.000Z',
        settledByUserId: null,
        settledAt: null,
        settleReasonCode: null,
        supersededByLinkId: null,
        ...over,
    };
}

function detail(over: Partial<IntentDetailWire> = {}): IntentDetailWire {
    const handed = intent('i1', 1, 790_000, { status: 'HANDED_OFF', issuer: 'MANUAL', issuerLockedAt: '2026-12-14T09:00:00.000Z', version: 3 });
    return {
        intent: handed,
        events: [],
        reconciliation: { state: 'RECONCILED', revisionIntegrity: 'VERIFIED', matchesRevision: true, documents: [] },
        revision: {
            currency: 'EUR',
            buyer: { name: 'Buyer 1', billingAddress: null },
            lines: [],
            net: '6583.33',
            gross: '7900.00',
            taxBreakdown: [],
        } as unknown as IntentDetailWire['revision'],
        acceptance: null,
        handoff: { batchId: 'b1', batchReference: 'H-0001', createdAt: '2026-12-14T09:00:00.000Z' },
        links: [],
        attempts: [],
        status: {
            dimensions: {
                issued: 'IN_PROGRESS',
                delivery: { state: 'NOT_RECORDED', factId: null, code: null, occurredAt: null },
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
                void: { state: 'NOT_VOID', factId: null, code: null, occurredAt: null },
                dispute: { state: 'NONE', factId: null, code: null, occurredAt: null },
            },
            staleAfterMs: 86_400_000,
            history: { observations: [], facts: [], truncated: false },
        },
        can: { hold: false, release: false, openQuote: false, recordReference: true, decideReview: false, issue: false, reconcile: false, refreshBalance: false, recordBalance: false, recordFact: false },
        ...over,
    } as IntentDetailWire;
}

const DETAIL_PATH = '/crm/finance/intents/i1';

function renderSheet(d: IntentDetailWire, onOpenIntent = jest.fn(), onChanged = jest.fn()) {
    mockSwrStore.set(DETAIL_PATH, d);
    render(<IntentSheet intentId="i1" memberName={() => 'Ana Petrova'} onClose={jest.fn()} onChanged={onChanged} onOpenIntent={onOpenIntent} />);
    return { onOpenIntent, onChanged };
}

describe("the entry's invoice section", () => {
    it('shows the handoff that took it and its file, and no number yet', () => {
        renderSheet(detail());
        expect(document.getElementById('crm-finance-invoice-handoff')!.textContent).toContain('H-0001');
        expect(document.getElementById('crm-finance-invoice-download')!.getAttribute('href')).toBe('/api/t/acme/crm/finance/handoffs/b1/download');
        expect(screen.getByText('No invoice number attached yet')).toBeInTheDocument();
        expect(document.getElementById('crm-finance-review')).toBeNull();
    });

    it('attaches an invoice number with the version read, then reads the entry again', async () => {
        fetchMock.mockImplementationOnce(async () =>
            jsonResponse(201, { outcome: 'LINKED', intent: detail().intent, link: link('l1', { state: 'EFFECTIVE' }), event: null, replayed: false }),
        );
        const { onChanged } = renderSheet(detail());
        await act(async () => {
            fireEvent.click(document.getElementById('crm-finance-attach')!);
        });
        fireEvent.change(document.getElementById('crm-finance-attach-issuer')!, { target: { value: '  Microinvest ' } });
        fireEvent.change(document.getElementById('crm-finance-attach-number')!, { target: { value: '0000001234' } });
        await act(async () => {
            fireEvent.click(document.getElementById('crm-finance-attach-confirm')!);
        });
        await settle();

        const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
        expect(url).toBe('/api/t/acme/crm/finance/intents/i1/references');
        const body = JSON.parse(String(init.body));
        expect(body).toEqual(
            expect.objectContaining({ externalIssuer: 'Microinvest', externalReference: '0000001234', expectedVersion: 3, commandId: expect.any(String) }),
        );
        // A day, sent as its UTC midnight and never after now.
        expect(body.sourceTimestamp).toMatch(/T00:00:00\.000Z$/);
        expect(Date.parse(body.sourceTimestamp)).toBeLessThanOrEqual(Date.now());
        expect(mockRereads).toContain(DETAIL_PATH);
        expect(onChanged).toHaveBeenCalled();
        expect(document.getElementById('crm-finance-attach-outcome')).toBeInTheDocument();
    });

    it('refuses to send a number with nothing in it', async () => {
        renderSheet(detail());
        await act(async () => {
            fireEvent.click(document.getElementById('crm-finance-attach')!);
        });
        await act(async () => {
            fireEvent.click(document.getElementById('crm-finance-attach-confirm')!);
        });
        expect(fetchMock).not.toHaveBeenCalled();
        expect(document.getElementById('crm-finance-attach-error')).toBeInTheDocument();
    });

    it('offers the decision on a number in review, and the entry already holding it', async () => {
        const inReview = link('l2', {
            state: 'IN_REVIEW',
            reviewReasonCode: 'REFERENCE_ON_ANOTHER_INTENT',
            conflictingIntentId: 'i2',
            externalReference: '0000009999',
        });
        const d = detail({
            intent: intent('i1', 1, 790_000, { status: 'IN_REVIEW', issuer: 'MANUAL', issuerLockedAt: '2026-12-14T09:00:00.000Z', version: 4 }),
            links: [inReview],
            can: { hold: false, release: false, openQuote: false, recordReference: false, decideReview: true, issue: false, reconcile: false, refreshBalance: false, recordBalance: false, recordFact: false },
        });
        fetchMock.mockImplementationOnce(async () => jsonResponse(200, { outcome: 'RESOLVED', replayed: false }));
        const { onOpenIntent } = renderSheet(d);
        expect(document.getElementById('crm-finance-attach')).toBeNull();

        fireEvent.click(document.getElementById('crm-finance-reference-other-l2')!);
        expect(onOpenIntent).toHaveBeenCalledWith('i2');

        await act(async () => {
            fireEvent.click(document.getElementById('crm-finance-review')!);
        });
        await act(async () => {
            fireEvent.click(document.getElementById('crm-finance-review-decision-confirm')!);
        });
        fireEvent.change(screen.getByTestId('crm-finance-review-reason'), { target: { value: 'DISTINCT_INVOICES' } });
        await act(async () => {
            fireEvent.click(document.getElementById('crm-finance-review-confirm')!);
        });
        await settle();
        const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
        expect(url).toBe('/api/t/acme/crm/finance/intents/i1/review');
        expect(JSON.parse(String(init.body))).toEqual({
            linkId: 'l2',
            decision: 'CONFIRM',
            reasonCode: 'DISTINCT_INVOICES',
            expectedVersion: 4,
            commandId: expect.any(String),
        });
        expect(mockRereads).toContain(DETAIL_PATH);
    });
});
