/**
 * The screens of ERP's checks and deadlines (Inflect Business P30), rendered.
 *
 *   1. A number nobody could check says so, and keeps the older answer with its
 *      day. Asking and writing down are offered only as the server allows.
 *   2. A bill in another currency is offered the published rate with its day;
 *      taking it is the approver's act, and typing makes it a typed rate.
 *   3. The deadlines page opens on what is ahead, marks a day nobody
 *      confirmed, and records "done" only with a number.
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

const mockPush = jest.fn();
const mockRefresh = jest.fn();
jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: mockPush, replace: jest.fn(), refresh: mockRefresh, back: jest.fn(), forward: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/erp/bills',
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

import { PartySheetChecks } from '../helpers/erp-checks-screens';
import { RateProposal } from '@/app/t/[tenantSlug]/(app)/erp/_shared/RateProposal';
import { DeadlinesClient } from '@/app/t/[tenantSlug]/(app)/erp/deadlines/DeadlinesClient';
import { documentVatRows } from '@/app/t/[tenantSlug]/(app)/erp/_shared/VatCheckLine';
import { useErpT } from '@/app/t/[tenantSlug]/(app)/erp/_shared/use-erp-ui';
import { rateProposalPath, vatChecksPath, type DocumentVatCheckWire, type VatCheckWire } from '@/lib/erp/checks/checks-ui';
import { deadlinesPath, dutyHistoryPath, type DeadlinesWire, type DutyRowWire } from '@/lib/erp/duties/duties-ui';

const respond = (status: number, body: unknown) =>
    Promise.resolve({ ok: status < 400, status, json: () => Promise.resolve(body), text: () => Promise.resolve(JSON.stringify(body)) } as Response);
const refuse = (reason: string) => respond(409, { error: { code: 'CONFLICT', message: 'Raw server sentence.', details: { reason } } });
let fetchMock: jest.Mock;
beforeEach(() => {
    mockSwrStore.clear();
    for (const m of [mockMutate, mockPush, ...Object.values(mockToast)]) m.mockClear();
    fetchMock = jest.fn();
    global.fetch = ((url: RequestInfo | URL, init?: RequestInit) => (String(url).endsWith('/users/assignable') ? respond(200, []) : fetchMock(url, init))) as typeof fetch;
    window.history.replaceState(null, '', '/t/acme/erp/deadlines');
});
const el = (id: string) => document.getElementById(id) as HTMLElement;
const press = async (id: string) => { await act(async () => { fireEvent.click(el(id)); }); };
const sent = (call = 0) => ({ url: String(fetchMock.mock.calls[call][0]), body: JSON.parse(String((fetchMock.mock.calls[call][1] as RequestInit).body)) as Record<string, unknown> });

const check = (over: Partial<VatCheckWire> = {}) => ({
    id: 'c1', registrationId: 'r1', number: 'DE123456789', askedBy: 'BG200000613', source: 'VIES', outcome: 'VALID', serviceCode: null, consultationNumber: 'WAPI1', answeredOn: '2027-01-02',
    nameDiffers: false, requestedByUserId: 'u1', requestedAt: '2027-01-02T09:00:00.000Z', ...over,
}) as VatCheckWire;
const outage = check({ id: 'c2', outcome: 'UNKNOWN', serviceCode: 'MS_UNAVAILABLE', consultationNumber: null, answeredOn: null, requestedAt: '2027-01-09T09:00:00.000Z' });

describe('a VAT number in VIES', () => {
    const show = (state: string, answer: VatCheckWire | null, unanswered: VatCheckWire | null, can = { ask: true, record: true }) => {
        mockSwrStore.set(vatChecksPath('CUSTOMER', 'p1'), {
            standings: [{ registrationId: 'r1', standing: { number: 'DE123456789', state, answer, unanswered } }], checks: [unanswered, answer].filter(Boolean).map((c) => ({ ...c, trader: null })), truncated: false, can,
        });
        render(<PartySheetChecks />);
    };
    it('reads as not checked while the register is down, never as not valid', () => {
        show('UNCHECKED', null, outage);
        expect(screen.getByText('Not checked in VIES')).toBeInTheDocument();
        expect(screen.getByText(/The country's own register is down/)).toBeInTheDocument();
        expect(screen.queryByText('Not valid in VIES')).toBeNull();
    });
    it('keeps the older answer with its day beside the outage', () => {
        show('VALID', check(), outage);
        expect(screen.getByText('Valid in VIES')).toBeInTheDocument();
        expect(screen.getByText(/^on .*2027$/)).toBeInTheDocument();
        expect(screen.getByText(/Consultation number WAPI1/)).toBeInTheDocument();
        expect(screen.getByText(/without an answer/)).toBeInTheDocument();
    });
    it('offers asking only while the server allows it, and says a refusal in words', async () => {
        show('UNCHECKED', null, null, { ask: false, record: true });
        expect(el('erp-vat-check-r1-ask')).toBeNull();
        expect(el('erp-vat-check-r1-type')).toBeInTheDocument();
    });
    it('asks with the record\'s number by id, and writes down an answer with its consultation number', async () => {
        fetchMock.mockReturnValueOnce(refuse('ERP_VAT_CHECK_RUNNING')).mockReturnValueOnce(respond(201, { check: check() }));
        show('UNCHECKED', null, null);
        await press('erp-vat-check-r1-ask');
        expect(sent()).toEqual({ url: '/api/t/acme/erp/vat-checks', body: { registrationId: 'r1', bookId: 'k1', commandId: expect.any(String) } });
        expect(el('erp-vat-check-r1-refused')).toHaveTextContent('This number is being asked about already.');
        await press('erp-vat-check-r1-type');
        await press('erp-vat-check-form-confirm');
        expect(fetchMock).toHaveBeenCalledTimes(1);
        fireEvent.change(el('erp-vat-check-form-number'), { target: { value: 'WAPIHAND1' } });
        await press('erp-vat-check-form-confirm');
        expect(sent(1).body).toMatchObject({ registrationId: 'r1', bookId: 'k1', outcome: 'VALID', consultationNumber: 'WAPIHAND1', answeredOn: '2027-01-10' });
    });
    it('on a document says how it stood then, and now only when that differs', () => {
        const standing = (answer: VatCheckWire | null, unanswered: VatCheckWire | null = null) => ({ number: 'DE123456789', state: answer ? 'VALID' : 'UNCHECKED', answer, unanswered });
        const Rows = ({ value }: { value: DocumentVatCheckWire | null }) => {
            const t = useErpT();
            return <>{documentVatRows(t, value, 'issue').map(([label, node]) => <div key={label}>{label}: {node}</div>)}</>;
        };
        const { rerender } = render(<Rows value={{ then: standing(null, outage), now: standing(check({ requestedAt: '2027-01-10T09:00:00.000Z' })) } as DocumentVatCheckWire} />);
        expect(screen.getByText(/VAT number at issue/)).toHaveTextContent('Not checked in VIES');
        expect(screen.getByText(/VAT number now/)).toHaveTextContent('Valid in VIES');
        rerender(<Rows value={{ then: standing(check()), now: standing(check()) } as DocumentVatCheckWire} />);
        expect(screen.queryByText(/VAT number now/)).toBeNull();
        rerender(<Rows value={null} />);
        expect(screen.queryByText(/VAT number/)).toBeNull();
    });
});

describe('the published rate of a bill', () => {
    const proposal = { currency: 'USD', day: '2027-01-01', unitsPerEuro: '1.0389', rateDay: '2026-12-31', standing: 'LAST_BEFORE' };
    const show = (over: Record<string, unknown>, taken = false) => {
        const onTake = jest.fn();
        mockSwrStore.set(rateProposalPath('USD', '2027-01-01'), { proposal, readAt: null, can: { read: false }, ...over });
        render(<RateProposal id="erp-bill-rate" currency="USD" day="2027-01-01" taken={taken} onTake={onTake} />);
        return onTake;
    };
    it('is offered with the day it was published, and taken by a click', async () => {
        const onTake = show({});
        expect(el('erp-bill-rate-proposal')).toHaveTextContent(/1 EUR = 1\.0389 USD/);
        expect(el('erp-bill-rate-proposal')).toHaveTextContent(/The last one published before/);
        expect(onTake).not.toHaveBeenCalled();
        await press('erp-bill-rate-take');
        expect(onTake).toHaveBeenCalledWith(proposal);
    });
    it('is not offered while a later one may be out; the file is read first', async () => {
        fetchMock.mockReturnValue(respond(200, { outcome: 'FAILED', failureCode: 'TIMEOUT' }));
        show({ proposal: { ...proposal, standing: 'READ_AGAIN' }, can: { read: true } });
        expect(el('erp-bill-rate-take')).toBeNull();
        await press('erp-bill-rate-read');
        expect(sent()).toEqual({ url: '/api/t/acme/erp/reference-rates', body: {} });
        expect(el('erp-bill-rate-refused')).toHaveTextContent('The bank gave no readable answer.');
    });
    it('leaves the form alone when nothing is held and nothing may be read', () => {
        show({ proposal: null });
        expect(el('erp-bill-rate-proposal')).toBeNull();
    });
});

describe('the deadlines', () => {
    const row = (over: Partial<DutyRowWire>): DutyRowWire => ({
        code: 'VAT_PAYMENT', period: '2027-01', nominalDay: '2027-02-14', dueDay: '2027-02-15', moved: true, possiblyUntil: null, doubts: [], position: 'OWED', standing: 'OPEN', keeper: null, reference: null, doneOn: null,
        changedSince: false, count: null, authority: 'NAP', act: 'PAY', source: { text: 'ЗДДС чл. 89 ал. 1', url: 'https://dv.parliament.bg/x' }, overdue: false, task: null, recordable: true, taskable: true, ...over,
    }) as DutyRowWire;
    const rows = [
        row({ code: 'VAT_RETURN', period: '2026-12', dueDay: '2027-01-14', nominalDay: '2027-01-14', moved: false, standing: 'DONE', reference: 'N-1' }),
        row({}),
        row({ code: 'CONTRIBUTION_PAYMENT', period: '2027-03', nominalDay: '2027-04-25', dueDay: '2027-04-25', moved: false, possiblyUntil: '2027-04-26', doubts: ['MOVE_UNREAD'] }),
        row({ code: 'DIVIDEND_TAX', period: '2027-Q1', dueDay: '2027-05-05', nominalDay: '2027-04-30', position: 'CONDITIONAL' }),
    ];
    const wire = (over: Partial<DeadlinesWire> = {}): DeadlinesWire => ({
        bookId: 'k1', year: 2027, today: '2027-02-12', rows, rules: { readOn: '2026-12-30', review: 'NOT_REVIEWED' }, employmentShown: true, truncated: false, can: { record: true, noteHealth: true }, ...over,
    }) as DeadlinesWire;
    const open = (data = wire()) => {
        mockSwrStore.set(deadlinesPath('k1', '2027'), data);
        for (const r of data.rows) mockSwrStore.set(dutyHistoryPath('k1', r.code, r.period), { records: [] });
        return render(<DeadlinesClient books={[{ id: 'k1', code: 'MAIN', entityLabel: 'Main', archived: false }]} initialBookId="k1" initialYear="2027" years={['2026', '2027']} today="2027-02-12"
            initialView="coming" serverFilters={{}} deadlines={data} userId="u1" />);
    };
    const openRow = async (name: string) => { await act(async () => { fireEvent.click(screen.getByText(name)); }); };

    it('open on what is ahead, with the whole year a click away', async () => {
        open();
        expect(screen.queryByText('VAT return and ledgers')).toBeNull();
        expect(screen.getByText('Pay VAT')).toBeInTheDocument();
        expect(screen.getByText('Unconfirmed date')).toBeInTheDocument();
        expect(screen.getByText(/No accountant has checked them yet/)).toBeInTheDocument();
        await act(async () => { fireEvent.click(screen.getByText('Whole year')); });
        expect(screen.getByText('VAT return and ledgers')).toBeInTheDocument();
        expect(window.location.search).toContain('view=all');
    });

    it('show the text a day rests on and why it may be another', async () => {
        open();
        await openRow('Pay social and health contributions');
        expect(el('erp-duty-source')).toHaveAttribute('href', 'https://dv.parliament.bg/x');
        expect(el('erp-duty-doubts')).toHaveTextContent(/It may move to/);
    });

    it('take "done" only with a number', async () => {
        fetchMock.mockReturnValue(respond(201, { record: {} }));
        open();
        await openRow('Pay VAT');
        await press('erp-duty-done');
        await press('erp-duty-record-confirm');
        expect(fetchMock).not.toHaveBeenCalled();
        fireEvent.change(el('erp-duty-record-reference'), { target: { value: 'FT-1' } });
        await press('erp-duty-record-confirm');
        expect(sent()).toEqual({
            url: '/api/t/acme/erp/deadlines/records',
            body: { bookId: 'k1', dutyCode: 'VAT_PAYMENT', period: '2027-01', state: 'DONE', expectedRecordNo: 0, commandId: expect.any(String), authorityReference: 'FT-1', doneOn: '2027-02-12' },
        });
    });

    it('open a task for a duty, and offer nothing to somebody who may only read', async () => {
        fetchMock.mockReturnValue(respond(201, { opened: true }));
        const { unmount } = open();
        await openRow('Pay dividend tax');
        await press('erp-duty-task-open');
        expect(sent()).toEqual({ url: '/api/t/acme/erp/deadlines/tasks', body: { bookId: 'k1', dutyCode: 'DIVIDEND_TAX', period: '2027-Q1' } });
        unmount();
        open(wire({ can: { record: false, noteHealth: false }, rows: rows.map((r) => ({ ...r, recordable: false, taskable: false })) }));
        await openRow('Pay VAT');
        expect([el('erp-duty-done'), el('erp-duty-task-open'), el('erp-deadlines-note')]).toEqual([null, null, null]);
    });
});
