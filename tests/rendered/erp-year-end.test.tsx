/**
 * The year-end page (Inflect Business P35), rendered over one book and year.
 *
 *   1. It says which of the five steps comes next, and that the tax return
 *      stays blocked until the activity report's number is recorded.
 *   2. A number goes out trimmed, with its receipt, at the version read; one
 *      that is no number cannot be sent.
 *   3. The owner's decision is sent only once the whole result is placed.
 *   4. A company with no activity is asked for neither report nor statements.
 *   5. A person with no right to change anything is offered nothing.
 *   6. Every code the server can answer has a sentence in both languages.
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
    usePathname: () => '/t/acme/erp/year-end',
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

import { YearEndClient } from '@/app/t/[tenantSlug]/(app)/erp/year-end/YearEndClient';
import { ACTIVITY_CLOSED_REASONS, ACTIVITY_FINDINGS, ACTIVITY_KEEP_REASONS, ACTIVITY_STATUS_VARIANT, INVENTORY_STATUS_VARIANT, OWNER_DECISION_STATUS_VARIANT, YEAR_END_REFUSALS, YEAR_END_STANDINGS, YEAR_END_STEPS, type YearEndWire } from '@/lib/erp/year-end/year-end-ui';
import { INVENTORY_AREAS, INVENTORY_OUTCOMES, LOSS_ALLOCATIONS, PROFIT_ALLOCATIONS } from '@/lib/erp/year-end/rules';

const ROOT = '/api/t/acme/erp/books/b1/year-end';
const SHA = 'a'.repeat(64);

const noneOf = { submit: false, approve: false, return: false, withdraw: false, recordFiled: false, withdrawNumber: false, keep: false };
const report = (over: Record<string, unknown> = {}, can: Partial<typeof noneOf> = {}) => ({
    id: 'r1', fiscalYear: 2026, revision: 1, reportKind: 'WORKSHEET', reportStatus: 'APPROVED', version: 3, blockerCount: 0, warningCount: 0, closedCode: null, keptCode: null,
    approvedAlone: false, incomingNumber: null, filedOn: null, proofRef: null, correctsReportId: null, toCorrect: false, createdAt: '2027-02-01T08:00:00.000Z', can: { ...noneOf, ...can }, ...over,
});
const FILED = report({ id: 'r0', reportStatus: 'FILED', incomingNumber: '2026/1234', filedOn: '2027-02-10', proofRef: 'MAIL-9' });
const decision = (over: Record<string, unknown> = {}) => ({
    id: 'd1', decisionNo: 1, decidedOn: '2027-02-20', decisionStatus: 'ACTIVE', outdated: false, version: 1, proofRef: 'Safe 7',
    allocations: [{ code: 'DIVIDEND', minor: '4000000' }, { code: 'RETAINED', minor: '6000000' }], can: { remove: true }, ...over,
});

interface Year { noActivity?: boolean; reports?: unknown[]; decisions?: unknown[]; inventories?: unknown[]; taxReturn?: unknown; statements?: unknown; can?: boolean; resultMinor?: string }
function wire({ noActivity = false, reports = [], decisions = [], inventories = [], taxReturn = null, statements, can = true, resultMinor = '10000000' }: Year = {}): YearEndWire {
    return {
        bookId: 'b1', fiscalYear: 2026, rehearsal: false, noActivity,
        inventory: { items: inventories, truncated: false, netSalesMinor: '50000000', exempt: false, exemptLimitMinor: '13000000', can: { state: can } },
        activityReport: {
            items: reports, truncated: false, statementsReady: true, proposal: { details: {}, empty: [] }, can: { prepare: can, recordNumber: can },
            form: { formCode: 'K', dueOn: '2027-06-30', correctableUntil: '2027-09-30' },
        },
        taxReturn, statements: statements ?? { set: null, published: null, facts: { channel: 'SINGLE_ENTRY_POINT', deadline: '2027-09-30' } },
        ownerDecision: { items: decisions, truncated: false, result: { minor: resultMinor, currency: 'EUR', from: '2027-02-01', places: resultMinor.startsWith('-') ? LOSS_ALLOCATIONS : PROFIT_ALLOCATIONS }, can: { record: can && decisions.length === 0 } },
    } as unknown as YearEndWire;
}
const show = (seed: YearEndWire) =>
    render(
        <YearEndClient tenantSlug="acme" books={[{ id: 'b1', code: 'MAIN', entityLabel: 'Acme Ltd' }]} initialBookId="b1" initialYear="2026" initialYears={['2026']} today="2027-03-05" serverFilters={{ book: 'b1', year: '2026' }} seed={seed} />,
    );

function respond(status: number, body: unknown) {
    return Promise.resolve({ ok: status < 400, status, json: () => Promise.resolve(body), text: () => Promise.resolve(JSON.stringify(body)) } as Response);
}
const refuse = (reason: string) => respond(409, { error: { code: 'CONFLICT', message: 'Refused by the server.', details: { reason } } });

let fetchMock: jest.Mock;
beforeEach(() => {
    mockSwrStore.clear();
    for (const mock of [mockMutate, mockToast.error, mockToast.success]) mock.mockClear();
    mockUndo.mockReset();
    fetchMock = jest.fn(() => respond(201, { id: 'x1' }));
    global.fetch = fetchMock as unknown as typeof fetch;
});
const sent = (call = 0) => {
    const [url, init] = fetchMock.mock.calls[call] as [string, RequestInit];
    return { url, body: JSON.parse(String(init.body)) as Record<string, unknown> };
};
const byId = (id: string) => document.getElementById(id);
async function press(id: string) {
    const button = byId(id);
    if (!button) throw new Error(`No #${id} on the page`);
    await act(async () => {
        fireEvent.click(button);
    });
}
const type = (id: string, value: string) => fireEvent.change(byId(id) as HTMLInputElement, { target: { value } });
const pick = (id: string, value: string) => fireEvent.change(screen.getByTestId(id), { target: { value } });
const standing = (step: string) => screen.getByTestId(`erp-year-end-step-${step}`);

describe('what the year needs next', () => {
    it.each<[string, Year, string]>([
        ['the count', {}, 'INVENTORY'],
        ['the activity report', { inventories: [{ inventoryStatus: 'APPROVED' }] }, 'ACTIVITY'],
        ['a filed report to correct, before anything else', { reports: [{ ...FILED, toCorrect: true }] }, 'ACTIVITY'],
        ['the tax return', { inventories: [{ inventoryStatus: 'APPROVED' }], reports: [FILED] }, 'TAX_RETURN'],
        ['the owner', { inventories: [{ inventoryStatus: 'APPROVED' }], reports: [FILED], taxReturn: { id: 'p1', revision: 1, packetStatus: 'SETTLED', settledOutcome: 'ACCEPTED' } }, 'OWNER_DECISION'],
    ])('leads to %s', (_what, year, step) => {
        const full = year.inventories ? { ...year, inventories: year.inventories.map((i) => ({ id: 'i1', revision: 1, inventoryKind: 'COUNTED', countedOn: '2026-12-31', areas: null, netSalesMinor: null, proofRef: 'INV-1', approvedAlone: false, version: 2, can: { approve: false, decline: false }, ...(i as object) })) } : year;
        show(wire(full));
        const words = (jest.requireActual('../../messages/en.json') as { modules: { erp: { yearEnd: { next: Record<string, string> } } } }).modules.erp.yearEnd.next;
        expect(byId('erp-year-end-next')).toHaveTextContent(words[step]);
    });

    it('keeps the tax return blocked until the report has its number', () => {
        const { unmount } = show(wire({ reports: [report()] }));
        expect(byId('erp-year-end-tax-blocked')).toHaveTextContent(/cannot be marked ready until the number/);
        unmount();
        show(wire({ reports: [FILED] }));
        expect(byId('erp-year-end-tax-blocked')).toBeNull();
        expect(byId('erp-year-end-TAX_RETURN')).toHaveTextContent('2026/1234');
    });

    it('asks a company with no activity for neither report nor statements', () => {
        show(wire({ noActivity: true }));
        for (const step of ['ACTIVITY', 'STATEMENTS']) expect(standing(step)).toHaveTextContent('Not needed');
        expect(byId('erp-year-end-tax-blocked')).toBeNull();
        expect(byId('erp-year-end-activity-add')).toBeNull();
    });

    it('offers a reader nothing to change', () => {
        show(wire({ can: false, reports: [FILED], decisions: [decision({ can: { remove: false } })] }));
        const names = screen.getAllByRole('button').map((b) => b.id).filter((id) => id.startsWith('erp-year-end'));
        // The figures of a worksheet may still be read.
        expect(names).toEqual(['erp-year-end-report-1-open']);
    });
});

describe('the number of the activity report', () => {
    it('is sent trimmed, with its receipt, at the version read', async () => {
        show(wire({ reports: [report({}, { recordFiled: true })] }));
        await press('erp-year-end-report-1-filed');
        type('erp-year-end-number', '<b>7</b>');
        pick('erp-year-end-filed-on', '2027-03-01');
        type('erp-year-end-number-paper-ref', 'MAIL-10');
        type('erp-year-end-number-paper-sha', SHA.toUpperCase());
        expect(byId('erp-year-end-number-form-confirm')).toBeDisabled();
        type('erp-year-end-number', ' 2026/777 ');
        await press('erp-year-end-number-form-confirm');
        expect(sent()).toEqual({
            url: `${ROOT}/activity-reports/r1/filed`,
            body: { expectedVersion: 3, incomingNumber: '2026/777', filedOn: '2027-03-01', proof: { evidenceReference: 'MAIL-10', sha256: SHA } },
        });
        expect(mockToast.success).toHaveBeenCalled();
    });

    it('keeps what was typed when refused, and closes on an old version', async () => {
        fetchMock.mockImplementationOnce(() => refuse('ERP_ACTIVITY_STATEMENTS_CHANGED')).mockImplementationOnce(() => refuse('ERP_STALE_VERSION'));
        show(wire({ reports: [report({ reportStatus: 'DRAFT' }, { submit: true })] }));
        await press('erp-year-end-report-1-submit');
        await press('erp-year-end-step-form-confirm');
        expect(byId('erp-year-end-step-form-error')).not.toBeEmptyDOMElement();
        expect(byId('erp-year-end-step-form-error')?.textContent).not.toMatch(/ERP_|Refused by the server/);
        await press('erp-year-end-step-form-confirm');
        expect(byId('erp-year-end-step-form')).toBeNull();
        expect(mockToast.error).toHaveBeenCalledTimes(1);
        expect(mockMutate).toHaveBeenCalled();
    });
});

describe("the owner's decision", () => {
    it('is sent only once the whole profit is placed', async () => {
        show(wire());
        await press('erp-year-end-decision-add');
        pick('erp-year-end-decided-on', '2027-02-20');
        type('erp-year-end-decision-paper-ref', 'Safe 7');
        type('erp-year-end-decision-paper-sha', SHA);
        type('erp-year-end-allocation-DIVIDEND', '40 000');
        expect(byId('erp-year-end-decision-form-confirm')).toBeDisabled();
        type('erp-year-end-allocation-RETAINED', '60000,00');
        await press('erp-year-end-decision-form-confirm');
        expect(sent()).toEqual({
            url: `${ROOT}/owner-decisions`,
            body: {
                commandId: expect.any(String), fiscalYear: 2026, decidedOn: '2027-02-20', proof: { evidenceReference: 'Safe 7', sha256: SHA },
                allocations: [{ code: 'DIVIDEND', minor: '4000000' }, { code: 'RETAINED', minor: '6000000' }],
            },
        });
    });

    it('asks where a loss goes, not a profit', async () => {
        show(wire({ resultMinor: '-500000' }));
        await press('erp-year-end-decision-add');
        expect(byId('erp-year-end-allocation-CARRIED_FORWARD')).toBeInTheDocument();
        expect(byId('erp-year-end-allocation-DIVIDEND')).toBeNull();
    });

    it('is removed only after the Undo has passed', async () => {
        show(wire({ decisions: [decision()] }));
        await press('erp-year-end-decision-1-remove');
        expect(screen.queryByTestId('erp-year-end-decision-1')).toBeNull();
        expect(fetchMock).not.toHaveBeenCalled();
        await act(async () => (mockUndo.mock.calls[0][0] as { action: () => Promise<void> }).action());
        expect(sent()).toEqual({ url: `${ROOT}/owner-decisions/d1/remove`, body: { expectedVersion: 1 } });
    });
});

describe('every code has a sentence in both languages', () => {
    const words: Record<string, readonly string[]> = {
        step: YEAR_END_STEPS, next: YEAR_END_STEPS, standing: YEAR_END_STANDINGS, refusal: [...YEAR_END_REFUSALS, 'generic'], closed: [...ACTIVITY_CLOSED_REASONS, 'generic'], keep: ACTIVITY_KEEP_REASONS,
        finding: [...ACTIVITY_FINDINGS, 'generic'], activityStatus: Object.keys(ACTIVITY_STATUS_VARIANT), inventoryStatus: Object.keys(INVENTORY_STATUS_VARIANT), decisionStatus: Object.keys(OWNER_DECISION_STATUS_VARIANT),
        area: INVENTORY_AREAS, outcome: INVENTORY_OUTCOMES, allocation: [...PROFIT_ALLOCATIONS, ...LOSS_ALLOCATIONS], allocationHint: [...PROFIT_ALLOCATIONS, ...LOSS_ALLOCATIONS],
    };
    it.each(['en', 'bg'])('in %s', (language) => {
        const all = (jest.requireActual(`../../messages/${language}.json`) as { modules: { erp: { yearEnd: Record<string, Record<string, unknown>> } } }).modules.erp.yearEnd;
        expect(Object.entries(words).flatMap(([group, codes]) => codes.filter((c) => !all[group]?.[c]).map((c) => `${group}.${c}`))).toEqual([]);
    });
});
