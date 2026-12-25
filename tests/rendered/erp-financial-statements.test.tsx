/**
 * The financial-statement page (Inflect Business P18.3), rendered over one
 * book and year.
 *
 *   1. The year's revisions are listed, and the strip above them says what
 *      still holds the statements up.
 *   2. Preparing them is offered only where the server allows it, names what
 *      would refuse it first, and one opening of the form is one command.
 *   3. A decision names the version on screen; an old version closes the
 *      form and reads the year again.
 *   4. Prior-year figures that do not agree are not sent.
 *   5. Every code the server can answer has a sentence in both languages.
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

const mockPush = jest.fn();
const mockRefresh = jest.fn();
jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: mockPush, replace: jest.fn(), refresh: mockRefresh, back: jest.fn(), forward: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/erp/financial-statements',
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

import { StatementsClient, type StatementReads } from '@/app/t/[tenantSlug]/(app)/erp/financial-statements/StatementsClient';
import {
    COMPARATIVE_PROBLEMS,
    ERP_STATEMENT_VIEWS,
    MAPPING_VARIANT,
    PROFILE_PROBLEMS,
    PUBLICATION_VARIANT,
    STATEMENT_BASES_UI,
    STATEMENT_CHECKS,
    STATEMENT_CLOSED_CODES,
    STATEMENT_PROPOSAL_VARIANT,
    STATEMENT_REFUSALS,
    STATEMENT_SET_VARIANT,
    UNMAPPED_REASONS,
    defaultStatementYear,
    filedLines,
    filedTotals,
    statementCataloguePath,
    type ErpStatementView,
} from '@/lib/erp/statements/statements-ui';
import { accountLineOptions } from '@/app/t/[tenantSlug]/(app)/erp/financial-statements/MappingModal';
import { CASH_FLOW_LINES, EQUITY_COLUMNS, STATEMENT_LINES, placementOf } from '@/lib/erp/statements/catalogue';
import {
    ACTIVITY_STATUSES,
    ENTITY_SIZES,
    GROUP_POSITIONS,
    OMISSION_CODES,
    REPORTING_COMPONENTS,
    REPORTING_FRAMEWORKS,
    SIGNER_ROLES,
} from '@/lib/erp/statements/profile';
import { PUBLICATION_FACTS } from '@/lib/erp/statements/publication';

const ROOT = '/api/t/acme/erp/books/b1/financial-statements';

const setRow = (over: Record<string, unknown> = {}) => ({
    id: 's1', fiscalYear: 2026, revision: 1, statementBasis: 'PROVISIONAL', framework: 'NAS', currency: 'EUR', setStatus: 'APPROVED', blockerCount: 0,
    closedCode: null, correctionRequiredAt: null, version: 3, createdAt: '2027-01-12T08:00:00.000Z', approvedAt: '2027-01-14T08:00:00.000Z', ...over,
});
const profileRow = (over: Record<string, unknown> = {}) => ({
    id: 'p1', fiscalYear: 2026, revision: 1, framework: 'NAS', entitySize: 'SMALL', auditRequired: false, activityStatus: 'ACTIVE', groupPosition: 'NONE',
    components: REPORTING_COMPONENTS.map((component) =>
        component === 'AUDIT_REPORT' ? { component, included: false, omissionCode: 'AUDIT_NOT_REQUIRED', omissionBasis: 'ACC-12' } : { component, included: true },
    ),
    requiredSigners: ['PREPARER', 'MANAGER'], evidenceReference: 'Board file 7', profileStatus: 'APPROVED', closedCode: null, version: 2,
    createdAt: '2027-01-05T08:00:00.000Z', decidedAt: '2027-01-06T08:00:00.000Z', preparedByUserId: 'u-ana', approvedAlone: false, can: { decide: false }, ...over,
});
const priorRow = (over: Record<string, unknown> = {}) => ({
    id: 'c1', fiscalYear: 2025, revision: 1, sourceCurrency: 'BGN', statedIn: 'THOUSANDS', lines: [{ line: 'BS.B.IV.2', minor: '1200000' }],
    evidenceReference: 'Registry 2026-041', comparativeStatus: 'PROPOSED', closedCode: null, version: 5, createdAt: '2027-01-05T08:00:00.000Z', decidedAt: null,
    preparedByUserId: 'u-ana', approvedAlone: false, can: { decide: true }, ...over,
});
const mapRow = (over: Record<string, unknown> = {}) => ({
    accountId: 'a1', accountCode: '101', label: 'Share capital', statementLine: 'BS.C.I', placement: 'LINE', unmappedWhy: null, cashFlowLine: 'CF.C.1',
    cashFlowSet: false, equityColumn: 'BS.C.I', equitySet: false, revision: 0, accountVersion: 4, ...over,
});

interface Year {
    sets?: unknown[];
    profiles?: unknown[];
    comparatives?: unknown[];
    mappings?: unknown[];
    unmappedCount?: number;
    /** Whether the server lets this person prepare, propose and map. */
    acts?: boolean;
    /** Whether the owner let one person approve in this book. */
    onePersonAllowed?: boolean;
}

function renderYear(view: ErpStatementView, { sets = [], profiles = [profileRow()], comparatives = [], mappings = [], unmappedCount = 0, acts = true, onePersonAllowed = false }: Year = {}) {
    const seeds = {
        sets: { fiscalYear: 2026, items: sets, nextCursor: null, can: { prepare: acts } },
        profiles: { items: profiles, truncated: false, onePersonAllowed, can: { propose: acts } },
        comparatives: { items: comparatives, truncated: false, onePersonAllowed, can: { propose: acts } },
        mappings: { items: mappings, unmappedCount, truncated: false, can: { manage: acts } },
    } as unknown as StatementReads;
    return render(
        <StatementsClient
            books={[{ id: 'b1', code: 'MAIN', entityLabel: 'Acme Ltd' }]}
            initialBookId="b1"
            initialYear="2026"
            initialYears={['2027', '2026']}
            today="2027-02-01"
            initialView={view}
            serverFilters={{ book: 'b1', year: '2026' }}
            seeds={seeds}
        />,
    );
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


describe("the year's revisions", () => {
    it('lists them, says what holds one back, and opens it with its book', () => {
        renderYear('statements', {
            sets: [setRow({ id: 's2', revision: 2, statementBasis: 'FINAL', setStatus: 'DRAFT', blockerCount: 2, approvedAt: null }), setRow({ setStatus: 'SOMETHING_NEW' })],
            unmappedCount: 4,
        });
        const table = within(screen.getByTestId('erp-statements-table'));
        expect(table.getByText(/revision 2/i)).toBeTruthy();
        expect(document.body.textContent).not.toContain('SOMETHING_NEW');
        expect(screen.getByTestId('erp-statements-kpi-unmapped').textContent).toContain('4');
        expect(screen.getByTestId('erp-statements-kpi-prior').textContent).toContain('2025');
        fireEvent.click(table.getByText(/revision 2/i));
        expect(mockPush).toHaveBeenCalledWith('/t/acme/erp/financial-statements/s2?book=b1');
    });

    it('says what to do when the year has none, and that the profile is missing', () => {
        renderYear('statements', { profiles: [] });
        expect(screen.getByText(/No statements for 2026 yet/)).toBeTruthy();
        expect(screen.getByTestId('erp-statements-kpi-profile').textContent).toMatch(/Missing|Not/);
    });

    it('opens the last year that has ended', () => {
        expect(defaultStatementYear(['2027', '2026', '2025'], '2027-02-01')).toBe('2026');
        expect(defaultStatementYear(['2026'], '2026-05-01')).toBe('2026');
        expect(defaultStatementYear([], '2026-05-01')).toBeNull();
    });
});

describe('preparing them', () => {
    it('is not offered to a reader, in any view', () => {
        for (const view of ERP_STATEMENT_VIEWS) {
            const { unmount } = renderYear(view, { sets: [setRow()], profiles: [profileRow({ profileStatus: 'PROPOSED', decidedAt: null })], comparatives: [priorRow({ can: { decide: false } })], acts: false });
            for (const id of ['erp-statements-new', 'erp-statements-profile-new', 'erp-statements-prior-new', 'erp-statements-profile-approve-open', 'erp-statements-prior-approve-open']) {
                expect(byId(id)).toBeNull();
            }
            unmount();
        }
    });

    it.each([
        ['no profile', [], 'There is no reporting profile for'],
        ['a profile that waits', [profileRow({ profileStatus: 'PROPOSED' })], 'waits for approval. Statements can be prepared after that'],
        ['another framework', [profileRow({ framework: 'IFRS' })], 'under the national standards only'],
    ])('says first what would refuse it: %s', async (_name, profiles, words) => {
        renderYear('statements', { profiles });
        await press('erp-statements-new');
        expect(byId('erp-statements-prepare-held')?.textContent).toContain(words);
        expect((byId('erp-statements-prepare-confirm') as HTMLButtonElement).disabled).toBe(true);
    });

    it('sends one command per opening, and the same one again after no answer', async () => {
        fetchMock.mockRejectedValueOnce(new TypeError('offline')).mockImplementationOnce(() => respond(201, { id: 's9' }));
        renderYear('statements');
        await press('erp-statements-new');
        choose('erp-statements-prepare-basis', 'FINAL');
        await press('erp-statements-prepare-confirm');
        expect(byId('erp-statements-prepare-error')?.textContent).toMatch(/No answer came back/);
        await press('erp-statements-prepare-confirm');
        expect(sent(0).url).toBe(`${ROOT}/sets`);
        expect(sent(0).body).toEqual({ commandId: expect.any(String), fiscalYear: 2026, basis: 'FINAL' });
        expect(sent(1).body).toEqual(sent(0).body);
        expect(mockPush).toHaveBeenCalledWith('/t/acme/erp/financial-statements/s9?book=b1');

        fetchMock.mockImplementation(() => refuse('ERP_STATEMENTS_UNCHANGED'));
        await press('erp-statements-new');
        await press('erp-statements-prepare-confirm');
        expect(sent(2).body.commandId).not.toBe(sent(0).body.commandId);
        expect(byId('erp-statements-prepare-error')?.textContent).toMatch(/Nothing changed/);
    });
});

describe('the reporting profile', () => {
    it('is proposed whole: a part left out names its ground and its paper', async () => {
        fetchMock.mockImplementation(() => respond(201, { id: 'p2' }));
        renderYear('profile', { profiles: [] });
        await press('erp-statements-profile-new');
        choose('erp-statements-profile-size', 'SMALL');
        choose('erp-statements-profile-audit', 'NO');
        type('erp-statements-profile-evidence', 'Board file 7');
        choose('erp-statements-profile-part-AUDIT_REPORT', 'AUDIT_NOT_REQUIRED');
        expect((byId('erp-statements-profile-form-confirm') as HTMLButtonElement).disabled).toBe(true);
        type('erp-statements-profile-basis-AUDIT_REPORT', 'ACC-12');
        await press('erp-statements-profile-form-confirm');
        const { url, body } = sent();
        expect(url).toBe(`${ROOT}/profiles`);
        expect(body).toMatchObject({ commandId: expect.any(String), fiscalYear: 2026, framework: 'NAS', entitySize: 'SMALL', auditRequired: false, groupPosition: 'NONE', evidenceReference: 'Board file 7' });
        const parts = body.components as Array<Record<string, unknown>>;
        expect(parts.map((p) => p.component)).toEqual([...REPORTING_COMPONENTS]);
        expect(parts.filter((p) => !p.included)).toEqual([{ component: 'AUDIT_REPORT', included: false, omissionCode: 'AUDIT_NOT_REQUIRED', omissionBasis: 'ACC-12' }]);
        expect(mockToast.success).toHaveBeenCalled();
    });

    it('says who proposed it cannot approve it, in words', async () => {
        fetchMock.mockImplementation(() => refuse('ERP_REPORTING_PROFILE_SELF_APPROVAL'));
        renderYear('profile', { profiles: [profileRow({ profileStatus: 'PROPOSED', decidedAt: null, can: { decide: true } })] });
        await press('erp-statements-profile-approve-open');
        await press('erp-statements-profile-approve-confirm');
        expect(sent()).toEqual({ url: `${ROOT}/profiles/p1/decision`, body: { expectedVersion: 2, decision: 'APPROVE' } });
        expect(byId('erp-statements-profile-approve-error')?.textContent).toMatch(/another person approves it/);
    });

    it('is approved by its author only after the page says it will be marked', async () => {
        const waiting = { profileStatus: 'PROPOSED', decidedAt: null, can: { decide: true } };
        const own = renderYear('profile', { profiles: [profileRow({ ...waiting, preparedByUserId: 'u-me' })], onePersonAllowed: true });
        await press('erp-statements-profile-approve-open');
        expect(byId('erp-statements-profile-approve-alone')?.textContent).toMatch(/marked as approved by one person/);
        own.unmount();
        renderYear('profile', { profiles: [profileRow(waiting)], onePersonAllowed: true });
        await press('erp-statements-profile-approve-open');
        expect(byId('erp-statements-profile-approve-alone')).toBeNull();
    });

    it('asks for another person only where one is needed, and marks what one person approved', () => {
        const waiting = profileRow({ profileStatus: 'PROPOSED', decidedAt: null });
        const two = renderYear('profile', { profiles: [waiting] });
        expect(document.body.textContent).toMatch(/somebody other than the person who proposed/);
        two.unmount();
        const one = renderYear('profile', { profiles: [waiting], onePersonAllowed: true });
        expect(document.body.textContent).not.toMatch(/somebody other than the person who proposed/);
        expect(document.body.textContent).not.toMatch(/Approved by one person/);
        one.unmount();
        renderYear('profile', { profiles: [profileRow({ approvedAlone: true })] });
        expect(document.body.textContent).toMatch(/Approved by one person/);
    });
});

describe('the figures of the year before', () => {
    beforeEach(() => {
        mockSwrStore.set(statementCataloguePath('b1'), { lines: STATEMENT_LINES, cashFlowLines: CASH_FLOW_LINES, equityColumns: EQUITY_COLUMNS });
    });

    it('a rejection names its reason and the version read; an old version reads the year again', async () => {
        fetchMock.mockImplementation(() => refuse('ERP_STALE_VERSION'));
        renderYear('prior', { comparatives: [priorRow()] });
        await press('erp-statements-prior-reject-open');
        expect((byId('erp-statements-prior-reject-confirm') as HTMLButtonElement).disabled).toBe(true);
        choose('erp-statements-prior-reject-reason', 'EVIDENCE_MISSING');
        await press('erp-statements-prior-reject-confirm');
        expect(sent()).toEqual({ url: `${ROOT}/comparatives/c1/decision`, body: { expectedVersion: 5, decision: 'REJECT', code: 'EVIDENCE_MISSING' } });
        expect(mockToast.error).toHaveBeenCalledTimes(1);
        expect(mockMutate).toHaveBeenCalled();
        expect(byId('erp-statements-prior-reject-confirm')).toBeNull();
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('are not sent until assets equal funding, and are sent as typed in the currency they were filed in', async () => {
        fetchMock.mockImplementation(() => respond(201, { id: 'c2' }));
        renderYear('prior');
        await press('erp-statements-prior-new');
        type('erp-statements-prior-evidence', 'Registry 2026-041');
        type('erp-statements-prior-line-BS.B.IV.2', '12');
        expect(byId('erp-statements-prior-totals')?.textContent).toContain('12');
        expect((byId('erp-statements-prior-form-confirm') as HTMLButtonElement).disabled).toBe(true);
        type('erp-statements-prior-line-BS.C.I', '12');
        await press('erp-statements-prior-form-confirm');
        expect(sent().body).toEqual({
            commandId: expect.any(String), fiscalYear: 2025, currency: 'BGN', statedIn: 'THOUSANDS', evidenceReference: 'Registry 2026-041',
            lines: [{ line: 'BS.B.IV.2', amount: '12' }, { line: 'BS.C.I', amount: '12' }],
        });
    });

    it('are approved alone with the same notice, and marked', async () => {
        const own = renderYear('prior', { comparatives: [priorRow({ preparedByUserId: 'u-me' })], onePersonAllowed: true });
        await press('erp-statements-prior-approve-open');
        expect(byId('erp-statements-prior-approve-alone')).not.toBeNull();
        own.unmount();
        renderYear('prior', { comparatives: [priorRow({ comparativeStatus: 'APPROVED', approvedAlone: true, can: { decide: false } })] });
        expect(document.body.textContent).toMatch(/Approved by one person/);
    });

    it('add up by the catalogue, and an empty line is not a zero', () => {
        const totals = filedTotals(STATEMENT_LINES, { 'BS.B.IV.2': '1 200,50', 'BS.C.I': '1200.50', 'BS.C.II': '' });
        expect(totals.assets).toBe(120050);
        expect(totals.funding).toBe(120050);
        expect(totals.cashFlowGiven).toBe(false);
        expect(filedLines({ 'BS.B.IV.2': '1 200,50', 'BS.C.II': ' ' })).toEqual([{ line: 'BS.B.IV.2', amount: '1200.50' }]);
    });
});

describe('accounts and lines', () => {
    beforeEach(() => {
        mockSwrStore.set(statementCataloguePath('b1'), { lines: STATEMENT_LINES, cashFlowLines: CASH_FLOW_LINES, equityColumns: EQUITY_COLUMNS });
    });

    it('says why an account is on no line, and changes one with the revision it read', async () => {
        fetchMock.mockImplementation(() => respond(200, { ok: true }));
        renderYear('mappings', {
            mappings: [mapRow({ revision: 2 }), mapRow({ accountId: 'a2', accountCode: '499', label: 'Sundry', statementLine: null, placement: 'UNMAPPED', unmappedWhy: 'NO_LINE', cashFlowLine: null, equityColumn: null })],
        });
        const table = within(screen.getByTestId('erp-statements-mappings-table'));
        expect(table.getByText('499').closest('tr')?.textContent).not.toMatch(/NO_LINE|UNMAPPED/);
        fireEvent.click(table.getByText('101'));
        choose('erp-statements-mapping-equity', 'BS.C.II');
        await press('erp-statements-mapping-form-confirm');
        expect(sent()).toEqual({ url: `${ROOT}/mappings`, body: { accountCode: '101', cashFlowLine: null, equityColumn: 'BS.C.II', expectedRevision: 2 } });
    });

    it('puts an account without a line on one, naming the version it read', async () => {
        fetchMock.mockImplementation(() => respond(200, { ok: true }));
        renderYear('mappings', {
            mappings: [mapRow({ accountId: 'a2', accountCode: '605', label: 'Insurance', statementLine: null, placement: 'UNMAPPED', unmappedWhy: 'NO_LINE', cashFlowLine: 'CF.A.8', equityColumn: null })],
        });
        fireEvent.click(within(screen.getByTestId('erp-statements-mappings-table')).getByText('605'));
        expect(byId('erp-statements-mapping-form-confirm')).toBeDisabled();
        choose('erp-statements-mapping-line', 'PL.10');
        expect(screen.queryByTestId('erp-statements-mapping-cash')).toBeNull();
        await press('erp-statements-mapping-form-confirm');
        expect(sent()).toEqual({ url: '/api/t/acme/erp/accounts/a2', body: { expectedVersion: 4, statementLine: 'PL.10' } });
        expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({ method: 'PATCH' });
    });

    it('offers only lines an account may be on, each under a name of its own', () => {
        for (const language of ['en', 'bg']) {
            const options = accountLineOptions(STATEMENT_LINES, language);
            expect(options.length).toBeGreaterThan(20);
            expect(options.every((o) => placementOf(o.value).at === 'LINE')).toBe(true);
            expect(new Set(options.map((o) => o.label)).size).toBe(options.length);
        }
    });

    it('opens nothing for a reader', () => {
        renderYear('mappings', { mappings: [mapRow()], acts: false });
        fireEvent.click(within(screen.getByTestId('erp-statements-mappings-table')).getByText('101'));
        expect(byId('erp-statements-mapping-form-confirm')).toBeNull();
    });
});

describe('the closed lists', () => {
    it.each(['en', 'bg'])('have words for every code (%s)', (language) => {
        const messages = jest.requireActual(`../../messages/${language}.json`) as { modules: { erp: { financialStatements: Record<string, Record<string, string>> } } };
        const said = messages.modules.erp.financialStatements;
        const wanted: Record<string, readonly string[]> = {
            view: ERP_STATEMENT_VIEWS,
            basis: STATEMENT_BASES_UI,
            setStatus: [...Object.keys(STATEMENT_SET_VARIANT), 'generic'],
            proposalStatus: [...Object.keys(STATEMENT_PROPOSAL_VARIANT), 'generic'],
            publicationStatus: [...Object.keys(PUBLICATION_VARIANT), 'generic'],
            placement: Object.keys(MAPPING_VARIANT).filter((p) => p !== 'LINE'),
            unmappedWhy: [...UNMAPPED_REASONS, 'generic'],
            closed: [...STATEMENT_CLOSED_CODES, 'generic'],
            check: [...STATEMENT_CHECKS, 'generic'],
            checkHelp: [...STATEMENT_CHECKS, 'generic'],
            refusal: [...STATEMENT_REFUSALS, 'generic'],
            profileProblem: [...PROFILE_PROBLEMS, 'generic'],
            comparativeProblem: [...COMPARATIVE_PROBLEMS, 'generic'],
            component: [...REPORTING_COMPONENTS, 'generic'],
            omission: [...OMISSION_CODES, 'generic'],
            signer: [...SIGNER_ROLES, 'generic'],
            framework: REPORTING_FRAMEWORKS,
            size: ENTITY_SIZES,
            activity: ACTIVITY_STATUSES,
            group: GROUP_POSITIONS,
        };
        const missing = Object.entries(wanted).flatMap(([group, codes]) => codes.filter((code) => !said[group]?.[code]).map((code) => `${group}.${code}`));
        const channels = (said.publication as unknown as { channel: Record<string, string> }).channel;
        expect([...missing, ...PUBLICATION_FACTS.map((f) => f.channel).filter((c) => !channels[c])]).toEqual([]);
    });
});
