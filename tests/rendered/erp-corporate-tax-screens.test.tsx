/**
 * The corporate tax page (Inflect Business P19), rendered over one book and
 * year.
 *
 *   1. It says what the year needs next, and offers that one act only to a
 *      person who keeps the books.
 *   2. Every line keeps its number, code, source and amount; empty lines wait
 *      behind a button; what the checks found is a sentence with its figures.
 *   3. An amount is stated with its document under one command id per opening,
 *      and is removed only after the Undo has passed.
 *   4. The facts are sent back whole with the version they were read at; an
 *      old version closes the form and reads the year again.
 *   5. A frozen schedule of a version this build does not know is said, never
 *      shown in part.
 *   6. Every code the server can answer has a sentence in both languages.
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

jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), back: jest.fn(), forward: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/erp/filings/corporate-tax',
    useSearchParams: () => new URLSearchParams(''),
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

const mockUndo = jest.fn();
const mockToast = { success: jest.fn(), error: jest.fn(), info: jest.fn(), warning: jest.fn(), message: jest.fn(), dismiss: jest.fn() };
jest.mock('@/components/ui/hooks', () => ({
    ...jest.requireActual('@/components/ui/hooks'),
    useToast: () => mockToast,
    useToastWithUndo: () => mockUndo,
}));

const mockSwrStore = new Map<string, unknown>();
const mockSwrPaths: string[] = [];
const mockMutate = jest.fn(() => Promise.resolve());
jest.mock('@/lib/hooks/use-tenant-swr', () => ({
    useTenantSWR: (path: string | null, options?: { fallbackData?: unknown }) => (path && mockSwrPaths.push(path), {
        data: path && mockSwrStore.has(path) ? mockSwrStore.get(path) : options?.fallbackData,
        error: undefined,
        isLoading: false,
        isValidating: false,
        mutate: mockMutate,
    }),
}));

const mockPanel = jest.fn();
jest.mock('@/app/t/[tenantSlug]/(app)/erp/filings/packets/PacketPanel', () => ({
    PacketPanel: (props: Record<string, unknown>) => {
        mockPanel(props);
        return <div data-testid="packet-panel">{String(props.blockedNote ?? '')}</div>;
    },
}));
jest.mock('@/components/ui/user-combobox', () => ({
    ...jest.requireActual('@/components/ui/user-combobox'),
    useTenantMembers: () => ({ data: [{ id: 'u-ana', name: 'Ana Ivanova', email: 'ana@example.test' }] }),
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

import { CorporateTaxClient } from '@/app/t/[tenantSlug]/(app)/erp/filings/corporate-tax/CorporateTaxClient';
import { CitPacketContent } from '@/app/t/[tenantSlug]/(app)/erp/filings/corporate-tax/CitPacketContent';
import { CIT_LOSS_STATE_VARIANT } from '@/app/t/[tenantSlug]/(app)/erp/filings/corporate-tax/CitLosses';
import { CIT_FACT_PARTS } from '@/app/t/[tenantSlug]/(app)/erp/filings/corporate-tax/use-cit-dialog';
import {
    CIT_ADVANCE_PARTS, CIT_COLUMNS, CIT_LEFT_OUT, CIT_PLACES, CIT_REFUSALS, CIT_REFUSED_FIELDS, CIT_SOURCES, CIT_STEPS, CIT_VIEWS,
    citFindingPlace, citRowsShown, citSourceKey, citStepOf, readCitContent, type CitYearWire,
} from '@/lib/erp/cit/cit-ui';
import { computeCit, type CitInput } from '@/lib/erp/cit/compute';
import {
    CIT_ACTIVITIES, CIT_ADVANCE_REGIMES, CIT_CONTENT_CONTRACT, CIT_DONATION_FIELDS, CIT_ENTRY_KINDS, CIT_FINDING_CODES, CIT_INTEREST_FIELDS,
    CIT_LOSS_ELECTIONS, CIT_OVERPAID_USES,
} from '@/lib/erp/cit/contract';
import { CIT_ROWS } from '@/lib/erp/cit/rows';
import { citRulesetFor } from '@/lib/erp/cit/ruleset';
import { closeMoney } from '@/lib/erp/close/close-ui';

const ROOT = '/api/t/acme/erp/filings/corporate-tax';
const YEAR_PATH = '/erp/filings/corporate-tax?bookId=b1&taxYear=2026';
const ESTIMATE_PATH = '/erp/filings/corporate-tax/estimate?bookId=b1&taxYear=2026';
const ruleset = citRulesetFor(2026);
if (!ruleset) throw new Error('No rules for 2026');
const money = (minor: string) => closeMoney(minor, 'EUR', 'en');

const FACTS: NonNullable<CitInput['facts']> = {
    activity: 'ACTIVE', lossElection: 'ELECTED', advanceRegime: 'NONE', advancesDetermined: null, overpaidUse: null, donations: null, interest: null, nextYear: null,
};
/** Income of 500 000 and costs of 400 000, with one stated line of 1 000. */
const compute = (over: Partial<CitInput> = {}) => {
    const { findings, ...figures } = computeCit({
        ruleset, taxYear: 2026, incomeMinor: BigInt(50_000_000), netSalesMinor: BigInt(50_000_000), expenseMinor: BigInt(40_000_000), resultMoved: true,
        financialExpenseMinor: BigInt(0), assets: [], adjustments: [{ id: 'e1', code: '7150', amountMinor: BigInt(100_000) }],
        losses: [{ year: 2024, amountMinor: BigInt(300_000), usedMinor: BigInt(100_000) }], advances: [{ id: 'e2', code: '03', amountMinor: BigInt(50_000) }], expenseBases: [], facts: FACTS, ...over,
    });
    return { findings: [...findings], figures };
};

const entry = (over: Record<string, unknown> = {}) => ({
    id: 'e1', entryKind: 'ADJUSTMENT', entryCode: '7150', amountMinor: '100000', usedMinor: null, occurredOn: null, proofRef: 'ACC-12', proofSha256: null,
    citExplanation: 'An asset moved abroad', entryStatus: 'ACTIVE', version: 4, statedByUserId: 'u-ana', createdAt: '2027-01-10T08:00:00.000Z', removedByUserId: null,
    removedAt: null, ...over,
});

interface Year {
    basis?: 'PROVISIONAL' | 'LOCKED' | null;
    unavailable?: 'ERP_CIT_MONTHS_NOT_CLOSED' | 'ERP_FILING_NO_RULES';
    findings?: unknown[];
    entries?: unknown[];
    facts?: unknown;
    bookedTaxMinor?: string;
    input?: Partial<CitInput>;
    canManage?: boolean;
    profile?: unknown;
}
const stated = (facts: Record<string, unknown> = {}) => ({ version: 7, updatedAt: '2027-01-11T08:00:00.000Z', updatedByUserId: 'u-ana', facts: { ...FACTS, ...facts } });

function yearOf({ basis = 'PROVISIONAL', unavailable, findings = [], entries = [entry()], facts = stated(), bookedTaxMinor = '0', input, canManage = true, profile = null }: Year = {}): CitYearWire {
    return {
        bookId: 'b1', taxYear: 2026, facts, entries, profile: { revision: profile ? 3 : 0, savedAt: profile ? '2027-01-12T08:00:00.000Z' : null, value: profile, taxpayerId: '131071587', entityLabel: 'Acme Ltd' }, moreRemovedEntries: false, can: { manage: canManage },
        rules: unavailable === 'ERP_FILING_NO_RULES' ? null : { version: ruleset!.version, status: ruleset!.status, basis: ruleset!.basis, currency: 'EUR', form: ruleset!.form },
        reading: unavailable
            ? { basis: null, unavailable, months: unavailable === 'ERP_CIT_MONTHS_NOT_CLOSED' ? ['2026-11', '2026-12'] : [] }
            : {
                  basis, unavailable: null, months: [], findings, computation: { ...compute(input).figures, findings: [] },
                  close: { basis, frozen: { periodCode: '2026-12', closeRunId: 'run-12', frozenHash: 'h', resultBeforeTaxMinor: '10000000' }, bookedTaxMinor, deferredTaxMinor: '0', approvedStatements: null },
              },
    } as unknown as CitYearWire;
}

function renderYear(year: Year = {}, { view = 'computation' }: { view?: (typeof CIT_VIEWS)[number] } = {}) {
    const seed = yearOf(year);
    render(
        <CorporateTaxClient
            tenantSlug="acme"
            books={[{ id: 'b1', code: 'MAIN', entityLabel: 'Acme Ltd' }]}
            initialBookId="b1"
            initialYear="2026"
            initialYears={['2027', '2026']}
            today="2027-02-01"
            userId="u-me"
            initialView={view}
            serverFilters={{ book: 'b1', year: '2026' }}
            seed={seed}
        />,
    );
    return seed;
}

function respond(status: number, body: unknown) {
    return Promise.resolve({ ok: status < 400, status, json: () => Promise.resolve(body), text: () => Promise.resolve(JSON.stringify(body)) } as Response);
}
const refuse = (reason: string, extra: Record<string, unknown> = {}) =>
    respond(409, { error: { code: 'CONFLICT', message: 'Refused by the server.', details: { reason, ...extra } } });

let fetchMock: jest.Mock;
beforeEach(() => {
    mockSwrStore.clear();
    mockSwrPaths.length = 0;
    for (const mock of [mockMutate, mockPanel, mockToast.error, mockToast.success]) mock.mockClear();
    mockUndo.mockReset();
    fetchMock = jest.fn();
    global.fetch = fetchMock as unknown as typeof fetch;
    window.history.replaceState(null, '', '/t/acme/erp/filings/corporate-tax');
});

function sent(call = 0): { url: string; method: string; body: Record<string, unknown> } {
    const [url, init] = fetchMock.mock.calls[call] as [string, RequestInit];
    return { url, method: String(init.method), body: JSON.parse(String(init.body)) as Record<string, unknown> };
}
const byId = (id: string) => document.getElementById(id);
async function press(id: string) {
    const button = byId(id);
    if (!button) throw new Error(`No #${id} on the page`);
    await act(async () => {
        fireEvent.click(button);
    });
}
function choose(id: string, value: string) {
    fireEvent.change(screen.getByTestId(id), { target: { value } });
}
function type(id: string, value: string) {
    fireEvent.change(byId(id) as HTMLInputElement, { target: { value } });
}

describe('what the year needs next', () => {
    const blocker = { code: 'CIT_LOSS_ELECTION_MISSING', severity: 'BLOCKER' };
    const due = compute().figures.taxDueMinor;

    it.each<[string, Year, string | null]>([
        ['MONTHS', { unavailable: 'ERP_CIT_MONTHS_NOT_CLOSED' }, '/t/acme/erp/close?book=b1'],
        ['BOOK', {}, 'run-12'],
        ['LOCK', { bookedTaxMinor: due }, 'run-12'],
    ])('%s leads to the month close', (step, year, href) => {
        const seed = renderYear(year);
        expect(citStepOf(seed)).toBe(step);
        expect(byId('erp-cit-step')).toHaveAttribute('href', expect.stringContaining(href as string));
    });

    it('names the months still open before it can work anything out', () => {
        renderYear({ unavailable: 'ERP_CIT_MONTHS_NOT_CLOSED' });
        expect(byId('erp-cit-next')).toHaveTextContent('November 2026, December 2026');
        expect(screen.getByTestId('erp-cit-kpi-due')).toHaveTextContent('—');
        expect(screen.queryByTestId('erp-cit-row-0100')).toBeNull();
    });

    it('asks for the facts first when nobody stated them, and opens their form', async () => {
        renderYear({ facts: null });
        await press('erp-cit-step');
        expect(byId('erp-cit-facts-form')).toBeInTheDocument();
    });

    it('leads to what stops the filing only from another view, where it is not on screen', () => {
        renderYear({ findings: [blocker] }, { view: 'facts' });
        expect(byId('erp-cit-step')).toBeInTheDocument();
        fireEvent.click(byId('erp-cit-step') as HTMLElement);
        expect(screen.getByTestId('erp-cit-finding-CIT_LOSS_ELECTION_MISSING')).toBeInTheDocument();
        expect(byId('erp-cit-step')).toBeNull();
    });

    it('opens the filing packets of a locked year', async () => {
        renderYear({ basis: 'LOCKED' });
        await press('erp-cit-step');
        expect(window.location.search).toBe('?view=packets');
        expect(mockPanel).toHaveBeenLastCalledWith(expect.objectContaining({ bookId: 'b1', service: 'CIT_ANNUAL_RETURN', periodLabel: '2026', canPrepare: true, blockedNote: undefined }));
    });

    it('offers a reader no action and says who acts', () => {
        renderYear({ canManage: false });
        expect(byId('erp-cit-step')).toBeNull();
        expect(byId('erp-cit-next')).toHaveTextContent('Somebody who keeps the books does this.');
    });

    it('says why no packet can be prepared before the year is locked', () => {
        renderYear({}, { view: 'packets' });
        expect(mockPanel).toHaveBeenLastCalledWith(expect.objectContaining({ canPrepare: false, blockedNote: expect.stringContaining('2026') }));
    });
});

describe('the computation', () => {
    it('shows each filled line with its code, its source and its amount, and marks how final it is', () => {
        const seed = renderYear();
        const line = within(screen.getByTestId('erp-cit-row-7150'));
        expect(line.getByText(money('100000'))).toBeInTheDocument();
        expect(line.getByText(/7150/)).toBeInTheDocument();
        expect(line.getByText(/ACC-12/)).toBeInTheDocument();
        expect(byId('erp-cit-next')).toHaveTextContent('Provisional');
        expect(screen.getByTestId('erp-cit-kpi-accounting')).toHaveTextContent(money('10000000'));
        const figures = seed.reading.unavailable === null ? seed.reading.computation : null;
        expect(screen.getByTestId('erp-cit-row-1700')).toHaveTextContent(money(figures!.taxDueMinor));
    });

    it('keeps empty lines behind a button and the path to the tax always on screen', async () => {
        renderYear();
        expect(screen.queryByTestId('erp-cit-row-7130')).toBeNull();
        for (const code of ['0100', '0200', '0700', '0800', '1700', '1800']) expect(screen.getByTestId(`erp-cit-row-${code}`)).toBeInTheDocument();
        await press('erp-cit-rows-all');
        expect(screen.getByTestId('erp-cit-row-7130')).toBeInTheDocument();
        expect(citRowsShown(compute().figures.rows, true)).toHaveLength(compute().figures.rows.length);
    });

    it('says what stops the filing first, with figures as money and the place to put it right', () => {
        renderYear({
            findings: [
                { code: 'CIT_CAR_RATE', severity: 'WARNING', subject: 'FA-7', values: { ratePercent: '50', maxPercent: '25' } },
                { code: 'CIT_BOOKED_TAX_DIFFERS', severity: 'BLOCKER', values: { dueMinor: '1000000', bookedMinor: '900000' } },
            ],
        });
        const found = screen.getAllByTestId(/^erp-cit-finding-CIT_/);
        expect(found[0]).toHaveAttribute('data-testid', 'erp-cit-finding-CIT_BOOKED_TAX_DIFFERS');
        expect(found[0]).toHaveTextContent(money('1000000'));
        expect(found[0]).toHaveTextContent(money('900000'));
        expect(byId('erp-cit-finding-place-0')).toHaveAttribute('href', expect.stringContaining('run-12'));
        expect(byId('erp-cit-finding-place-1')).toHaveAttribute('href', '/t/acme/erp/assets?book=b1');
        for (const one of found) expect(one.textContent).not.toMatch(/\{\w+/);
    });

    it('fills every figure a finding really carries', () => {
        // The computation's own findings, over a year that trips many of them.
        const { findings } = compute({
            facts: { ...FACTS, lossElection: null, overpaidUse: null, advanceRegime: 'MONTHLY' }, advances: [{ id: 'e2', code: '03', amountMinor: BigInt(5_000_000) }],
            losses: [{ year: 2019, amountMinor: BigInt(300_000), usedMinor: BigInt(0) }], financialExpenseMinor: BigInt(9_000_000),
            adjustments: [{ id: 'a', code: '7090', amountMinor: BigInt(5) }, { id: 'b', code: '1500', amountMinor: BigInt(90_000_000) }],
        });
        expect(findings.length).toBeGreaterThan(3);
        renderYear({ findings });
        for (const one of screen.getAllByTestId(/^erp-cit-finding-CIT_/)) expect(one.textContent).not.toMatch(/\{(?!\w+, )\w+\}/);
    });

    it('reads the closing entry December needs only while the year is provisional', () => {
        mockSwrStore.set(ESTIMATE_PATH, { closingEntry: { adjustmentKind: 'CORPORATE_TAX', periodCode: '2026-12', runId: 'run-12', dueMinor: '1000000', bookedMinor: '1200000', toBookMinor: '-200000', proposed: null } });
        renderYear();
        const panel = screen.getByTestId('erp-cit-estimate');
        // Too much was booked: the difference is taken back, never shown as a minus.
        expect(panel).toHaveTextContent(money('200000'));
        expect(panel).not.toHaveTextContent(money('-200000'));
        expect(byId('erp-cit-estimate-run')).toHaveAttribute('href', expect.stringContaining('run-12'));
    });

    it('asks for no estimate of a locked year', () => {
        renderYear({ basis: 'LOCKED' });
        expect(mockSwrPaths).toContain(YEAR_PATH);
        expect(mockSwrPaths).not.toContain(ESTIMATE_PATH);
        expect(screen.queryByTestId('erp-cit-estimate')).toBeNull();
    });
});

describe('the amounts a person states', () => {
    async function fillAdjustment() {
        await press('erp-cit-add-ADJUSTMENT');
        choose('erp-cit-entry-code', '7150');
        type('erp-cit-entry-amount', '1 250,50');
        type('erp-cit-entry-proof', 'ACC-15');
        type('erp-cit-entry-explanation', 'A machine moved abroad in May');
    }

    it('sends one with its document, and again under the same command after no answer', async () => {
        renderYear({ entries: [] }, { view: 'amounts' });
        await fillAdjustment();
        fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch')).mockReturnValueOnce(respond(201, { id: 'e9' }));
        await press('erp-cit-entry-form-confirm');
        expect(byId('erp-cit-entry-form-error')).toBeInTheDocument();
        await press('erp-cit-entry-form-confirm');
        expect(sent(0)).toMatchObject({
            url: `${ROOT}/entries`, method: 'POST',
            body: { bookId: 'b1', taxYear: 2026, entryKind: 'ADJUSTMENT', entryCode: '7150', amount: '1250.50', proofRef: 'ACC-15', explanation: 'A machine moved abroad in May' },
        });
        expect(sent(1).body).toEqual(sent(0).body);
        expect(sent(0).body.commandId).toEqual(expect.any(String));
        expect(byId('erp-cit-entry-form')).toBeNull();
        expect(mockMutate).toHaveBeenCalled();
    });

    it('is not sent without its document or its explanation', async () => {
        renderYear({ entries: [] }, { view: 'amounts' });
        await fillAdjustment();
        expect(byId('erp-cit-entry-form-confirm')).toBeEnabled();
        type('erp-cit-entry-explanation', ' ');
        expect(byId('erp-cit-entry-form-confirm')).toBeDisabled();
        type('erp-cit-entry-explanation', 'A machine');
        type('erp-cit-entry-proof', '');
        expect(byId('erp-cit-entry-form-confirm')).toBeDisabled();
    });

    it('takes a zero only for the line where zero is an answer', async () => {
        renderYear({ entries: [] }, { view: 'amounts' });
        await fillAdjustment();
        type('erp-cit-entry-amount', '0');
        expect(byId('erp-cit-entry-form-confirm')).toBeDisabled();
        choose('erp-cit-entry-code', '1500');
        expect(byId('erp-cit-entry-form-confirm')).toBeEnabled();
        fetchMock.mockReturnValueOnce(respond(201, { id: 'e8' }));
        await press('erp-cit-entry-form-confirm');
        expect(sent().body).toMatchObject({ entryCode: '1500', amount: '0' });
    });

    it('keeps the form open on a refusal and says which field', async () => {
        renderYear({ entries: [] }, { view: 'amounts' });
        await fillAdjustment();
        fetchMock.mockReturnValueOnce(refuse('ERP_FIELD_INVALID', { field: 'proofRef' }));
        await press('erp-cit-entry-form-confirm');
        expect(byId('erp-cit-entry-form-error')).toHaveTextContent('Check the field');
        expect(byId('erp-cit-entry-amount')).toHaveValue('1 250,50');
    });

    it('asks a loss for what was already used, never more than the loss, and offers no year twice', async () => {
        renderYear({ entries: [entry({ id: 'l1', entryKind: 'LOSS', entryCode: '2024', usedMinor: '0' })] }, { view: 'amounts' });
        await press('erp-cit-add-LOSS');
        const years = within(screen.getByTestId('erp-cit-entry-code')).getAllByRole('option').map((o) => o.getAttribute('value'));
        expect(years).toContain('2025');
        expect(years).not.toContain('2024');
        choose('erp-cit-entry-code', '2025');
        type('erp-cit-entry-amount', '100');
        type('erp-cit-entry-proof', 'GDD-2025');
        type('erp-cit-entry-used', '100.01');
        expect(byId('erp-cit-entry-form-confirm')).toBeDisabled();
        type('erp-cit-entry-used', '0');
        fetchMock.mockReturnValueOnce(respond(201, { id: 'l2' }));
        await press('erp-cit-entry-form-confirm');
        expect(sent().body).toMatchObject({ entryKind: 'LOSS', entryCode: '2025', amount: '100', used: '0' });
    });

    it('asks an advance for the day it was paid', async () => {
        renderYear({ entries: [] }, { view: 'amounts' });
        await press('erp-cit-add-ADVANCE');
        choose('erp-cit-entry-code', '03');
        type('erp-cit-entry-amount', '500');
        type('erp-cit-entry-proof', 'BANK-3');
        expect(byId('erp-cit-entry-form-confirm')).toBeDisabled();
        choose('erp-cit-entry-day', '2026-03-13');
        fetchMock.mockReturnValueOnce(respond(201, { id: 'v2' }));
        await press('erp-cit-entry-form-confirm');
        expect(sent().body).toMatchObject({ entryKind: 'ADVANCE', entryCode: '03', occurredOn: '2026-03-13' });
    });

    it('takes a confirmation for a line the books fill themselves', async () => {
        const code = CIT_ROWS.find((r) => r.stated === 'ADDITION')?.code as string;
        renderYear({ entries: [] }, { view: 'amounts' });
        await fillAdjustment();
        choose('erp-cit-entry-code', code);
        expect(byId('erp-cit-entry-form-confirm')).toBeDisabled();
        await press('erp-cit-entry-addition');
        fetchMock.mockReturnValueOnce(respond(201, { id: 'e9' }));
        await press('erp-cit-entry-form-confirm');
        expect(sent().body).toMatchObject({ entryCode: code, addition: true });
    });

    it('removes one only after the Undo has passed, naming the version on screen', async () => {
        renderYear({}, { view: 'amounts' });
        fireEvent.click(screen.getByTestId('erp-cit-remove-e1'));
        expect(screen.queryByTestId('erp-cit-entry-e1')).toBeNull();
        expect(fetchMock).not.toHaveBeenCalled();
        const { action } = mockUndo.mock.calls[0][0] as { action: () => Promise<void> };
        fetchMock.mockReturnValueOnce(respond(200, { id: 'e1' }));
        await act(action);
        expect(sent()).toMatchObject({ url: `${ROOT}/entries/e1/remove`, body: { expectedVersion: 4 } });
        expect(mockMutate).toHaveBeenCalled();
    });

    it('brings one back when it is undone or refused', async () => {
        renderYear({}, { view: 'amounts' });
        fireEvent.click(screen.getByTestId('erp-cit-remove-e1'));
        const first = mockUndo.mock.calls[0][0] as { undoAction: () => void };
        act(() => first.undoAction());
        expect(screen.getByTestId('erp-cit-entry-e1')).toBeInTheDocument();
        fireEvent.click(screen.getByTestId('erp-cit-remove-e1'));
        const second = mockUndo.mock.calls[1][0] as { action: () => Promise<void>; onError: (e: unknown) => void };
        fetchMock.mockReturnValueOnce(refuse('ERP_STALE_VERSION'));
        await act(() => second.action().catch((e: unknown) => second.onError(e)));
        expect(screen.getByTestId('erp-cit-entry-e1')).toBeInTheDocument();
        expect(mockToast.error).toHaveBeenCalledTimes(1);
    });

    it('keeps what was removed on record, and offers a reader no change', async () => {
        renderYear(
            { entries: [entry(), entry({ id: 'e0', entryStatus: 'REMOVED', removedByUserId: 'u-ana', removedAt: '2027-01-12T08:00:00.000Z' })], canManage: false },
            { view: 'amounts' },
        );
        expect(screen.queryByTestId('erp-cit-entry-e0')).toBeNull();
        await press('erp-cit-removed-ADJUSTMENT');
        expect(screen.getByTestId('erp-cit-entry-e0')).toHaveTextContent('Ana Ivanova');
        expect(screen.queryByTestId('erp-cit-remove-e1')).toBeNull();
        expect(byId('erp-cit-add-ADJUSTMENT')).toBeNull();
    });
});

describe("the year's facts", () => {
    const interest = Object.fromEntries(CIT_INTEREST_FIELDS.map((f, i) => [f, String((i + 1) * 100)]));

    it('sends the whole statement back with one part changed and the version it was read at', async () => {
        renderYear({ facts: stated({ interest }) }, { view: 'facts' });
        await press('erp-cit-facts-change-nextYear');
        await press('erp-cit-facts-has-next');
        type('erp-cit-facts-net-sales', '450000');
        type('erp-cit-facts-forecast', '90000,00');
        fetchMock.mockReturnValueOnce(respond(200, {}));
        await press('erp-cit-facts-form-confirm');
        const { url, method, body } = sent();
        expect([url, method]).toEqual([`${ROOT}/facts`, 'PUT']);
        expect(body).toMatchObject({
            bookId: 'b1', taxYear: 2026, expectedVersion: 7, activity: 'ACTIVE', lossElection: 'ELECTED', donations: null,
            nextYear: { netSales: '450000', forecastProfit: '90000.00', formedInYear: null, choosesQuarterly: false },
        });
        expect((body.interest as Record<string, string>)[CIT_INTEREST_FIELDS[0]]).toBe('1.00');
    });

    it('closes on an old version, says so and reads the year again', async () => {
        renderYear({}, { view: 'facts' });
        await press('erp-cit-facts-change-year');
        fetchMock.mockReturnValueOnce(refuse('ERP_STALE_VERSION'));
        await press('erp-cit-facts-form-confirm');
        expect(byId('erp-cit-facts-form')).toBeNull();
        expect(mockToast.error).toHaveBeenCalledTimes(1);
        expect(mockMutate).toHaveBeenCalled();
    });

    it('asks for a figure in every field of a part it states, zero included', async () => {
        renderYear({}, { view: 'facts' });
        await press('erp-cit-facts-change-donations');
        await press('erp-cit-facts-has-donations');
        expect(byId('erp-cit-facts-form-confirm')).toBeDisabled();
        for (const f of CIT_DONATION_FIELDS) type(`erp-cit-facts-${f}`, '0');
        expect(byId('erp-cit-facts-form-confirm')).toBeEnabled();
    });

    it('starts with the year itself and offers a reader no change', () => {
        renderYear({ facts: null, canManage: false }, { view: 'facts' });
        expect(screen.getByTestId('erp-cit-facts-year')).toBeInTheDocument();
        expect(screen.queryByTestId('erp-cit-facts-donations')).toBeNull();
        expect(byId('erp-cit-facts-change-year')).toBeNull();
    });
});

describe("the company's details for the file", () => {
    const COMPANY = {
        companyName: 'Acme Ltd', entityKind: 'NON_FINANCIAL', address: { region: null, municipality: null, city: 'Sofia', street: '1 Vitosha', postalCode: '1000' },
        representatives: [{ name: 'Ana Ivanova', personalNumber: '******1234' }], accountant: { kind: 'FIRM', name: 'Books Ltd', companyNumber: '131071587' },
        activityCode: '62100', activityName: 'Programming', hasPlaceAbroad: false, hasIncomeAbroad: false, refund: null,
    };

    it('shows a personal number by its last four digits and sends it back as it was read', async () => {
        fetchMock.mockImplementation(() => respond(200, { revision: 4 }));
        renderYear({ profile: COMPANY }, { view: 'facts' });
        expect(byId('erp-cit-company')).toHaveTextContent('******1234');
        await press('erp-cit-company-change');
        type('erp-cit-company-address.city', 'Plovdiv');
        await press('erp-cit-company-form-confirm');
        expect(sent()).toMatchObject({
            url: `${ROOT}/profile`, method: 'PUT',
            body: { bookId: 'b1', expectedRevision: 3, profile: { address: { city: 'Plovdiv' }, representatives: [{ personalNumber: '******1234' }], refund: null } },
        });
    });

    it('marks a field the rules refuse before anything is sent', async () => {
        renderYear({ profile: COMPANY }, { view: 'facts' });
        await press('erp-cit-company-change');
        type('erp-cit-company-accountant.companyNumber', '131071588');
        await press('erp-cit-company-form-confirm');
        expect(byId('erp-cit-company-form-error')).not.toBeEmptyDOMElement();
        expect(fetchMock).not.toHaveBeenCalled();
    });
});

it('shows each tax on expenses with what it is worked out from', () => {
    renderYear({ input: { expenseBases: [{ id: 'x1', kind: 'REPRESENTATION', amountMinor: BigInt(200_000), lessMinor: BigInt(0) }] } });
    const line = screen.getByTestId('erp-cit-expense-tax-REPRESENTATION');
    expect(line).toHaveTextContent(money('200000'));
    expect(line).toHaveTextContent(money('20000'));
});

describe('the frozen schedule of an approved packet', () => {
    const content = (over: Record<string, unknown> = {}) => ({
        contract: CIT_CONTENT_CONTRACT, document: 'WORKING_SCHEDULE', notice: 'n', noticeBg: 'n', bookCode: 'MAIN', entity: 'Acme Ltd', taxYear: 2026, currency: 'EUR',
        form: ruleset.form, ruleset: ruleset.version, close: { basis: 'LOCKED', frozen: null, bookedTaxMinor: '0', deferredTaxMinor: '0', approvedStatements: null },
        computation: compute().figures, notIncluded: ['ROW_1300', 'SOMETHING_NEW'], ...over,
    });

    it('prints the same lines, the parts it leaves out and that it was not filed', () => {
        render(<CitPacketContent content={content()} currency="EUR" />);
        expect(screen.getByTestId('erp-cit-row-7150')).toHaveTextContent(money('100000'));
        expect(byId('erp-cit-packet')).toHaveTextContent('Acme Ltd');
        expect(screen.getByTestId('erp-cit-packet-left-out')).toHaveTextContent('SOMETHING_NEW');
    });

    it('still reads a schedule frozen before the taxes on expenses were part of it', () => {
        const { expenseTaxes: _later, ...earlier } = compute().figures;
        render(<CitPacketContent content={content({ contract: 'inflect-cit-schedule/1', computation: earlier })} currency="EUR" />);
        expect(screen.getByTestId('erp-cit-row-7150')).toBeInTheDocument();
        expect(byId('erp-cit-expense-taxes')).toBeNull();
    });

    it.each<[string, unknown]>([
        ['nothing', null],
        ['another version', content({ contract: 'inflect-cit-schedule/3' })],
        ['lines of another shape', content({ computation: { ...compute().figures, rows: [{ code: '0100' }] } })],
        ['an amount that is no number', content({ computation: { ...compute().figures, taxDueMinor: '12.50' } })],
        ['a list', []],
    ])('says it cannot read %s', (_what, given) => {
        expect(readCitContent(given)).toBeNull();
        render(<CitPacketContent content={given} currency="EUR" />);
        expect(byId('erp-cit-packet-unknown')).toBeInTheDocument();
        expect(byId('erp-cit-packet')).toBeNull();
    });
});

describe('every code has a sentence in both languages', () => {
    const words: Record<string, readonly string[]> = {
        view: CIT_VIEWS, step: CIT_STEPS, stepDesc: CIT_STEPS, stepAction: CIT_STEPS.filter((s) => s !== 'NO_RULES'), column: CIT_COLUMNS, columnShort: CIT_COLUMNS,
        source: [...CIT_SOURCES, 'ENTRY', 'generic'], place: CIT_PLACES, finding: [...CIT_FINDING_CODES, 'generic'], findingTitle: [...CIT_FINDING_CODES, 'generic'],
        entries: CIT_ENTRY_KINDS, part: CIT_ADVANCE_PARTS, nextRegime: CIT_ADVANCE_REGIMES, lossState: [...Object.keys(CIT_LOSS_STATE_VARIANT), 'generic'],
        activity: CIT_ACTIVITIES, lossElection: CIT_LOSS_ELECTIONS, advanceRegime: CIT_ADVANCE_REGIMES, overpaidUse: CIT_OVERPAID_USES, donation: CIT_DONATION_FIELDS,
        interest: CIT_INTEREST_FIELDS, facts: CIT_FACT_PARTS, refusal: [...CIT_REFUSALS, 'generic'], field: CIT_REFUSED_FIELDS, notIncluded: [...CIT_LEFT_OUT, 'generic'],
        row: CIT_ROWS.map((r) => r.code),
    };

    it.each(['en', 'bg'])('in %s', (language) => {
        const all = (jest.requireActual(`../../messages/${language}.json`) as { modules: { erp: { corporateTax: Record<string, Record<string, unknown>> } } }).modules.erp.corporateTax;
        const missing = Object.entries(words).flatMap(([group, codes]) => codes.filter((c) => !all[group]?.[c]).map((c) => `${group}.${c}`));
        expect(missing).toEqual([]);
    });

    it('knows the source of every amount the computation writes, and the place of every blocker', () => {
        const { figures } = compute({
            assets: (['7010', '7020', '7030', '8010', '8020'] as const).map((code) => ({
                code, amountMinor: BigInt(1000),
                about: { '7010': 'BOOK_DEPRECIATION', '7020': 'DISPOSALS_CARRYING', '7030': 'IMPAIRMENTS', '8010': 'TAX_DEPRECIATION', '8020': 'DISPOSALS_TAX_VALUE' }[code],
            })),
        });
        const unknown = figures.rows.flatMap((r) => r.sources).filter((s) => s.kind !== 'ENTRY' && citSourceKey(s) === 'generic');
        expect(unknown).toEqual([]);
        for (const code of CIT_FINDING_CODES.slice(0, 8)) expect(citFindingPlace(code)).not.toBeNull();
    });
});
