/**
 * The VAT and VIES screens (Inflect Business P17), rendered over one book and
 * month.
 *
 *   1. The month's strip says what is due and what is still open. A document
 *      opens its decision only where the server lets this person decide, and
 *      the decision builds the body the route takes.
 *   2. One opening of a dialog is one command: sent again after no answer it
 *      carries the same id, and the next opening carries another.
 *   3. A refusal is a sentence, never the reason code.
 *   4. A held decision about a filed month asks how it is corrected.
 *   5. A return offers exactly the server's steps, says when it is out of
 *      date or has differences nobody signed, and says that an incoming
 *      number does not close it.
 *   6. Whether one person may approve is the owner's switch. It says what it
 *      changes, warns whoever is about to act alone, and marks what they did.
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
    usePathname: () => '/t/acme/erp/tax',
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
const mockMutate = jest.fn(() => Promise.resolve());
jest.mock('@/lib/hooks/use-tenant-swr', () => ({
    useTenantSWR: (path: string | null, options?: { fallbackData?: unknown }) => ({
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

import { TaxClient } from '@/app/t/[tenantSlug]/(app)/erp/tax/TaxClient';
import { PackageClient } from '@/app/t/[tenantSlug]/(app)/erp/tax/packages/[packageId]/PackageClient';
import { vatChecksPath } from '@/lib/erp/checks/checks-ui';
import {
    TAX_CORRECTION_BASES,
    TAX_EXCLUSION_REASONS,
    TAX_LINE_PROBLEMS,
    TAX_PACKAGE_FINDINGS,
    TAX_REFUSALS,
    TAX_UNSUPPORTED_REASONS,
    taxAdvanceBlock,
    taxEntriesPath,
    taxPackagesPath,
    taxRulesPath,
    taxSourcesPath,
    type ErpTaxView,
    type TaxApproverSettingWire,
    type TaxEntryDetailWire,
    type TaxEntryRow,
    type TaxPackageDetailWire,
    type TaxPackageRow,
    type TaxRulesWire,
    type TaxSourceRow,
    type TaxSourcesWire,
} from '@/lib/erp/tax-ui';
import { BRIDGE_GROUPS, BRIDGE_SIGNOFF_CODE_LIST } from '@/lib/erp/vat/bridge';
import { BG_VAT_RULESET, ERP_TAX_CORRECTIONS, ERP_TAX_EXCLUSIONS, ERP_TAX_UNSUPPORTED } from '@/lib/erp/vat/ruleset';

const BOOK = { id: 'b1', code: 'MAIN', entityLabel: 'Acme Ltd' };
const PERIODS = ['2026-02', '2026-03', '2026-04'];
const TODAY = '2026-04-08';

function rulesWire(over: Partial<TaxRulesWire> = {}): TaxRulesWire {
    const { version, periodsFrom, periodsTo, retrievedOn, rounding, codes, sources, openQuestions } = BG_VAT_RULESET;
    return {
        bookId: 'b1', periodCode: '2026-03', version, hash: 'h'.repeat(64), periodsFrom, periodsTo, retrievedOn, rounding, codes, sources, openQuestions,
        deadline: { nominalDay: '2026-04-14', dueDay: '2026-04-14', moved: false }, approved: false, reviews: [], can: { review: false }, ...over,
    } as unknown as TaxRulesWire;
}

function sourceRow(id: string, over: Partial<TaxSourceRow> = {}): TaxSourceRow {
    return {
        sourceKind: 'SALES_DOCUMENT', sourceId: id, sourceHash: 'x', register: 'SALES', voided: false, sign: 1, documentCode: '01', documentNumber: `10${id}`,
        documentDay: '2026-03-12', taxPointDay: '2026-03-12', naturalPeriodCode: '2026-03', currency: 'EUR',
        counterparty: { vatNumber: 'BG123456789', companyNumber: '123456789', legalName: 'Beta Ltd', countryCode: 'BG' }, subject: null,
        lines: [{ lineNo: 1, netMinor: 100000, vatMinor: 20000, vatRateBp: 2000 }], netMinor: 100000, vatMinor: 20000, relatesToDocumentId: null,
        unresolved: 'NOT_DECIDED', entry: null, heldEntryId: null, suggestions: ['OUT_DOM_20'], ...over,
    } as unknown as TaxSourceRow;
}

const BILL = {
    sourceKind: 'SUPPLIER_BILL', register: 'PURCHASES', counterparty: { vatNumber: 'BG200', companyNumber: null, legalName: 'Gamma Ltd', countryCode: 'BG' },
    suggestions: ['IN_DOM_20'],
} as unknown as Partial<TaxSourceRow>;

function sourcesWire(rows: TaxSourceRow[], classify = true): TaxSourcesWire {
    return {
        periodCode: '2026-03', rows,
        counts: { total: rows.length, unresolved: rows.filter((r) => r.unresolved !== null).length, included: 0, excluded: 0, blocked: 1, held: 2 },
        can: { classify },
    } as TaxSourcesWire;
}

function entryRow(id: string, over: Partial<TaxEntryRow> = {}): TaxEntryRow {
    return {
        id, bookId: 'b1', sourceKind: 'SALES_DOCUMENT', sourceId: 's1', sourceHash: 'x', register: 'SALES', documentCode: '01', documentNumber: '1077',
        documentDay: '2026-03-12', taxPointDay: '2026-03-12', originPeriodCode: '2026-03', periodCode: '2026-03', currency: 'EUR',
        counterparty: { vatNumber: 'BG123456789', companyNumber: null, legalName: 'Beta Ltd', countryCode: 'BG' }, subject: null,
        lines: [{ lineNo: 1, taxCode: 'OUT_DOM_20', baseMinor: 100000, vatMinor: 20000, deduction: null }], evidenceCodes: [], supportRef: null,
        originalEntryId: null, supersedesEntryId: null, rulesetVersion: 'BG-VAT/2026.1', entryStatus: 'HELD', holdCode: 'PERIOD_FILED', blockCode: null,
        exclusionCode: null, correctionBasis: null, decidedByUserId: null, decidedAt: null, contentHash: 'c', createdByUserId: 'u-ana', version: 4,
        createdAt: '2026-03-13T08:00:00.000Z', ...over,
    } as unknown as TaxEntryRow;
}

function respond(status: number, body: unknown) {
    return Promise.resolve({ ok: status < 400, status, json: () => Promise.resolve(body), text: () => Promise.resolve(JSON.stringify(body)) } as Response);
}
const refuse = (reason: string, extra: Record<string, unknown> = {}) =>
    respond(409, { error: { code: 'CONFLICT', message: 'Refused by the server.', details: { reason, ...extra } } });

let fetchMock: jest.Mock;
beforeEach(() => {
    mockSwrStore.clear();
    for (const mock of [mockPush, mockRefresh, mockMutate, mockToast.error, mockToast.success]) mock.mockClear();
    fetchMock = jest.fn();
    global.fetch = fetchMock as unknown as typeof fetch;
});

function sent(call = 0): { url: string; body: Record<string, unknown> } {
    const [url, init] = fetchMock.mock.calls[call] as [string, RequestInit];
    return { url, body: JSON.parse(String(init.body)) as Record<string, unknown> };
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

function renderMonth(
    view: ErpTaxView,
    sources: TaxSourcesWire,
    rules = rulesWire(),
    readsFiler = false,
    serverFilters: Record<string, string> = { book: 'b1', period: '2026-03' },
) {
    return render(
        <TaxClient
            books={[BOOK]}
            initialBookId="b1"
            initialPeriods={PERIODS}
            today={TODAY}
            initialView={view}
            serverFilters={serverFilters}
            rules={{ path: taxRulesPath('b1', '2026-03'), data: rules }}
            sources={{ path: taxSourcesPath('b1', '2026-03'), data: sources }}
            readsFiler={readsFiler}
        />,
    );
}

describe("the month's documents", () => {
    it('says what is due and what is still open, above every view', () => {
        renderMonth('documents', sourcesWire([sourceRow('s1')]), rulesWire({ deadline: { nominalDay: '2026-06-14', dueDay: '2026-06-15', moved: true } } as Partial<TaxRulesWire>));
        expect(screen.getByTestId('erp-tax-kpi-due').textContent).toMatch(/15/);
        expect(screen.getByTestId('erp-tax-kpi-due').textContent).toMatch(/14/);
        expect(screen.getByTestId('erp-tax-kpi-rules').textContent).toContain('BG-VAT/2026.1');
        expect(screen.getByTestId('erp-tax-kpi-rules').textContent).toMatch(/Not approved yet/);
        expect(screen.getByTestId('erp-tax-kpi-undecided').textContent).toContain('1');
        expect(screen.getByTestId('erp-tax-kpi-stopped').textContent).toContain('3');
    });

    it('opens the same month when the URL names neither a book nor a month', () => {
        renderMonth('documents', sourcesWire([sourceRow('s1')]), rulesWire(), false, {});
        expect(screen.getByText('10s1')).toBeTruthy();
    });

    it('offers a decision only where the server lets this person decide, and never beside one that waits', () => {
        const { unmount } = renderMonth('documents', sourcesWire([sourceRow('s1')], false));
        expect(screen.getByText('10s1')).toBeTruthy();
        expect(byId('erp-tax-classify-s1')).toBeNull();
        expect(byId('erp-tax-record-new')).toBeNull();
        unmount();
        renderMonth('documents', sourcesWire([sourceRow('s1'), sourceRow('s2', { heldEntryId: 'e2' })]));
        expect(byId('erp-tax-classify-s1')).not.toBeNull();
        expect(byId('erp-tax-classify-s2')).toBeNull();
        expect(byId('erp-tax-record-new')).not.toBeNull();
    });

    it('includes a sale with the suggested code, and reads the month again', async () => {
        fetchMock.mockReturnValue(respond(201, { entryStatus: 'INCLUDED' }));
        renderMonth('documents', sourcesWire([sourceRow('s1')]));
        await press('erp-tax-classify-s1');
        expect((screen.getByTestId('erp-tax-classify-code-0') as HTMLSelectElement).value).toBe('OUT_DOM_20');
        // Only the codes the server takes for a sale at 20% are offered.
        expect(within(screen.getByTestId('erp-tax-classify-code-0')).getAllByRole('option')).toHaveLength(2);
        await press('erp-tax-classify-confirm');
        expect(sent().url).toBe('/api/t/acme/erp/tax/entries');
        expect(sent().body).toEqual({
            bookId: 'b1', commandId: expect.any(String), sourceKind: 'SALES_DOCUMENT', sourceId: 's1', decision: 'INCLUDE',
            lines: [{ lineNo: 1, taxCode: 'OUT_DOM_20' }],
        });
        expect(byId('erp-tax-classify')).toBeNull();
        expect(mockMutate).toHaveBeenCalled();
    });

    describe('a service to an EU business, which rests on its VAT number', () => {
        const GERMAN = {
            counterparty: { vatNumber: 'DE123456788', companyNumber: null, legalName: 'Kunde GmbH', countryCode: 'DE' }, customerId: 'cust1',
            lines: [{ lineNo: 1, netMinor: 100000, vatMinor: 0, vatRateBp: 0, ground: 'EU_SERVICE_21_2' }], vatMinor: 0, suggestions: ['OUT_EU_SERVICE'],
        } as unknown as Partial<TaxSourceRow>;
        const checks = (state: 'VALID' | 'INVALID' | 'UNCHECKED') => ({
            standings: [{ registrationId: 'r1', standing: { number: 'DE123456788', state, answeredOn: null, unanswered: state === 'UNCHECKED' } }], rows: [], can: { ask: false, record: true },
        });

        it('stays undecided until VIES confirms the number or a person names other proof', async () => {
            fetchMock.mockReturnValue(respond(201, { entryStatus: 'INCLUDED' }));
            mockSwrStore.set(vatChecksPath('CUSTOMER', 'cust1'), checks('INVALID'));
            renderMonth('documents', sourcesWire([sourceRow('s1', { ...GERMAN, numberStanding: 'INVALID' })]));
            expect(screen.getByText('VIES has not confirmed the VAT number.')).toBeTruthy();
            await press('erp-tax-classify-s1');
            expect(byId('erp-tax-classify-number-open')).not.toBeNull();
            expect(byId('erp-tax-classify-number-record')?.getAttribute('href')).toBe('/t/acme/erp/customers?customer=cust1');
            await press('erp-tax-classify-confirm');
            expect(fetchMock).not.toHaveBeenCalled();
            type('erp-tax-classify-proof', 'Certificate 7');
            await press('erp-tax-classify-confirm');
            expect(sent().body).toMatchObject({ lines: [{ lineNo: 1, taxCode: 'OUT_EU_SERVICE' }], numberProofRef: 'Certificate 7' });
        });

        it('asks for no proof of a number VIES confirms', async () => {
            fetchMock.mockReturnValue(respond(201, { entryStatus: 'INCLUDED' }));
            mockSwrStore.set(vatChecksPath('CUSTOMER', 'cust1'), checks('VALID'));
            renderMonth('documents', sourcesWire([sourceRow('s1', { ...GERMAN, numberStanding: 'VALID' })]));
            expect(screen.queryByText('VIES has not confirmed the VAT number.')).toBeNull();
            await press('erp-tax-classify-s1');
            expect(byId('erp-tax-classify-number-open')).toBeNull();
            await press('erp-tax-classify-confirm');
            expect(sent().body).not.toHaveProperty('numberProofRef');
        });
    });

    it('never chooses a deduction for the person', async () => {
        fetchMock.mockReturnValue(respond(201, { entryStatus: 'INCLUDED' }));
        renderMonth('documents', sourcesWire([sourceRow('p1', BILL)]));
        await press('erp-tax-classify-p1');
        await press('erp-tax-classify-confirm');
        expect(fetchMock).not.toHaveBeenCalled();
        // The refusal stands outside the form, which scrolls when it is long.
        expect(byId('erp-tax-classify')?.contains(byId('erp-tax-classify-error'))).toBe(false);
        expect(byId('erp-tax-classify-error')).not.toBeNull();
        choose('erp-tax-classify-deduction-0', 'PARTIAL');
        // The list reports the chosen option chosen again as no option at all.
        choose('erp-tax-classify-deduction-0', '__none');
        expect((screen.getByTestId('erp-tax-classify-deduction-0') as HTMLSelectElement).value).toBe('PARTIAL');
        await press('erp-tax-classify-confirm');
        expect(sent().body.lines).toEqual([{ lineNo: 1, taxCode: 'IN_DOM_20', deduction: 'PARTIAL' }]);
    });

    it("asks for the protocol's own number and day where the tax is ours to charge", async () => {
        fetchMock.mockReturnValue(respond(201, { entryStatus: 'INCLUDED' }));
        const bill = sourceRow('p2', {
            ...BILL, suggestions: [null], vatMinor: 0, lines: [{ lineNo: 1, netMinor: 50000, vatMinor: 0, vatRateBp: 0 }],
        } as unknown as Partial<TaxSourceRow>);
        renderMonth('documents', sourcesWire([bill]));
        await press('erp-tax-classify-p2');
        choose('erp-tax-classify-code-0', 'IN_SERVICE_RC');
        choose('erp-tax-classify-deduction-0', 'FULL');
        await press('erp-tax-classify-confirm');
        expect(fetchMock).not.toHaveBeenCalled();
        type('erp-tax-classify-protocol-number', '15');
        fireEvent.change(screen.getByTestId('erp-tax-classify-protocol-day'), { target: { value: '2026-03-20' } });
        await press('erp-tax-classify-confirm');
        expect(sent().body).toMatchObject({ protocolNumber: '15', protocolDay: '2026-03-20', lines: [{ lineNo: 1, taxCode: 'IN_SERVICE_RC', deduction: 'FULL' }] });
    });

    it('shows a protocol issued here as facts, and does not send its number back', async () => {
        fetchMock.mockReturnValue(respond(201, { entryStatus: 'INCLUDED' }));
        const abroad = { ...BILL, suggestions: [null], vatMinor: 0, lines: [{ lineNo: 1, netMinor: 50000, vatMinor: 0, vatRateBp: 0 }] };
        renderMonth('documents', sourcesWire([sourceRow('p3', {
            ...abroad, sentIn: { currency: 'USD', netMinor: 62500, eurRate: '1.25', eurRateDay: '2026-03-19' },
            protocol: { id: 'pr1', documentNumber: '0000000015', protocolDay: '2026-03-20', taxPointDay: '2026-03-19' },
        } as unknown as Partial<TaxSourceRow>)]));
        await press('erp-tax-classify-p3');
        expect(byId('erp-tax-classify-sent-in')?.textContent).toContain('1.25');
        choose('erp-tax-classify-code-0', 'IN_SERVICE_RC');
        choose('erp-tax-classify-deduction-0', 'FULL');
        expect(byId('erp-tax-classify-protocol')?.textContent).toContain('0000000015');
        expect(byId('erp-tax-classify-protocol-number')).toBeNull();
        await press('erp-tax-classify-confirm');
        expect(Object.keys(sent().body)).not.toEqual(expect.arrayContaining([expect.stringMatching(/^protocol|^taxPoint/)]));
        expect(sent().body).toMatchObject({ lines: [{ lineNo: 1, taxCode: 'IN_SERVICE_RC', deduction: 'FULL' }] });
    });

    it('links to the bill where its protocol is still missing', async () => {
        const row = sourceRow('p4', { ...BILL, suggestions: [null], vatMinor: 0, lines: [{ lineNo: 1, netMinor: 50000, vatMinor: 0, vatRateBp: 0 }] } as unknown as Partial<TaxSourceRow>);
        renderMonth('documents', sourcesWire([row]));
        await press('erp-tax-classify-p4');
        choose('erp-tax-classify-code-0', 'IN_SERVICE_RC');
        expect(byId('erp-tax-classify-protocol-bill')).toHaveAttribute('href', `/t/acme/erp/bills/${row.sourceId}`);
    });

    it('leaves a document out only with a reason and what supports it', async () => {
        fetchMock.mockReturnValue(respond(201, { entryStatus: 'HELD' }));
        renderMonth('documents', sourcesWire([sourceRow('s1')]));
        await press('erp-tax-classify-s1');
        await press('erp-tax-classify-decision-exclude');
        await press('erp-tax-classify-confirm');
        expect(fetchMock).not.toHaveBeenCalled();
        choose('erp-tax-classify-reason', 'DUPLICATE');
        type('erp-tax-classify-support', 'Memo 7');
        await press('erp-tax-classify-confirm');
        expect(sent().body).toMatchObject({ decision: 'EXCLUDE', exclusionCode: 'DUPLICATE', supportRef: 'Memo 7' });
        expect(sent().body).not.toHaveProperty('lines');
    });

    it('is one command per opening: the same id when no answer came, another when opened again', async () => {
        fetchMock.mockRejectedValueOnce(new Error('offline')).mockReturnValue(respond(201, { entryStatus: 'INCLUDED' }));
        renderMonth('documents', sourcesWire([sourceRow('s1')]));
        await press('erp-tax-classify-s1');
        await press('erp-tax-classify-confirm');
        expect(byId('erp-tax-classify-error')).not.toBeNull();
        await press('erp-tax-classify-confirm');
        await press('erp-tax-classify-s1');
        await press('erp-tax-classify-confirm');
        const ids = [0, 1, 2].map((n) => sent(n).body.commandId);
        expect(ids[0]).toBe(ids[1]);
        expect(ids[2]).not.toBe(ids[0]);
    });

    it('says a refusal in words, line by line, and never shows a code', async () => {
        fetchMock
            .mockReturnValueOnce(refuse('ERP_TAX_CLASSIFICATION', { problems: [{ lineNo: 1, problem: 'EU_VAT_NUMBER_MISSING' }] }))
            .mockReturnValueOnce(refuse('ERP_SOMETHING_NEW'));
        renderMonth('documents', sourcesWire([sourceRow('s1')]));
        await press('erp-tax-classify-s1');
        for (const line of ['1', '']) {
            await press('erp-tax-classify-confirm');
            const said = byId('erp-tax-classify-error')?.textContent ?? '';
            expect(said).not.toBe('');
            expect(said).toContain(line);
            expect(said).not.toMatch(/[A-Z]+_[A-Z]+/);
            expect(said).not.toMatch(/^erp\./);
        }
    });

    it('records a customs declaration no document of the book stands for', async () => {
        fetchMock.mockReturnValue(respond(201, { entryStatus: 'HELD' }));
        renderMonth('documents', sourcesWire([]));
        await press('erp-tax-record-new');
        choose('erp-tax-manual-kind', 'CUSTOMS');
        type('erp-tax-manual-number', '26BG001');
        for (const id of ['erp-tax-manual-day', 'erp-tax-manual-tax-point']) {
            const day = screen.queryByTestId(id);
            if (day) fireEvent.change(day, { target: { value: '2026-03-18' } });
        }
        type('erp-tax-manual-name', 'Customs Agency');
        type('erp-tax-manual-country', 'BG');
        type('erp-tax-manual-base', '1000');
        type('erp-tax-manual-vat', '200,50');
        choose('erp-tax-manual-deduction', 'FULL');
        type('erp-tax-manual-support', 'File 12');
        await press('erp-tax-manual-confirm');
        expect(byId('erp-tax-manual-error')?.textContent ?? null).toBeNull();
        expect(sent().body).toMatchObject({
            sourceKind: 'MANUAL', decision: 'INCLUDE', evidenceCodes: ['CUSTOMS_DECLARATION'],
            manual: { register: 'PURCHASES', documentCode: '07', documentNumber: '26BG001', lines: [{ taxCode: 'IN_IMPORT_20', vat: '200.50', deduction: 'FULL' }] },
        });
    });
});

describe('the decisions', () => {
    function openHeld(can: Partial<TaxEntryDetailWire['can']>, own = false, over: Partial<TaxEntryRow> = {}) {
        const entry = entryRow('e1', over);
        mockSwrStore.set(taxEntriesPath('b1', '2026-03'), { rows: [entry], nextCursor: null });
        mockSwrStore.set('/erp/tax/entries/e1', { entry, history: [entry], own, can: { decide: false, replace: false, ...can } });
        renderMonth('decisions', sourcesWire([]));
        fireEvent.click(screen.getByText('1077'));
    }

    it('shows a held decision to anybody, and its answer only to whom the server names', () => {
        openHeld({});
        expect(byId('erp-tax-entry-held')).not.toBeNull();
        expect(byId('erp-tax-entry-accept')).toBeNull();
        expect(byId('erp-tax-entry-decline')).toBeNull();
    });

    it.each(['accept', 'decline'])('warns whoever decides their own record: %s', async (outcome) => {
        openHeld({ decide: true }, true);
        expect(byId('erp-tax-entry-alone')).toBeNull();
        await press(`erp-tax-entry-${outcome}`);
        expect(document.body.textContent).toMatch(/one person did both/);
    });

    it('marks a decision one person made alone', () => {
        openHeld({}, false, { entryStatus: 'EXCLUDED', decidedAlone: true, decidedByUserId: 'u-ana' });
        expect(byId('erp-tax-entry-alone')?.textContent).toMatch(/One person recorded and decided this/);
    });

    it('asks how a filed month is corrected before it accepts', async () => {
        fetchMock.mockReturnValue(respond(200, {}));
        openHeld({ decide: true });
        await press('erp-tax-entry-accept');
        await press('erp-tax-entry-decision-confirm');
        expect(fetchMock).not.toHaveBeenCalled();
        choose('erp-tax-decision-basis', 'DISCOVERY_PERIOD');
        choose('erp-tax-decision-period', '2026-04');
        await press('erp-tax-entry-decision-confirm');
        expect(sent()).toEqual({
            url: '/api/t/acme/erp/tax/entries/e1/decision',
            body: { expectedVersion: 4, outcome: 'ACCEPT', correctionBasis: 'DISCOVERY_PERIOD', periodCode: '2026-04' },
        });
    });

    it('reads a decision again when somebody changed it, and asks the person to act again', async () => {
        fetchMock.mockReturnValue(refuse('ERP_STALE_VERSION'));
        openHeld({ decide: true });
        await press('erp-tax-entry-decline');
        await press('erp-tax-entry-decision-confirm');
        expect(byId('erp-tax-entry-decision')).toBeNull();
        expect(mockToast.error).toHaveBeenCalledTimes(1);
        expect(mockMutate).toHaveBeenCalled();
    });
});

const packageRow = (over: Partial<TaxPackageRow>): TaxPackageRow =>
    ({
        id: 'p1', bookId: 'b1', taxService: 'VAT_RETURN', periodCode: '2026-03', revision: 1, currency: 'EUR', packageStatus: 'DRAFT', blockerCount: 0,
        warningCount: 0, payableMinor: 12000, refundableMinor: 0, incomingNumber: null, createdAt: '2026-04-02T08:00:00.000Z', ...over,
    }) as unknown as TaxPackageRow;

describe('the returns', () => {
    const path = taxPackagesPath('b1', '2026-03');

    it('makes only the return the month has none of, and opens it', async () => {
        fetchMock.mockReturnValue(respond(201, { id: 'p9' }));
        mockSwrStore.set(path, { rows: [packageRow({})], nextCursor: null, can: { prepare: true } });
        renderMonth('returns', sourcesWire([sourceRow('s1')]));
        await press('erp-tax-return-new');
        expect(byId('erp-tax-generate-open')).not.toBeNull();
        expect((screen.getByTestId('erp-tax-generate-service') as HTMLSelectElement).value).toBe('VIES_RETURN');
        await press('erp-tax-generate-confirm');
        expect(sent().body).toEqual({ bookId: 'b1', periodCode: '2026-03', service: 'VIES_RETURN', commandId: expect.any(String) });
        expect(mockPush).toHaveBeenCalledWith(expect.stringMatching(/^\/t\/acme\/erp\/tax\/packages\/p9/));
    });

    it('offers none to a reader, nor beside two under way', () => {
        mockSwrStore.set(path, { rows: [], nextCursor: null, can: { prepare: false } });
        const { unmount } = renderMonth('returns', sourcesWire([]));
        expect(byId('erp-tax-return-new')).toBeNull();
        unmount();
        mockSwrStore.set(path, {
            rows: [packageRow({}), packageRow({ id: 'p2', taxService: 'VIES_RETURN', packageStatus: 'RECEIVED' })], nextCursor: null, can: { prepare: true },
        });
        renderMonth('returns', sourcesWire([]));
        expect(byId('erp-tax-return-new')).toBeNull();
    });
});

describe('the setup', () => {
    it('sends the opinion with the exact rules on screen, and only to a reviewer', async () => {
        const { unmount } = renderMonth('setup', sourcesWire([]));
        expect(byId('erp-tax-rules-review')).toBeNull();
        expect(byId('erp-tax-filer')).toBeNull();
        unmount();
        fetchMock.mockReturnValue(respond(201, {}));
        renderMonth('setup', sourcesWire([]), rulesWire({ can: { review: true } } as Partial<TaxRulesWire>));
        await press('erp-tax-rules-review');
        choose('erp-tax-review-outcome', 'APPROVED');
        type('erp-tax-review-opinion', 'Opinion 3');
        await press('erp-tax-review-confirm');
        expect(sent().url).toBe('/api/t/acme/erp/tax/rules/reviews');
        expect(sent().body).toMatchObject({ bookId: 'b1', periodCode: '2026-03', rulesetHash: 'h'.repeat(64), reviewOutcome: 'APPROVED', opinionRef: 'Opinion 3' });
    });
});

describe('whether one person may approve', () => {
    const PATH = '/erp/tax/approver-setting?bookId=b1';
    function openSetting(over: Partial<TaxApproverSettingWire> = {}) {
        mockSwrStore.set(PATH, { bookId: 'b1', secondApprover: true, revision: 0, history: [], can: { change: true }, ...over });
        return renderMonth('setup', sourcesWire([]));
    }

    it('is shown to everybody and offered to the owner alone', () => {
        const { unmount } = openSetting({ can: { change: false } });
        expect(screen.getByTestId('erp-tax-approver').textContent).toMatch(/Second person needed.*Only the workspace owner/);
        expect(byId('erp-tax-approver-edit')).toBeNull();
        unmount();
        openSetting();
        expect(byId('erp-tax-approver-edit')).not.toBeNull();
        expect(screen.getByTestId('erp-tax-approver').textContent).not.toMatch(/Only the workspace owner/);
    });

    it('says what turning it off means before it sends the revision on screen', async () => {
        fetchMock.mockReturnValue(respond(200, {}));
        openSetting({ revision: 2 });
        await press('erp-tax-approver-edit');
        const dialog = screen.getByRole('dialog');
        expect(dialog.textContent).toMatch(/late corrections and documents left out/);
        expect(dialog.textContent).toMatch(/marked for good/);
        await press('erp-tax-approver-change-confirm');
        expect(sent()).toEqual({ url: '/api/t/acme/erp/tax/approver-setting', body: { bookId: 'b1', secondApprover: false, expectedRevision: 2 } });
        expect((fetchMock.mock.calls[0][1] as RequestInit).method).toBe('PUT');
        expect(mockToast.success).toHaveBeenCalled();
    });

    it('turns it back on, and keeps when it was changed', async () => {
        fetchMock.mockReturnValue(respond(200, {}));
        openSetting({
            secondApprover: false, revision: 1,
            history: [{ revision: 1, secondApprover: false, changedByUserId: 'u-owner', createdAt: '2026-04-05T08:00:00.000Z' }] as unknown as TaxApproverSettingWire['history'],
        });
        expect(screen.getByTestId('erp-tax-approver').textContent).toMatch(/One person is enough.*One person enough from/);
        await press('erp-tax-approver-edit');
        await press('erp-tax-approver-change-confirm');
        expect(sent().body).toEqual({ bookId: 'b1', secondApprover: true, expectedRevision: 1 });
    });

    it('says a refusal in words', async () => {
        fetchMock.mockReturnValue(refuse('ERP_TAX_APPROVER_OWNER_ONLY'));
        openSetting();
        await press('erp-tax-approver-edit');
        await press('erp-tax-approver-change-confirm');
        expect(screen.getByRole('dialog').textContent).not.toMatch(/ERP_TAX_|Refused by the server/);
        expect(screen.getByRole('alert').textContent).toMatch(/owner/i);
    });
});

const NOTHING = {
    sign: false, submit: false, approve: false, returnToPreparer: false, withdraw: false, handOff: false, recordReceipt: false, recordDecision: false, downloadFiles: false,
};
type Detail = Omit<Partial<TaxPackageDetailWire>, 'can' | 'package'> & { can?: Partial<typeof NOTHING>; made?: Record<string, unknown> };

function detailWire({ can, made, ...over }: Detail = {}): TaxPackageDetailWire {
    const boxes = Object.fromEntries(
        ['01', '11', '12', '13', '14', '15', '16', '17', '18', '19', '20', '21', '22', '23', '24', '30', '31', '32', '40', '41', '42', '43', '50', '60', '70', '71', '80', '81', '82'].map(
            (b) => [b, 0],
        ),
    );
    return {
        package: {
            id: 'p1', bookId: 'b1', taxService: 'VAT_RETURN', periodCode: '2026-03', revision: 1, currency: 'EUR', packageStatus: 'DRAFT',
            rulesetVersion: 'BG-VAT/2026.1', rulesetHash: 'h'.repeat(64), blockerCount: 0, warningCount: 0, entryIds: ['e1'], version: 6,
            boxes: { ...boxes, '01': 100000, '20': 20000, '11': 100000, '21': 20000, '50': 20000, coefficientBp: 10000 },
            bridge: {
                ledgerMinor: 0, returnMinor: 20000, differenceMinor: 20000, needsSignoff: ['UNEXPLAINED'],
                groups: [{ code: 'UNEXPLAINED', ledgerMinor: 0, returnMinor: 20000, differenceMinor: 20000, items: [] }],
            },
            findings: [], settlement: {}, amendsPackageId: null, amendmentBasis: null, incomingNumber: null, receivedAt: null, closedCode: null,
            files: [{ id: 'f1', fileKind: 'DEKLAR', fileSha256: 'a'.repeat(64), byteLength: 420, recordCount: 1 }], signoffs: [], events: [],
            createdAt: '2026-04-02T08:00:00.000Z', ...made,
        },
        revisions: [{ id: 'p1', revision: 1, packageStatus: 'DRAFT', amendmentBasis: null, incomingNumber: null, createdAt: '2026-04-02T08:00:00.000Z' }],
        current: true, filing: null, taxpayerId: '204012340', unsigned: [], deadline: { nominalDay: '2026-04-14', dueDay: '2026-04-14', moved: false },
        can: { ...NOTHING, ...can }, ...over,
    } as unknown as TaxPackageDetailWire;
}
const STEPS = ['submit', 'approve', 'return', 'handoff', 'receipt', 'decision', 'withdraw'];
const offeredSteps = () => STEPS.filter((s) => byId(`erp-tax-package-${s}`));
type PageFacts = Partial<Omit<React.ComponentProps<typeof PackageClient>, 'detail'>>;
const renderPackage = (detail: TaxPackageDetailWire, facts: PageFacts = {}) =>
    render(<PackageClient detail={detail} advanceBlock={null} authorities={[]} {...facts} />);

describe('one return', () => {
    it("offers the server's steps and no other", () => {
        const { unmount } = renderPackage(detailWire());
        expect(offeredSteps()).toEqual([]);
        unmount();
        renderPackage(detailWire({ can: { submit: true, withdraw: true } }));
        expect(offeredSteps()).toEqual(['submit', 'withdraw']);
    });

    it('does not offer a step the server would refuse, and says why', () => {
        const waiting = detailWire({ can: { submit: true, sign: true, withdraw: true }, unsigned: ['UNEXPLAINED'] } as Detail);
        renderPackage(waiting, { advanceBlock: 'UNSIGNED' });
        expect(offeredSteps()).toEqual(['withdraw']);
        expect(byId('erp-tax-package-waits')).not.toBeNull();
    });

    it('says when the figures no longer match the documents, and takes no signature then', () => {
        renderPackage(detailWire({ current: false, can: { sign: true, withdraw: true }, unsigned: ['UNEXPLAINED'] } as Detail), { advanceBlock: 'UNSIGNED' });
        expect(byId('erp-tax-package-outdated')).not.toBeNull();
        fireEvent.click(screen.getByRole('tab', { name: /Ledger/ }));
        expect(byId('erp-tax-bridge-UNEXPLAINED')).not.toBeNull();
        expect(byId('erp-tax-sign-UNEXPLAINED')).toBeNull();
    });

    it('signs a difference nobody can place only with written words', async () => {
        fetchMock.mockReturnValue(respond(200, {}));
        renderPackage(detailWire({ can: { sign: true }, unsigned: ['UNEXPLAINED'] } as Detail), { advanceBlock: 'UNSIGNED' });
        fireEvent.click(screen.getByRole('tab', { name: /Ledger/ }));
        await press('erp-tax-sign-UNEXPLAINED');
        await press('erp-tax-signoff-confirm');
        expect(fetchMock).not.toHaveBeenCalled();
        type('erp-tax-signoff-note', 'The March invoice was posted by hand.');
        await press('erp-tax-signoff-confirm');
        expect(sent().body).toEqual({
            expectedVersion: 6, groupCode: 'UNEXPLAINED', differenceMinor: 20000, signoffCode: 'REVIEWED_WITH_EXPLANATION',
            explanation: 'The March invoice was posted by hand.',
        });
        expect(mockRefresh).toHaveBeenCalled();
    });

    it('warns whoever approves their own return, and marks it afterwards', async () => {
        fetchMock.mockReturnValue(respond(200, {}));
        const waiting = { can: { approve: true }, made: { packageStatus: 'PENDING_APPROVAL' } };
        const second = renderPackage(detailWire({ ...waiting, own: false } as Detail));
        await press('erp-tax-package-approve');
        expect(screen.getByRole('dialog').textContent).not.toMatch(/approved by one person/);
        second.unmount();

        const own = renderPackage(detailWire({ ...waiting, own: true } as Detail));
        expect(byId('erp-tax-package-alone')).toBeNull();
        await press('erp-tax-package-approve');
        expect(screen.getByRole('dialog').textContent).toMatch(/marked as approved by one person/);
        own.unmount();

        renderPackage(detailWire({ made: { packageStatus: 'APPROVED', approvedAlone: true } }));
        expect(byId('erp-tax-package-alone')?.textContent).toMatch(/Approved by one person/);
    });

    it('opens the documents behind a box', async () => {
        mockSwrStore.set('/erp/tax/packages/p1/boxes/21', {
            box: '21', amountMinor: 20000, rows: [{ entryId: 'e1', amountMinor: 20000, documentNumber: '1077', documentDay: '2026-03-12', counterpartyName: 'Beta Ltd' }],
        });
        renderPackage(detailWire());
        await press('erp-tax-box-21');
        expect(byId('erp-tax-box-documents')?.textContent).toMatch(/1077.*Beta Ltd/);
        // A box nothing was reported in opens nothing.
        expect(byId('erp-tax-box-24')).toBeNull();
    });

    it('takes an incoming number without closing the filing', async () => {
        fetchMock.mockReturnValue(respond(200, {}));
        const approved = { can: { recordReceipt: true, recordDecision: true }, made: { packageStatus: 'APPROVED' } };
        renderPackage(detailWire(approved));
        await press('erp-tax-package-receipt');
        expect(byId('erp-tax-receipt')?.textContent).toMatch(/does not close/i);
        type('erp-tax-receipt-number', '22001234567');
        fireEvent.change(screen.getByTestId('erp-tax-receipt-at-day'), { target: { value: '2026-04-10' } });
        type('erp-tax-receipt-at-time', '10:15');
        choose('erp-tax-receipt-at-acquisition', 'PORTAL');
        await press('erp-tax-receipt-confirm');
        expect(byId('erp-tax-receipt-error')).toBeNull();
        expect(sent().url).toBe('/api/t/acme/erp/tax/packages/p1/receipts');
        expect(sent().body).toMatchObject({
            expectedVersion: 6, incomingNumber: '22001234567', receivedAt: new Date('2026-04-10T10:15').toISOString(), acquisition: 'PORTAL',
            commandId: expect.any(String),
        });
    });

    const waiting = { can: { handOff: true }, made: { packageStatus: 'APPROVED' } };
    const AUTHORITY = { id: 'a1', label: 'DEL-1 (2026-12-31)' };

    it('records the hand-off before any answer, adding the month to the filing register first', async () => {
        fetchMock.mockReturnValueOnce(respond(201, { id: 'f9', version: 1 })).mockReturnValueOnce(refuse('ERP_NAP_AUTHORITY_EXPIRED')).mockReturnValue(respond(200, {}));
        renderPackage(detailWire(waiting), { authorities: [AUTHORITY] });
        expect(offeredSteps()).toEqual(['handoff']);
        expect(byId('erp-tax-package-not-handed-off')).not.toBeNull();
        await press('erp-tax-package-handoff');
        await press('erp-tax-handoff-confirm');
        expect(sent(0)).toEqual({
            url: '/api/t/acme/erp/filings', body: { bookId: 'b1', service: 'VAT_RETURN', periodLabel: '2026-03', deadline: '2026-04-14' },
        });
        expect(byId('erp-tax-handoff-error')?.textContent).toMatch(/expired/i);
        // A second try hands off the filing it added, and adds no other.
        await press('erp-tax-handoff-confirm');
        const handed = { url: '/api/t/acme/erp/filings/f9/handoff', body: { authorityId: 'a1', expectedVersion: 1 } };
        expect([sent(1), sent(2)]).toEqual([handed, handed]);
        expect(fetchMock).toHaveBeenCalledTimes(3);
        expect(mockToast.success).toHaveBeenCalledTimes(1);
    });

    it('hands off the filing the register already has, under the authorisation chosen', async () => {
        fetchMock.mockReturnValue(respond(200, {}));
        renderPackage(detailWire({ ...waiting, filing: { id: 'f1', status: 'OPEN', version: 3 } } as Detail), { authorities: [AUTHORITY, { id: 'a2', label: 'DEL-2' }] });
        await press('erp-tax-package-handoff');
        await press('erp-tax-handoff-confirm');
        expect(fetchMock).not.toHaveBeenCalled();
        choose('erp-tax-handoff-authority', 'a2');
        await press('erp-tax-handoff-confirm');
        expect(sent()).toEqual({ url: '/api/t/acme/erp/filings/f1/handoff', body: { authorityId: 'a2', expectedVersion: 3 } });
    });

    it('hands nothing off without an authorisation in force', async () => {
        renderPackage(detailWire(waiting));
        await press('erp-tax-package-handoff');
        expect(byId('erp-tax-handoff-none')).not.toBeNull();
        expect((byId('erp-tax-handoff-confirm') as HTMLButtonElement).disabled).toBe(true);
    });

    it('is read again when somebody changed it meanwhile', async () => {
        fetchMock.mockReturnValue(refuse('ERP_STALE_VERSION'));
        renderPackage(detailWire({ can: { submit: true } }));
        await press('erp-tax-package-submit');
        await press('erp-tax-package-step-confirm');
        expect(sent()).toEqual({ url: '/api/t/acme/erp/tax/packages/p1/submit', body: { expectedVersion: 6 } });
        expect(byId('erp-tax-package-step')).toBeNull();
        expect(mockToast.error).toHaveBeenCalledTimes(1);
        expect(mockRefresh).toHaveBeenCalled();
    });

    it('gives the files only to whom the server gives them, with their checksums', () => {
        const { unmount } = renderPackage(detailWire());
        fireEvent.click(screen.getByRole('tab', { name: /Files/ }));
        expect(byId('erp-tax-file-DEKLAR')).toBeNull();
        expect(screen.getByText('a'.repeat(64))).toBeTruthy();
        unmount();
        renderPackage(detailWire({ can: { downloadFiles: true } }));
        fireEvent.click(screen.getByRole('tab', { name: /Files/ }));
        expect(byId('erp-tax-file-DEKLAR')?.getAttribute('href')).toBe('/api/t/acme/erp/tax/packages/p1/files/DEKLAR');
    });
});

describe('what still stands before the next step', () => {
    const facts = { unsigned: 0, periodCode: '2026-03', today: '2026-04-08', dueDay: '2026-04-14', amendmentBasis: null, rulesApproved: true };

    it.each([
        [{}, null],
        [{ unsigned: 1, rulesApproved: false }, 'UNSIGNED'],
        [{ today: '2026-03-31' }, 'PERIOD'],
        [{ amendmentBasis: 'REPLACE_BEFORE_DEADLINE', today: '2026-04-15' }, 'DEADLINE'],
        [{ amendmentBasis: 'REPLACE_BEFORE_DEADLINE', today: '2026-04-14' }, null],
        [{ rulesApproved: false }, 'RULES'],
    ])('%j reads %s', (over, expected) => {
        expect(taxAdvanceBlock({ ...facts, ...over })).toBe(expected);
    });
});

describe('the closed lists', () => {
    it("are the server's own", () => {
        expect([...TAX_UNSUPPORTED_REASONS].sort()).toEqual([...ERP_TAX_UNSUPPORTED].sort());
        expect([...TAX_EXCLUSION_REASONS].sort()).toEqual([...ERP_TAX_EXCLUSIONS].sort());
        expect([...TAX_CORRECTION_BASES].sort()).toEqual([...ERP_TAX_CORRECTIONS].sort());
    });

    it.each(['en', 'bg'])('have a sentence for every code (%s)', (language) => {
        const messages = jest.requireActual(`../../messages/${language}.json`) as { modules: { erp: Record<'tax' | 'taxPackage', Record<string, Record<string, string>>> } };
        const { tax, taxPackage } = messages.modules.erp;
        const wanted: Array<[Record<string, string>, readonly string[]]> = [
            [tax.refusal, [...TAX_REFUSALS, 'generic']],
            [tax.problem, [...TAX_LINE_PROBLEMS, 'generic']],
            [taxPackage.finding, [...TAX_PACKAGE_FINDINGS, 'generic']],
            [tax.block, ERP_TAX_UNSUPPORTED],
            [tax.exclusion, ERP_TAX_EXCLUSIONS],
            [tax.correction, ERP_TAX_CORRECTIONS],
            [tax.code, BG_VAT_RULESET.codes.map((c) => c.code)],
            [tax.openQuestion, BG_VAT_RULESET.openQuestions],
            [taxPackage.group, BRIDGE_GROUPS],
            [taxPackage.signoff, BRIDGE_SIGNOFF_CODE_LIST],
        ];
        expect(wanted.flatMap(([said, codes]) => codes.filter((code) => !said[code]))).toEqual([]);
    });
});
