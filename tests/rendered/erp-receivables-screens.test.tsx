/**
 * The receivables page (Inflect Business P31), rendered.
 *
 *   1. The list says who owes what, how late, and what the law lets a business
 *      claim. Where there is no figure, the reason stands in its place.
 *   2. One document shows how its interest was worked out, half-year by
 *      half-year, and its dispute and reminders.
 *   3. A reminder goes only when the person ticked the text that is on screen.
 *   4. A missing rate is recorded by a person who read it.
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
            // Only the two arms the catalogue uses: one and other.
            if (params) v = (v as string).replace(/\{(\w+), plural, one \{([^}]*)\} other \{([^}]*)\}\}/g, (_m, p: string, one: string, other: string) => (Number(params[p]) === 1 ? one : other).replace('#', String(params[p])));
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
    usePathname: () => '/t/acme/erp/receivables',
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
const mockFailures = new Map<string, unknown>();
const mockMutate = jest.fn();
jest.mock('@/lib/hooks/use-tenant-swr', () => ({
    useTenantSWR: (path: string | null, options?: { fallbackData?: unknown }) => ({
        data: path && mockSwrStore.has(path) ? mockSwrStore.get(path) : options?.fallbackData,
        error: path ? mockFailures.get(path) : undefined, isLoading: false, isValidating: false,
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

import { ApiClientError } from '@/lib/api-client';
import { ReceivablesClient } from '@/app/t/[tenantSlug]/(app)/erp/receivables/ReceivablesClient';
import {
    collectionPath, customerStatementPath, LATE_RATES_PATH, receivablePath, remindersPath, statementStart,
    type CollectionWire, type LateRatesWire, type ReceivableDetailWire, type ReceivableWire, type ReminderPreviewWire, type ReminderTextWire, type StatementWire,
} from '@/lib/erp/collection-ui';

const TODAY = '2027-01-10';
const SOURCE = 'https://www.ecb.europa.eu/rates';
const respond = (status: number, body: unknown) =>
    Promise.resolve({ ok: status < 400, status, json: () => Promise.resolve(body), text: () => Promise.resolve(JSON.stringify(body)) } as Response);
const refuse = (reason: string) => respond(409, { error: { code: 'CONFLICT', message: 'Raw server sentence.', details: { reason } } });
let fetchMock: jest.Mock;
beforeEach(() => {
    mockSwrStore.clear();
    mockFailures.clear();
    for (const m of [mockMutate, mockPush, ...Object.values(mockToast)]) m.mockClear();
    fetchMock = jest.fn();
    global.fetch = ((url: RequestInfo | URL, init?: RequestInit) => (String(url).endsWith('/users/assignable') ? respond(200, []) : fetchMock(url, init))) as typeof fetch;
    window.history.replaceState(null, '', '/t/acme/erp/receivables');
});
const el = (id: string) => document.getElementById(id) as HTMLElement;
const press = async (id: string) => { await act(async () => { fireEvent.click(el(id)); }); };
const pressText = async (text: string) => { await act(async () => { fireEvent.click(screen.getByText(text)); }); };
const sent = (call = 0) => ({ url: String(fetchMock.mock.calls[call][0]), body: JSON.parse(String((fetchMock.mock.calls[call][1] as RequestInit).body)) as Record<string, unknown> });

const row = (over: Partial<ReceivableWire>) => ({
    id: 'i1', documentRef: 'INV-1', customerId: 'c1', dueDay: '2026-12-01', daysLate: 40, band: 'DAYS_31_60', currency: 'EUR', owed: '1000.00', disputed: '0.00', openDisputeId: null,
    stage: 'OVERDUE_30', lastReminder: { stage: 'OVERDUE', status: 'SENT', at: '2026-12-05T09:00:00.000Z' }, charge: { outcome: 'CALCULATED', interest: '11.60', cost: '40.00', missingHalfYears: [] }, ...over,
}) as unknown as ReceivableWire;
const noFigure = (outcome: string) => ({ outcome, interest: null, cost: null, missingHalfYears: [] }) as unknown as ReceivableWire['charge'];
const items = [
    row({}),
    row({ id: 'i2', documentRef: 'INV-2', customerId: 'c2', owed: '500.00', disputed: '200.00', openDisputeId: 'd1', lastReminder: null, charge: noFigure('NOT_A_BUSINESS') }),
    row({ id: 'i3', documentRef: null, customerId: 'c2', currency: 'USD', owed: '70.00', daysLate: 1, band: 'DAYS_1_30', lastReminder: null, charge: noFigure('NOT_IN_EURO') }),
];
const collection = (over: Partial<CollectionWire> = {}) => ({
    bookId: 'k1', asOfDay: TODAY, items, overdueCount: 3, truncated: false, withoutDueDay: 0, halfYearsWithoutRate: [],
    totals: [{ currency: 'EUR', buckets: { NOT_DUE: '300.00', DAYS_1_30: '0.00', DAYS_31_60: '1300.00', DAYS_61_90: '0.00', OVER_90: '0.00', UNAPPLIED_CREDIT: '-25.00' }, disputed: '200.00', total: '1775.00' }],
    customers: [{ id: 'c1', number: 'C-1', name: 'Alfa', business: true }, { id: 'c2', number: 'C-2', name: 'Beta', business: false }],
    can: { remind: true, recordRate: true }, ...over,
}) as unknown as CollectionWire;
const open = (data: CollectionWire | null = collection(), archived = false) => {
    if (data) mockSwrStore.set(collectionPath('k1'), data);
    return render(<ReceivablesClient books={[{ id: 'k1', code: 'MAIN', entityLabel: 'Main', archived }]} initialBookId="k1" initialCustomer={null} initialBand={null} today={TODAY} serverFilters={{}} collection={data} userId="u1" />);
};
const lineOf = (text: string) => screen.getByText(text).closest('tr') as HTMLElement;

describe('the list of receivables', () => {
    it('says how late each document is, what may be claimed for it, or why there is no figure', () => {
        open();
        expect(lineOf('INV-1')).toHaveTextContent(/Alfa.*40 days late.*1,000\.00.*51\.60.*11\.60.*of it interest.*Overdue.*Sent to the test box/);
        expect(lineOf('INV-2')).toHaveTextContent(/200\.00.*of it disputed.*Not a business.*Not reminded/);
        expect(lineOf('Document without a number')).toHaveTextContent(/1 day late.*Not in euro/);
        expect(el('erp-receivables-notice')).toHaveTextContent(/puts them in no journal and on no invoice. No accountant has checked these rules yet/);
    });
    it('adds up what is owed by age, with the disputed part beside it', () => {
        open();
        const card = el('erp-receivables-totals-EUR');
        expect(card).toHaveTextContent(/Total in EUR.*1,775\.00/);
        expect(card).toHaveTextContent(/31 to 60 days late.*1,300\.00/);
        expect(card).toHaveTextContent(/Disputed.*200\.00/);
    });
    it('warns about a half-year without a rate and about what it leaves out', async () => {
        open(collection({ halfYearsWithoutRate: ['2027-07-01'], withoutDueDay: 2, truncated: true, overdueCount: 900 }));
        expect(el('erp-receivables-rate-missing')).toHaveTextContent('Second half of 2027');
        expect(el('erp-receivables-notice')).toHaveTextContent(/2 documents have no due date/);
        expect(el('erp-receivables-notice')).toHaveTextContent(/Only the 3 oldest of 900/);
        await press('erp-receivables-record-rate');
        expect(el('erp-record-rate-value')).toBeInTheDocument();
    });
    it('says a book is too large instead of showing that nobody owes anything', () => {
        mockFailures.set(collectionPath('k1'), new ApiClientError('Too large', 'CONFLICT', 409, { reason: 'ERP_REPORT_TOO_LARGE' }));
        open(null);
        expect(el('erp-receivables-error')).toHaveTextContent(/more customer documents than can be read at once/);
        expect(el('erp-receivables-totals-EUR')).toBeNull();
    });
    it('offers reminders and recording only as the server allows, and no reminder in an archived book', () => {
        const { unmount } = open(collection({ can: { remind: false, recordRate: false }, halfYearsWithoutRate: ['2027-07-01'] }));
        expect([el('erp-receivables-review'), el('erp-receivables-record-rate')]).toEqual([null, null]);
        unmount();
        open(collection(), true);
        expect(el('erp-receivables-review')).toBeNull();
    });
});

describe('one overdue document', () => {
    const detail = (over: Partial<ReceivableDetailWire> = {}) => ({
        id: 'i1', bookId: 'k1', asOfDay: TODAY, documentRef: 'INV-1', customer: { id: 'c1', name: 'Alfa' }, entryDay: '2026-11-01', dueDay: '2026-12-01', daysLate: 40, currency: 'EUR', amount: '1500.00', owed: '1000.00', dispute: null,
        charge: {
            outcome: 'CALCULATED', interest: '11.60', cost: '40.00', missingHalfYears: [], daysNotCalculated: 0,
            segments: [
                { halfYear: '2026-07-01', fromDay: '2026-12-02', toDay: '2026-12-31', days: 30, mainRate: '2.40', yearlyRate: '10.40', source: SOURCE, amount: '8.58', parts: [{ fromDay: '2026-12-02', toDay: '2026-12-31', days: 30, owed: '1000.00' }] },
                { halfYear: '2027-01-01', fromDay: '2027-01-01', toDay: TODAY, days: 10, mainRate: '2.90', yearlyRate: '10.90', source: SOURCE, amount: '3.02', parts: [{ fromDay: '2027-01-01', toDay: TODAY, days: 10, owed: '1000.00' }] },
            ],
        },
        reminders: [{ id: 'r1', stage: 'OVERDUE', status: 'WITHDRAWN', withdrawnReason: 'AMOUNT_CHANGED', amount: '1500.00', currency: 'EUR', asOfDay: '2026-12-05', at: '2026-12-05T09:00:00.000Z', reviewedByUserId: null, interest: null, cost: null }],
        can: { dispute: true }, ...over,
    }) as unknown as ReceivableDetailWire;
    const openOne = async (data = detail(), archived = false) => {
        mockSwrStore.set(receivablePath('i1'), data);
        open(collection(), archived);
        await pressText('INV-1');
    };
    it('shows each half-year with its rate, where the rate is from, and the sum', async () => {
        await openOne();
        const [first, second] = within(el('erp-receivable-segments')).getAllByRole('listitem');
        expect(first).toHaveTextContent(/Second half of 2026.*8\.58.*2\.40%.*10\.40%.*1,000\.00 × 10\.40% × 30 ÷ 360/);
        expect(second).toHaveTextContent(/First half of 2027.*3\.02.*2\.90%.*10\.90%.*× 10 ÷ 360/);
        expect(within(first).getByRole('link')).toHaveAttribute('href', SOURCE);
        expect(el('erp-receivable-charge')).toHaveTextContent(/11\.60.*40\.00.*51\.60/);
        expect(el('erp-receivable-reminders')).toHaveTextContent(/Withdrawn.*Made before reminders were read one by one.*the amount owed had changed/);
    });
    it('gives the reason and no interest where a rate is missing, and lets it be recorded', async () => {
        await openOne(detail({ charge: { outcome: 'RATE_MISSING', interest: null, cost: '40.00', missingHalfYears: ['2027-07-01'], daysNotCalculated: 0, segments: [] } as unknown as ReceivableDetailWire['charge'] }));
        expect(el('erp-receivable-no-figure')).toHaveTextContent('Second half of 2027');
        expect(el('erp-receivable-charge')).toHaveTextContent(/No figure.*40\.00/);
        expect(el('erp-receivable-charge')).not.toHaveTextContent('Together');
        await press('erp-receivable-record-rate');
        expect(el('erp-record-rate-value')).toBeInTheDocument();
    });
    it('records a dispute only with a reason, and words a refusal', async () => {
        fetchMock.mockReturnValueOnce(refuse('ERP_DISPUTE_OPEN')).mockReturnValueOnce(respond(201, {}));
        await openOne();
        await press('erp-receivable-raise');
        await press('erp-raise-dispute-confirm');
        expect(fetchMock).not.toHaveBeenCalled();
        fireEvent.change(el('erp-raise-dispute-amount'), { target: { value: '250,50' } });
        fireEvent.change(screen.getByTestId('erp-raise-dispute-code'), { target: { value: 'QUALITY' } });
        await press('erp-raise-dispute-confirm');
        expect(screen.getByText('This document already has an open dispute.')).toBeInTheDocument();
        await press('erp-raise-dispute-confirm');
        expect(sent()).toEqual({ url: '/api/t/acme/erp/open-items/i1/disputes', body: { amount: '250.50', disputeCode: 'QUALITY', commandId: expect.any(String) } });
        // Sent again under the same command, so a lost answer records one dispute.
        expect(sent(1).body).toEqual(sent().body);
        expect(el('erp-raise-dispute-amount')).toBeNull();
        expect(mockMutate).toHaveBeenCalledWith(collectionPath('k1'));
    });
    it('closes the dispute that is on screen, by its version', async () => {
        fetchMock.mockReturnValue(respond(200, {}));
        await openOne(detail({ dispute: { id: 'd1', amount: '250.00', code: 'PRICE', raisedAt: '2026-12-20T09:00:00.000Z', version: 3 } as unknown as ReceivableDetailWire['dispute'] }));
        expect(el('erp-receivable-disputed')).toHaveTextContent(/250\.00.*Reason: Price\. No reminder is due while it is open/);
        expect(el('erp-receivable-raise')).toBeNull();
        await press('erp-receivable-resolve');
        fireEvent.change(screen.getByTestId('erp-resolve-dispute-code'), { target: { value: 'WITHDRAWN' } });
        await press('erp-resolve-dispute-confirm');
        expect(sent()).toEqual({ url: '/api/t/acme/erp/disputes/d1/resolve', body: { expectedVersion: 3, resolutionCode: 'WITHDRAWN' } });
    });
    it('offers no dispute to a reader or in an archived book', async () => {
        await openOne(detail(), true);
        expect(el('erp-receivable-facts')).toBeInTheDocument();
        expect(el('erp-receivable-raise')).toBeNull();
    });
    it('opens the customer\'s statement over the last three months', async () => {
        mockSwrStore.set(customerStatementPath('k1', 'c1', statementStart(TODAY), TODAY), {
            balances: [{ currency: 'EUR', opening: '100.00', movement: '1400.00', closingBalance: '1500.00', owed: '1000.00', disputed: '0.00' }],
            lines: [{ id: 'l1', entryDay: '2026-11-01', documentRef: 'INV-7', amount: '1500.00', currency: 'EUR', owed: '1000.00' }],
        } as unknown as StatementWire);
        await openOne();
        await press('erp-receivable-statement');
        expect(el('erp-statement-EUR')).toHaveTextContent(/Owed at the start.*100\.00.*Owed at the end.*1,500\.00/);
        expect(screen.getByText('INV-7').closest('li')).toHaveTextContent(/1,000\.00.*still owed/);
    });
});

describe('reading reminders before they go', () => {
    const text = (id: string, over: Partial<ReminderTextWire> = {}) => ({
        openItemId: id, stage: 'OVERDUE', documentRef: `INV-${id}`, customer: { id: 'c1', name: 'Alfa' }, dueDay: '2026-12-01', owed: '1000.00', currency: 'EUR', interest: null, cost: null, chargesLeftOut: null,
        text: { bg: { subject: `Тема ${id}`, body: `Писмо ${id}` }, en: { subject: `Subject ${id}`, body: `Letter ${id}` } }, reviewHash: `hash-${id}`, ...over,
    }) as unknown as ReminderTextWire;
    const preview = (over: Partial<ReminderPreviewWire> = {}) => ({
        bookId: 'k1', asOfDay: TODAY, withLateCharges: false, truncated: false, reminders: [text('a'), text('b')], changedSince: 0, waiting: 0, deliveryActive: false, can: { send: true }, ...over,
    }) as unknown as ReminderPreviewWire;
    const withCharges = preview({ withLateCharges: true, reminders: [text('a', { reviewHash: 'hash-a-charged' }), text('b', { chargesLeftOut: 'NOT_IN_EURO' } as Partial<ReminderTextWire>)] });
    const review = async (data = preview()) => {
        mockSwrStore.set(remindersPath('k1', TODAY, false), data);
        mockSwrStore.set(remindersPath('k1', TODAY, true), withCharges);
        open();
        await press('erp-receivables-review');
    };
    const answer = (over: Record<string, unknown>) => respond(200, { written: 1, sent: 1, withdrawn: 0, changed: 0, results: [], channel: 'SINK', ...over });

    it('shows each text in full in either language, and says no e-mail goes to a customer', async () => {
        await review();
        expect(el('erp-review-no-email')).toHaveTextContent(/No e-mail is sent to customers yet/);
        expect(screen.getByText('Letter a')).toBeInTheDocument();
        await press('erp-review-bg');
        expect(screen.getByText('Писмо a')).toBeInTheDocument();
        expect(screen.queryByText('Letter a')).toBeNull();
    });
    it('sends nothing unticked, then exactly the ticked text by its hash', async () => {
        fetchMock.mockReturnValue(answer({ results: [{ openItemId: 'b', stage: 'OVERDUE', outcome: 'SENT' }] }));
        await review();
        await press('erp-review-reminders-confirm');
        expect(fetchMock).not.toHaveBeenCalled();
        await press('erp-review-b-OVERDUE');
        expect(el('erp-review-reminders-confirm')).toHaveTextContent('Send 1 reminder');
        await press('erp-review-reminders-confirm');
        expect(sent()).toEqual({
            url: '/api/t/acme/erp/books/k1/due-reminders',
            body: { asOfDay: TODAY, withLateCharges: false, reminders: [{ openItemId: 'b', stage: 'OVERDUE', reviewHash: 'hash-b' }] },
        });
        expect(mockToast.success).toHaveBeenCalledWith('1 reminder sent to the test box.');
        expect(el('erp-review-list')).toBeNull();
    });
    it('drops the tick of a text that changes when the interest is named, and keeps the other', async () => {
        fetchMock.mockReturnValue(answer({}));
        await review();
        await press('erp-review-a-OVERDUE');
        await press('erp-review-b-OVERDUE');
        await press('erp-review-charges');
        expect(screen.getByText(/The interest is not named: the document is not in euro/)).toBeInTheDocument();
        expect(el('erp-review-a-OVERDUE')).toHaveAttribute('data-state', 'unchecked');
        await press('erp-review-reminders-confirm');
        expect(sent().body).toEqual({ asOfDay: TODAY, withLateCharges: true, reminders: [{ openItemId: 'b', stage: 'OVERDUE', reviewHash: 'hash-b' }] });
    });
    it('stays open when one changed meanwhile, with the ticks gone and the new text read', async () => {
        fetchMock.mockReturnValue(answer({ sent: 0, results: [{ openItemId: 'a', stage: 'OVERDUE', outcome: 'CHANGED' }] }));
        await review();
        await press('erp-review-a-OVERDUE');
        await press('erp-review-reminders-confirm');
        expect(el('erp-review-changed')).toHaveTextContent(/1 reminder changed after you read it and did not go/);
        expect(el('erp-review-a-OVERDUE')).toHaveAttribute('data-state', 'unchecked');
        expect(mockMutate).toHaveBeenCalledWith(remindersPath('k1', TODAY, false));
        expect(mockToast.success).not.toHaveBeenCalled();
    });
    it('finishes what was read earlier without any new tick', async () => {
        fetchMock.mockReturnValue(answer({ sent: 2 }));
        await review(preview({ reminders: [], waiting: 2 }));
        expect(el('erp-review-empty')).toBeInTheDocument();
        expect(el('erp-review-waiting')).toHaveTextContent('2 reminders were read earlier');
        await press('erp-review-reminders-confirm');
        expect(sent().body).toMatchObject({ reminders: [] });
    });
});

describe('the rates', () => {
    const rate = (fromDay: string, over: Record<string, unknown> = {}) => ({ fromDay, mainRate: '2.15', source: SOURCE, readOn: '2027-01-01', revision: null, recordedByUserId: null, ...over });
    const show = async (can = true) => {
        mockSwrStore.set(LATE_RATES_PATH, {
            points: 8, rates: [rate('2026-01-01'), rate('2026-07-01', { mainRate: '2.40' }), rate('2027-01-01', { mainRate: '3.00', revision: 1, recordedByUserId: 'u1' })], can: { record: can },
        } as unknown as LateRatesWire);
        open();
        await press('erp-receivables-rates');
    };
    it('say which came with Inflect and which a person recorded; only the latter is corrected', async () => {
        await show();
        expect(el('erp-late-rates')).toHaveTextContent(/Second half of 2026.*2\.40%.*Comes with Inflect/);
        expect(el('erp-late-rates-correct-2027-01-01')).toBeInTheDocument();
        expect(el('erp-late-rates-correct-2026-07-01')).toBeNull();
        // Nothing to record: every half-year up to today has its rate.
        expect(el('erp-late-rates-record')).toBeNull();
    });
    it('offer a reader nothing to change', async () => {
        await show(false);
        expect(el('erp-late-rates-correct-2027-01-01')).toBeNull();
    });
    it('take a rate typed with a comma, refuse one that is no percent, and word a refusal', async () => {
        fetchMock.mockReturnValueOnce(refuse('ERP_LATE_RATE_KNOWN')).mockReturnValueOnce(respond(201, {}));
        open(collection({ halfYearsWithoutRate: ['2027-07-01'] }));
        await press('erp-receivables-record-rate');
        fireEvent.change(el('erp-record-rate-value'), { target: { value: '2,155' } });
        await press('erp-record-rate-confirm');
        expect(fetchMock).not.toHaveBeenCalled();
        expect(screen.getByText(/Type a percent with at most two decimals/)).toBeInTheDocument();
        fireEvent.change(el('erp-record-rate-value'), { target: { value: '2,65' } });
        await press('erp-record-rate-confirm');
        expect(sent()).toEqual({ url: '/api/t/acme/erp/late-interest-rates', body: { fromDay: '2027-07-01', mainRate: '2.65', source: expect.stringContaining('ecb.europa.eu') } });
        expect(screen.getByText('Inflect already has the rate of this half-year.')).toBeInTheDocument();
        await press('erp-record-rate-confirm');
        expect(mockToast.success).toHaveBeenCalledWith('The rate is recorded: Second half of 2027.');
        expect(mockMutate).toHaveBeenCalledWith(collectionPath('k1'));
    });
});
