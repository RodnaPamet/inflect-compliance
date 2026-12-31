/**
 * Recording a lost book invoice again (Inflect Business, P13 follow-up), on
 * the finance queue.
 *
 *   1. The notice shows only when a book holds an invoice the restored
 *      database does not know.
 *   2. The dialog offers the entries with the invoice's figures and chooses
 *      none, not even a single one; a held entry is named and not offered.
 *   3. It sends the entry's version, the book's invoice id and one command id
 *      per choice: a lost answer is sent again under the SAME id, another
 *      choice is another command, and a stale entry is read again.
 *   4. A chosen invoice that is gone when the list is read again leaves none
 *      chosen: the one invoice left is never recorded in its place.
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

jest.mock('@/components/ui/tooltip', () => ({
    __esModule: true,
    Tooltip: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    TooltipProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    InfoTooltip: ({ content }: { content: string }) => <span>{content}</span>,
    DynamicTooltipWrapper: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

import { LostInvoices } from '@/app/t/[tenantSlug]/(app)/crm/finance/LostInvoices';
import { InvoiceAttempts } from '@/app/t/[tenantSlug]/(app)/crm/finance/InvoiceAttempts';
import {
    LOST_INVOICES_PATH,
    type AttemptWire,
    type LostCandidateWire,
    type LostInvoicesWire,
    type LostInvoiceWire,
} from '@/app/t/[tenantSlug]/(app)/crm/finance/finance-ui';

function candidate(intentId: string, over: Partial<LostCandidateWire> = {}): LostCandidateWire {
    return {
        intentId,
        version: 3,
        quoteReference: `Q-${intentId}`,
        revisionNumber: 1,
        buyerName: 'Buyer 1',
        status: 'QUEUED',
        sameCustomer: false,
        blocked: null,
        ...over,
    };
}

function invoice(over: Partial<LostInvoiceWire> = {}): LostInvoiceWire {
    return {
        connectionId: 'c1',
        connectionLabel: 'Test company book',
        externalId: '4711',
        invoiceNumber: '1000000001',
        attemptReference: `inflect:${'a'.repeat(24)}`,
        currency: 'EUR',
        grossMinor: 480_000,
        candidates: [candidate('i1'), candidate('i2', { sameCustomer: true }), candidate('i3', { blocked: 'HELD', status: 'HELD' })],
        ...over,
    };
}

const show = (over: Partial<LostInvoicesWire>) =>
    mockSwrStore.set(LOST_INVOICES_PATH, { held: true, invoices: [invoice()], truncated: false, unreadBooks: [], ...over });

const sent: Array<{ url: string; body: Record<string, unknown> }> = [];
let answers: Array<{ status: number; body: unknown } | 'LOST'> = [];
const onRecorded = jest.fn();

beforeEach(() => {
    mockSwrStore.clear();
    mockRereads.length = 0;
    sent.length = 0;
    answers = [];
    onRecorded.mockReset();
    global.fetch = jest.fn(async (url: string, init: { body: string }) => {
        sent.push({ url, body: JSON.parse(init.body) });
        const next = answers.shift() ?? { status: 201, body: {} };
        if (next === 'LOST') throw new Error('network');
        return { ok: next.status < 400, status: next.status, json: async () => next.body } as Response;
    }) as unknown as typeof fetch;
});

const openDialog = () => fireEvent.click(screen.getByRole('button', { name: 'Record lost invoice' }));
const pick = (value: string) => fireEvent.change(screen.getByTestId('crm-finance-recovery-entry'), { target: { value } });
const confirm = async (name = 'Record invoice') => {
    await act(async () => {
        fireEvent.click(screen.getByRole('button', { name }));
    });
};

it('shows nothing while no book holds an unknown invoice', () => {
    for (const lost of [{ held: false, invoices: [] }, { held: true, invoices: [] }]) {
        show(lost);
        const { container, unmount } = render(<LostInvoices onRecorded={onRecorded} />);
        expect(container).toBeEmptyDOMElement();
        unmount();
    }
});

it('offers the entries with the invoice’s figures, chooses none, and names a held one', async () => {
    show({ invoices: [invoice({ candidates: [candidate('i1'), candidate('i3', { blocked: 'HELD', status: 'HELD' })] })] });
    render(<LostInvoices onRecorded={onRecorded} />);
    openDialog();
    const select = screen.getByTestId('crm-finance-recovery-entry') as HTMLSelectElement;
    expect(select.value).toBe('__none');
    expect([...select.options].map((o) => o.value)).toEqual(['__none', 'i1']);
    expect(screen.getByText(/Q-i3 .*is held: release it first/)).toBeInTheDocument();
    await confirm();
    expect(screen.getByRole('alert')).toHaveTextContent('Choose the entry it belongs to.');
    expect(sent).toEqual([]);
});

it('records the chosen entry at its version, and a lost answer is sent again under the same command id', async () => {
    show({});
    answers = ['LOST'];
    render(<LostInvoices onRecorded={onRecorded} />);
    openDialog();
    pick('i1');
    pick('i2');
    await confirm();
    expect(onRecorded).not.toHaveBeenCalled();
    await confirm('Record again');
    expect(sent).toHaveLength(2);
    expect(sent[0]).toMatchObject({
        url: `/api/t/acme${LOST_INVOICES_PATH}`,
        body: { connectionId: 'c1', intentId: 'i2', expectedVersion: 3, externalReference: '4711' },
    });
    expect(sent[1].body).toEqual(sent[0].body);
    expect(onRecorded).toHaveBeenCalledWith('i2');
    expect(mockRereads).toEqual([LOST_INVOICES_PATH]);
});

it('reads the list again when the entry changed, and another choice is another command', async () => {
    show({});
    answers = [{ status: 409, body: { error: { message: 'stale', details: { reason: 'CRM_STALE_VERSION' } } } }];
    render(<LostInvoices onRecorded={onRecorded} />);
    openDialog();
    pick('i1');
    await confirm();
    expect(screen.getByRole('alert')).toHaveTextContent('Someone changed this entry meanwhile');
    expect(mockRereads).toEqual([LOST_INVOICES_PATH]);
    pick('i2');
    await confirm();
    expect(sent[1].body.commandId).not.toBe(sent[0].body.commandId);
});

it('a chosen invoice a colleague records meanwhile is not replaced by the one left', async () => {
    const other = invoice({ externalId: '4712', invoiceNumber: '1000000002', attemptReference: `inflect:${'b'.repeat(24)}`, candidates: [candidate('i1')] });
    show({ invoices: [invoice(), other] });
    answers = [{ status: 409, body: { error: { message: 'Already recorded', details: { reason: 'CRM_INVOICE_RECOVERY_TAG_RECORDED' } } } }];
    render(<LostInvoices onRecorded={onRecorded} />);
    openDialog();
    const invoices = () => screen.getByTestId('crm-finance-recovery-invoice') as HTMLSelectElement;
    fireEvent.change(invoices(), { target: { value: invoices().options[1].value } });
    pick('i1');
    // The refusal makes the page read the list again, and only the other invoice is left.
    show({ invoices: [other] });
    await confirm();
    expect(sent[0].body).toMatchObject({ intentId: 'i1', externalReference: '4711' });
    expect(invoices().value).toBe('__none');
    expect(screen.getByRole('button', { name: 'Record invoice' })).toBeDisabled();
    await confirm();
    expect(sent).toHaveLength(1);
    expect(onRecorded).not.toHaveBeenCalled();

    // The one left is recorded once the person chooses it and its entry.
    fireEvent.change(invoices(), { target: { value: invoices().options[1].value } });
    pick('i1');
    await confirm();
    expect(sent[1].body).toMatchObject({ intentId: 'i1', externalReference: '4712' });
});

it('says when a book could not be read in full, and offers no recording without an entry', () => {
    show({ invoices: [invoice({ candidates: [] })], unreadBooks: [{ connectionId: 'c2', connectionLabel: 'Other book', reason: 'BOOK_UNREADABLE' }] });
    render(<LostInvoices onRecorded={onRecorded} />);
    openDialog();
    expect(screen.getByText(/A book could not be read in full/)).toBeInTheDocument();
    expect(screen.getByText(/No entry that can take this invoice/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Record invoice' })).toBeDisabled();
});

it('an attempt recorded again is not shown as sent by the person who recorded it', () => {
    const recovered = {
        id: 'a1',
        connectionId: 'c1',
        attemptNumber: 1,
        effectiveState: 'ACCEPTED',
        outcomeCode: 'RECOVERED_FROM_BOOK',
        resolutionReasonCode: null,
        attemptReference: `inflect:${'a'.repeat(24)}`,
        startedByUserId: 'u-ana',
        dispatchedAt: '2026-12-14T08:00:00.000Z',
        recoveredFromBookAt: '2026-12-14T08:00:00.000Z',
        providerInvoiceId: '4711',
        providerInvoiceNumber: '1000000001',
        resolvedAt: null,
        note: null,
    } as unknown as AttemptWire;
    render(
        <InvoiceAttempts attempts={[recovered]} canReconcile connectionLabel={() => 'Test company book'} memberName={() => 'Ana'} onReconcile={jest.fn()} />,
    );
    expect(screen.getByText(/Recorded again from the book .* by Ana/)).toBeInTheDocument();
    expect(screen.queryByText(/^Sent /)).not.toBeInTheDocument();
    expect(screen.getByText(/A database restore lost this attempt/)).toBeInTheDocument();
});
