/**
 * Finance's handoff screens (Inflect Business P07.1b), rendered over a queue
 * of three accepted quotes: €7,900 and €12,600, and a third held meanwhile.
 *
 *   1. The hand-off dialog asks the server's preview for the selection in
 *      queue order, shows why the server leaves an entry out, and asks again
 *      when the selection changes.
 *   2. Creating the handoff names the preview it confirms and sends one
 *      command id per selection. A refusal because the queue changed shows
 *      the queue as it is now, says so, and waits for another click; the list
 *      is never re-read under the person (a second opening's own list:
 *      `money-dialogs-read-per-opening.test.tsx`). A lost answer offers "Send again",
 *      which sends the SAME body (the server replays the first batch); a
 *      changed selection is a new command. The done step offers the batch's
 *      file and tells the queue to read again.
 *   3. The entry's invoice section shows the handoff that took it and its
 *      file, attaches an invoice number with the version read, and, with a
 *      number in review, offers the decision and the other entry.
 */
import * as React from 'react';
import { createHash } from 'crypto';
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
/** Held after the queue was listed: the preview leaves it out. A test holds another one to move the queue. */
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
        // Like the server's: the rows the commit would write, so it moves when the queue does.
        contentHash: createHash('sha256')
            .update(JSON.stringify(rows.map((r) => [r.requestedId, r.outcome, r.exclusion?.code ?? null])))
            .digest('hex'),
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

const QUEUE_URL = `/api/t/acme${queuedForHandoffPath()}`;
const PREVIEW_URL = '/api/t/acme/crm/finance/handoffs/preview';
const COMMIT_URL = '/api/t/acme/crm/finance/handoffs';

const originalFetch = global.fetch;
let fetchMock: jest.Mock;
/** The answers the commit route gives, in order; the preview route answers from the body. */
let commitAnswers: Array<() => Promise<Response>>;
/** The queue the dialog reads. */
let queue: IntentWire[];
const queueReads = () => fetchMock.mock.calls.filter(([u]) => u === QUEUE_URL).length;
const callsTo = (url: string) =>
    (fetchMock.mock.calls as Array<[string, RequestInit]>).filter(([u]) => u === url).map(([, init]) => JSON.parse(String(init.body)));

beforeEach(() => {
    commitAnswers = [];
    queue = QUEUE;
    fetchMock = jest.fn(async (url: string, init: RequestInit) => {
        if (url === QUEUE_URL) return jsonResponse(200, { items: queue, nextCursor: null });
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
    HELD_MEANWHILE.clear();
    HELD_MEANWHILE.add('i3');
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
    render(<HandoffModal open onClose={jest.fn()} onDone={onDone} />);
    await settle();
    return onDone;
}

const eur = (minor: number) => formatQuoteMinor(minor, 'EUR', 'en');
const confirmButton = () => document.getElementById('crm-finance-handoff-confirm') as HTMLButtonElement;
async function confirm() {
    await act(async () => {
        fireEvent.click(confirmButton());
    });
    await settle();
}
/** The 409 the commit route answers when the queue changed after the preview. */
const previewChanged = (ids: string[]) =>
    jsonResponse(409, {
        error: {
            code: 'CONFLICT',
            message: 'The queue changed after this handoff was previewed. Check it again before handing it off.',
            details: { reason: 'CRM_INVOICE_HANDOFF_PREVIEW_CHANGED', preview: previewOf(ids) },
        },
    });

describe('the hand-off dialog', () => {
    it('says so when the queue cannot be read, and offers nothing to create', async () => {
        fetchMock.mockImplementationOnce(async () => jsonResponse(503, { error: { code: 'INTERNAL', message: 'Down' } }));
        await renderHandoff();
        expect(document.getElementById('crm-finance-handoff-load-error')).toBeInTheDocument();
        expect(confirmButton()).toBeDisabled();
    });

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

    it('reads the queue once per opening, never again on focus or reconnect', async () => {
        await renderHandoff();
        await act(async () => {
            window.dispatchEvent(new Event('focus'));
            document.dispatchEvent(new Event('visibilitychange'));
            window.dispatchEvent(new Event('online'));
        });
        await settle();
        expect(queueReads()).toBe(1);
    });

    it('names the preview it confirms', async () => {
        await renderHandoff();
        commitAnswers.push(async () => jsonResponse(201, madeOf(['i1', 'i2', 'i3'], false)));
        await confirm();
        const [sent] = callsTo(COMMIT_URL);
        expect(sent).toEqual({ intentIds: ['i1', 'i2', 'i3'], commandId: expect.any(String), expectedContentHash: previewOf(['i1', 'i2', 'i3']).contentHash });
    });

    it('shows the queue as it is now when it changed after the preview, and hands that off only on another click', async () => {
        const onDone = await renderHandoff();
        const seen = previewOf(['i1', 'i2', 'i3']);
        expect(document.getElementById('crm-finance-handoff-summary')!.textContent).toContain(eur(2_050_000));

        // The €12,600 entry is held before finance confirms.
        HELD_MEANWHILE.add('i2');
        commitAnswers.push(async () => previewChanged(['i1', 'i2', 'i3']));
        await confirm();
        expect(onDone).not.toHaveBeenCalled();
        expect(document.getElementById('crm-finance-handoff-made')).toBeNull();
        expect(document.getElementById('crm-finance-handoff-changed')!.textContent).toBe(
            'The queue changed after this selection was checked. Below is what it would hand off now: check it and confirm again.',
        );
        const summary = document.getElementById('crm-finance-handoff-summary')!;
        expect(summary.textContent).toContain(eur(790_000));
        expect(summary.textContent).not.toContain(eur(2_050_000));
        const rows = screen.getAllByRole('listitem').filter((li) => li.closest('#crm-finance-handoff-rows'));
        expect(within(rows[1]).getByText('Held for review: release it first')).toBeInTheDocument();
        // The list is not read again: what the person ticked stays what they confirm.
        expect(queueReads()).toBe(1);
        expect(document.getElementById('crm-finance-handoff-error')).toBeNull();
        expect(confirmButton().textContent).toBe('Create handoff');
        expect(confirmButton().disabled).toBe(false);

        commitAnswers.push(async () => jsonResponse(201, madeOf(['i1', 'i2', 'i3'], false)));
        await confirm();
        const [first, second] = callsTo(COMMIT_URL);
        expect(first.expectedContentHash).toBe(seen.contentHash);
        // The same selection and command, now naming the preview shown.
        expect(second).toEqual({ ...first, expectedContentHash: previewOf(['i1', 'i2', 'i3']).contentHash });
        expect(second.expectedContentHash).not.toBe(seen.contentHash);
        expect(document.getElementById('crm-finance-handoff-made-notice')).toBeInTheDocument();
        expect(onDone).toHaveBeenCalledTimes(1);
    });

    it('a changed selection drops the notice that the queue changed', async () => {
        await renderHandoff();
        HELD_MEANWHILE.add('i2');
        commitAnswers.push(async () => previewChanged(['i1', 'i2', 'i3']));
        await confirm();
        expect(document.getElementById('crm-finance-handoff-changed')).toBeInTheDocument();
        await act(async () => {
            fireEvent.click(document.getElementById('crm-finance-handoff-row-i3')!);
        });
        await settle();
        expect(document.getElementById('crm-finance-handoff-changed')).toBeNull();
        expect(callsTo(PREVIEW_URL).at(-1)).toEqual({ intentIds: ['i1', 'i2'] });
    });

    it('shows any other refusal in the server’s words and reads nothing again', async () => {
        await renderHandoff();
        commitAnswers.push(async () =>
            jsonResponse(409, {
                error: { code: 'CONFLICT', message: 'That command id was already used for another handoff.', details: { reason: 'CRM_INVOICE_HANDOFF_COMMAND_REUSED' } },
            }),
        );
        await confirm();
        expect(document.getElementById('crm-finance-handoff-error')!.textContent).toBe('That command id was already used for another handoff.');
        expect(document.getElementById('crm-finance-handoff-unanswered')).toBeNull();
        expect(confirmButton().textContent).toBe('Create handoff');
        expect(queueReads()).toBe(1);
    });

    it('holds the selection still while a handoff is out', async () => {
        await renderHandoff();
        let answer!: (r: Response) => void;
        commitAnswers.push(() => new Promise<Response>((resolve) => (answer = resolve)));
        await confirm();
        expect((document.getElementById('crm-finance-handoff-row-i1') as HTMLButtonElement).disabled).toBe(true);
        expect((document.getElementById('crm-finance-handoff-all') as HTMLButtonElement).disabled).toBe(true);
        await act(async () => {
            answer(jsonResponse(201, madeOf(['i1', 'i2', 'i3'], false)));
        });
        await settle();
        expect(document.getElementById('crm-finance-handoff-made-notice')).toBeInTheDocument();
    });

    it('offers to send a lost answer again, sends the same body, and a new selection is a new command', async () => {
        const onDone = await renderHandoff();
        commitAnswers.push(() => Promise.reject(new TypeError('network down')));
        await confirm();
        // No answer is not a refusal: the handoff may have been made.
        expect(document.getElementById('crm-finance-handoff-error')).toBeNull();
        expect(document.getElementById('crm-finance-handoff-unanswered')!.textContent).toBe(
            'No answer reached this page, and the handoff may have been made. Send again to read the result: the same handoff is replayed, never made twice.',
        );
        expect(confirmButton().textContent).toBe('Send again');
        expect(onDone).not.toHaveBeenCalled();
        expect(queueReads()).toBe(1);

        // A server error is no answer either.
        commitAnswers.push(async () => jsonResponse(502, { error: { code: 'INTERNAL', message: 'Bad gateway' } }));
        await confirm();
        expect(confirmButton().textContent).toBe('Send again');
        const [first, second] = callsTo(COMMIT_URL);
        expect(first.intentIds).toEqual(['i1', 'i2', 'i3']);
        expect(first.expectedContentHash).toBe(previewOf(['i1', 'i2', 'i3']).contentHash);
        expect(second).toEqual(first);
        expect(typeof first.commandId).toBe('string');

        // Leave one out: a new command, and the ordinary confirmation.
        await act(async () => {
            fireEvent.click(document.getElementById('crm-finance-handoff-row-i3')!);
        });
        await settle();
        expect(document.getElementById('crm-finance-handoff-unanswered')).toBeNull();
        expect(confirmButton().textContent).toBe('Create handoff');
        commitAnswers.push(async () => jsonResponse(201, madeOf(['i1', 'i2'], false)));
        await confirm();
        const third = callsTo(COMMIT_URL)[2];
        expect(third.intentIds).toEqual(['i1', 'i2']);
        expect(third.commandId).not.toBe(first.commandId);
        expect(third.expectedContentHash).toBe(previewOf(['i1', 'i2']).contentHash);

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
        queue = [QUEUE[2]];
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
        erpInvoices: [],
        reviewVoidedInErp: false,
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
        can: { hold: false, release: false, openQuote: false, recordReference: true, decideReview: false, issue: false, reconcile: false, refreshBalance: false, recordBalance: false, recordFact: false, settleErpInvoice: false },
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

    it('shows the invoice ERP issued: its issuer, its number, recorded by Inflect, and nothing to attach by hand', () => {
        const d = detail({
            intent: intent('i1', 1, 790_000, { status: 'LINKED', issuer: 'ERP', issuerLockedAt: '2026-12-14T09:00:00.000Z', version: 2 }),
            handoff: null,
            links: [link('l1', { linkSource: 'ERP', externalIssuer: 'Inflect ERP', externalReference: '0000000007', recordedByUserId: 'sys_t1' })],
            can: { ...detail().can, recordReference: false },
        });
        renderSheet(d);
        const text = document.body.textContent!;
        expect(text).toContain('By ERP, in this workspace');
        expect(text).toContain('Inflect ERP');
        expect(text).toContain('0000000007');
        expect(text).toContain('Inflect (automatic)');
        expect(document.getElementById('crm-finance-attach')).toBeNull();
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
            can: { hold: false, release: false, openQuote: false, recordReference: false, decideReview: true, issue: false, reconcile: false, refreshBalance: false, recordBalance: false, recordFact: false, settleErpInvoice: false },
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

    it('offers only to dismiss an ERP invoice that ERP voided while it waited, and says why', async () => {
        const waiting = link('l2', { linkSource: 'ERP', state: 'IN_REVIEW', reviewReasonCode: 'ISSUED_BY_ERP' });
        renderSheet(detail({
            intent: intent('i1', 1, 790_000, { status: 'IN_REVIEW', issuer: 'MANUAL', issuerLockedAt: '2026-12-14T09:00:00.000Z', version: 4 }),
            links: [waiting],
            reviewVoidedInErp: true,
            can: { hold: false, release: false, openQuote: false, recordReference: false, decideReview: true, issue: false, reconcile: false, refreshBalance: false, recordBalance: false, recordFact: false, settleErpInvoice: false },
        }));
        expect(document.getElementById('crm-finance-reference-voided')).toHaveTextContent('ERP voided this invoice while it waited. It cannot be this entry’s invoice: dismiss it.');
        await act(async () => {
            fireEvent.click(document.getElementById('crm-finance-review')!);
        });
        expect(document.getElementById('crm-finance-review-voided')).toHaveTextContent('dismiss it');
        expect(document.getElementById('crm-finance-review-decision-confirm')).toBeNull();
        expect(document.getElementById('crm-finance-review-decision-dismiss')).not.toBeNull();
    });
});
