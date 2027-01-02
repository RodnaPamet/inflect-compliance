/**
 * The month-close screens (Inflect Business P18): the months of a book and one
 * month's close.
 *
 *   1. The months say whose turn it is, and offer a start or a reopening only
 *      to a person who prepares the books. One opening of a dialog is one
 *      command, sent again under the same id after no answer.
 *   2. A close that is held up says what holds it, names the records and offers
 *      neither the signature nor the lock. A signature, a freeze and a lock
 *      each name the version on screen, and a stale one reads the close again.
 *   3. Outside balances and closing entries go to a second person: nobody is
 *      offered a decision about what they prepared themselves.
 *   4. Every code the server can return is a sentence in English and Bulgarian.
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
    usePathname: () => '/t/acme/erp/close',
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

jest.mock('@/components/ui/user-combobox', () => ({
    UserCombobox: () => null,
    useTenantMembers: () => ({ data: [{ id: 'u-ana', name: 'Ana Ivanova', email: 'ana@example.test' }] }),
}));

import { readFileSync } from 'node:fs';
import { CloseClient } from '@/app/t/[tenantSlug]/(app)/erp/close/CloseClient';
import { RunClient } from '@/app/t/[tenantSlug]/(app)/erp/close/[runId]/RunClient';
import { repoRelativeFiles } from '../helpers/repo-files';
import {
    CLOSE_ADJUSTMENT_VARIANT,
    CLOSE_BALANCE_KINDS,
    CLOSE_BLOCKERS,
    CLOSE_CLOSED_CODES,
    CLOSE_FIGURES,
    CLOSE_IMPORT_VARIANT,
    CLOSE_ITEM_STANDINGS,
    CLOSE_MONTH_STATES,
    CLOSE_REFUSALS,
    CLOSE_REJECTIONS,
    CLOSE_REOPENING_VARIANT,
    CLOSE_RUN_VARIANT,
    CLOSE_WAITS,
    closeApproverPath,
    closeReopeningsPath,
    closeRunsPath,
    groupBlockers,
    type CloseAdjustmentRow,
    type CloseApproverSettingWire,
    type CloseImportRow,
    type CloseItemWire,
    type ClosePeriod,
    type CloseReopeningRow,
    type CloseRights,
    type CloseRunRow,
    type CloseRunWire,
    type ErpCloseView,
} from '@/lib/erp/close/close-ui';
import { SnapshotSheet } from '@/app/t/[tenantSlug]/(app)/erp/close/[runId]/SnapshotSheet';
import { ERP_CLOSE_ADJUSTMENT_KINDS, ERP_CLOSE_PENDING_CODES, ERP_REOPENING_CODES } from '@/lib/erp/close/codes';
import { ERP_CLOSE_SOURCES, ERP_CLOSE_STEPS } from '@/lib/erp/close/contract';

const BOOK = { id: 'b1', code: 'MAIN', entityLabel: 'Acme Ltd', archived: false };
const PREPARER: CloseRights = { prepare: true, approve: false, userId: 'u-me', onePersonAllowed: false };
const APPROVER: CloseRights = { ...PREPARER, approve: true };
const READER: CloseRights = { ...PREPARER, prepare: false };
/** An approver of a book where the owner let one person approve. */
const ALONE: CloseRights = { ...APPROVER, onePersonAllowed: true };

function period(code: string, status = 'OPEN', version = 3): ClosePeriod {
    return { id: `p-${code}`, periodCode: code, startsOn: `${code}-01`, endsOn: `${code}-28`, currency: 'EUR', status, version };
}

type Blocker = { code: string; ref?: string; count?: number };
function item(code: string, over: Partial<CloseItemWire> = {}, blockers: Blocker[] = [], figures: unknown[] = []): CloseItemWire {
    return {
        itemCode: code, itemKind: 'CHECK', itemStatus: 'OPEN', version: 7, signedByUserId: null, signedAt: null, current: false, task: null,
        reading: { code, applies: true, agrees: blockers.length === 0, watermark: 'w', figures, blockers }, ...over,
    } as unknown as CloseItemWire;
}
const signed = (code: string) => item(code, { itemStatus: 'SIGNED', current: true, signedByUserId: 'u-ana', signedAt: '2026-03-02T08:00:00.000Z' } as Partial<CloseItemWire>);

function run(over: Partial<CloseRunWire> = {}): CloseRunWire {
    return {
        id: 'r1', bookId: 'b1', periodId: 'p-2026-02', periodCode: '2026-02', revision: 1, currency: 'EUR', yearEnd: false, closeStatus: 'OPEN', snapshotNo: 0,
        frozenHash: null, frozenAt: null, frozenByUserId: null, startedByUserId: 'u-ana', lockedByUserId: null, lockedAt: null, supersedesRunId: null,
        version: 5, createdAt: '2026-03-01T08:00:00.000Z', frozenIsCurrent: null, items: [signed('RECEIVABLES')], snapshots: [], ...over,
    } as unknown as CloseRunWire;
}
const FROZEN = { closeStatus: 'PROVISIONAL', snapshotNo: 1, frozenIsCurrent: true, frozenByUserId: 'u-ana', frozenAt: '2026-03-02T09:00:00.000Z' } as Partial<CloseRunWire>;

function entry(over: Partial<CloseAdjustmentRow> = {}): CloseAdjustmentRow {
    return {
        id: 'a1', closeRunId: 'r1', periodCode: '2026-02', adjustmentNo: 1, adjustmentKind: 'ACCRUAL', reversesOn: '2026-03-01', evidenceReference: 'MEMO-7',
        adjustmentStatus: 'PROPOSED', journalId: null, reversalJournalId: null, proposedByUserId: 'u-ana', decidedByUserId: null, decidedAt: null, closedCode: null,
        version: 2, createdAt: '2026-03-01T08:00:00.000Z', remeasurement: null, transfer: null,
        lines: [{ accountCode: '602', side: 'DEBIT', amountMinor: '12000', amount: '120.00' }, { accountCode: '499', side: 'CREDIT', amountMinor: '12000', amount: '120.00' }], ...over,
    } as unknown as CloseAdjustmentRow;
}
function balances(over: Partial<CloseImportRow> = {}): CloseImportRow {
    return {
        id: 'i1', periodCode: '2026-02', sourceCode: 'BANK', revision: 1, currency: 'EUR', pendingCount: 0, evidenceReference: 'STMT-2', evidenceSha256: null,
        importStatus: 'PENDING_REVIEW', preparedByUserId: 'u-ana', decidedByUserId: null, decidedAt: null, closedCode: null, version: 4,
        createdAt: '2026-03-01T08:00:00.000Z', balances: [{ accountCode: '503', balanceMinor: '250000', balance: '2500.00' }], pending: [], ...over,
    } as unknown as CloseImportRow;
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
const choose = (id: string, value: string) => fireEvent.change(screen.getByTestId(id), { target: { value } });
const type = (id: string, value: string) => fireEvent.change(byId(id) as HTMLInputElement, { target: { value } });
const tab = (name: RegExp) => act(async () => void fireEvent.click(screen.getByRole('tab', { name })));

function setting(over: Partial<CloseApproverSettingWire> = {}): CloseApproverSettingWire {
    return { bookId: 'b1', secondApprover: true, revision: 0, history: [], can: { change: true }, ...over } as CloseApproverSettingWire;
}
function renderMonths(periods: ClosePeriod[], rights = PREPARER, runs: Array<Partial<CloseRunRow>> = [], reopenings: Array<Partial<CloseReopeningRow>> = [], view: ErpCloseView = 'months', approver = setting({ secondApprover: !rights.onePersonAllowed })) {
    const runsWire = { runs, truncated: false } as unknown as React.ComponentProps<typeof CloseClient>['runs'];
    const reopeningsWire = { reopenings, truncated: false } as unknown as React.ComponentProps<typeof CloseClient>['reopenings'];
    mockSwrStore.set('/erp/books/b1', { periods });
    mockSwrStore.set(closeRunsPath('b1'), runsWire);
    mockSwrStore.set(closeReopeningsPath('b1'), reopeningsWire);
    mockSwrStore.set(closeApproverPath('b1'), approver);
    return render(
        <CloseClient books={[BOOK]} initialBookId="b1" initialView={view} serverFilters={{ book: 'b1' }} periods={periods} runs={runsWire} reopenings={reopeningsWire} approver={approver} rights={rights} />,
    );
}
function renderRun(over: Partial<CloseRunWire> = {}, rights = PREPARER, rows: { adjustments?: CloseAdjustmentRow[]; imports?: CloseImportRow[]; earlierOpen?: string; latestClosed?: boolean; reopeningAsked?: boolean } = {}) {
    return render(
        <RunClient
            run={run(over)}
            adjustments={{ adjustments: rows.adjustments ?? [], truncated: false } as unknown as React.ComponentProps<typeof RunClient>['adjustments']}
            imports={{ imports: rows.imports ?? [], truncated: false } as unknown as React.ComponentProps<typeof RunClient>['imports']}
            period={period('2026-02')}
            earlierOpen={rows.earlierOpen ?? null}
            latestClosed={rows.latestClosed ?? false}
            reopeningAsked={rows.reopeningAsked ?? false}
            rights={rights}
        />,
    );
}

describe('the months of a book', () => {
    const MONTHS = [period('2026-01', 'CLOSED', 9), period('2026-02'), period('2026-03')];

    it('says whose turn it is and offers a start on that month and a reopening on the last closed one', () => {
        renderMonths(MONTHS);
        expect(screen.getByTestId('erp-close-kpi-next').textContent).toContain('2026-02');
        expect(screen.getByTestId('erp-close-kpi-last').textContent).toContain('2026-01');
        expect(byId('erp-close-start-2026-02')).not.toBeNull();
        expect(byId('erp-close-start-2026-03')).toBeNull();
        expect(byId('erp-close-reopen-2026-01')).not.toBeNull();
    });

    it('offers a reader nothing', () => {
        renderMonths(MONTHS, READER);
        expect(screen.getAllByText('2026-02').length).toBeGreaterThan(0);
        for (const id of ['erp-close-new', 'erp-close-start-2026-02', 'erp-close-reopen-2026-01']) expect(byId(id)).toBeNull();
    });

    it('says what to do where the book has no months', () => {
        renderMonths([]);
        expect(screen.getByText('No months yet')).toBeTruthy();
        expect(byId('erp-close-new')).toBeNull();
    });

    it('starts a close, sends it again under the same id after no answer, and opens it', async () => {
        fetchMock.mockReturnValueOnce(Promise.reject(new TypeError('offline'))).mockReturnValueOnce(respond(201, { id: 'r9' }));
        renderMonths(MONTHS);
        await press('erp-close-start-2026-02');
        await press('erp-close-start-confirm');
        expect(byId('erp-close-start-error')?.textContent).toMatch(/No answer arrived/);
        await press('erp-close-start-confirm');
        expect(sent(0).url).toBe('/api/t/acme/erp/books/b1/close/runs');
        expect(sent(0).body).toEqual(expect.objectContaining({ periodCode: '2026-02', commandId: expect.any(String) }));
        expect(sent(1).body).toEqual(sent(0).body);
        expect(mockPush).toHaveBeenCalledWith('/t/acme/erp/close/r9?book=b1');
    });

    it('asks to reopen with the version of the month on screen, and reads again when it moved', async () => {
        fetchMock.mockReturnValue(refuse('ERP_STALE_VERSION'));
        renderMonths(MONTHS);
        await press('erp-close-reopen-2026-01');
        expect((byId('erp-close-reopen-confirm') as HTMLButtonElement).disabled).toBe(true);
        choose('erp-close-reopen-reason', 'LATE_DOCUMENT');
        type('erp-close-reopen-evidence', 'INV-88');
        await press('erp-close-reopen-confirm');
        expect(sent().url).toBe('/api/t/acme/erp/books/b1/close/reopenings');
        expect(sent().body).toEqual({ periodCode: '2026-01', periodVersion: 9, requestCode: 'LATE_DOCUMENT', evidenceReference: 'INV-88', commandId: expect.any(String) });
        expect(byId('erp-close-reopen')).toBeNull();
        expect(mockToast.error).toHaveBeenCalledWith(expect.stringMatching(/changed since it was read/));
        expect(mockMutate).toHaveBeenCalled();
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });
});

describe('who approves in this book', () => {
    const openSetting = (over: Partial<CloseApproverSettingWire> = {}) => renderMonths([period('2026-01')], APPROVER, [], [], 'months', setting(over));
    const card = () => byId('erp-close-approver')?.textContent;

    it('is shown to everybody and offered to the owner alone', () => {
        const { unmount } = openSetting({ can: { change: false } });
        expect(card()).toMatch(/Second person needed.*Only the workspace owner/);
        expect(byId('erp-close-approver-edit')).toBeNull();
        unmount();
        openSetting();
        expect(byId('erp-close-approver-edit')).not.toBeNull();
        expect(card()).not.toMatch(/Only the workspace owner/);
    });

    it('says what turning it off covers before it sends the revision on screen', async () => {
        fetchMock.mockReturnValue(respond(200, {}));
        openSetting({ revision: 2 });
        await press('erp-close-approver-edit');
        const dialog = screen.getByRole('dialog').textContent;
        expect(dialog).toMatch(/an asset, a month close or a yearly statement/);
        expect(dialog).toMatch(/depreciation, closing entries, outside balances and opening a month again/);
        expect(dialog).toMatch(/marked for good/);
        await press('erp-close-approver-change-confirm');
        expect(sent()).toEqual({ url: '/api/t/acme/erp/books/b1/close/approver-setting', body: { secondApprover: false, expectedRevision: 2 } });
        expect((fetchMock.mock.calls[0][1] as RequestInit).method).toBe('PUT');
        expect(mockToast.success).toHaveBeenCalled();
        expect(mockMutate).toHaveBeenCalled();
    });

    it('turns it back on, and keeps when it was changed', async () => {
        fetchMock.mockReturnValue(respond(200, {}));
        openSetting({
            secondApprover: false, revision: 1,
            history: [{ id: 'h1', revision: 1, secondApprover: false, changedByUserId: 'u-owner', createdAt: '2026-04-05T08:00:00.000Z' }] as unknown as CloseApproverSettingWire['history'],
        });
        expect(card()).toMatch(/One person is enough.*One person enough from/);
        await press('erp-close-approver-edit');
        await press('erp-close-approver-change-confirm');
        expect(sent().body).toEqual({ secondApprover: true, expectedRevision: 1 });
    });

    it('is read again when somebody changed it meanwhile, never sent again by itself', async () => {
        fetchMock.mockReturnValue(refuse('ERP_STALE_VERSION'));
        openSetting();
        await press('erp-close-approver-edit');
        await press('erp-close-approver-change-confirm');
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(mockToast.error).toHaveBeenCalledWith(expect.stringMatching(/changed since it was read/));
        expect(mockMutate).toHaveBeenCalled();
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('says in words that only the owner may change it', async () => {
        fetchMock.mockReturnValue(refuse('ERP_CLOSE_APPROVER_OWNER_ONLY'));
        openSetting();
        await press('erp-close-approver-edit');
        await press('erp-close-approver-change-confirm');
        expect(byId('erp-close-approver-change-error')?.textContent).toMatch(/owner/i);
        expect(screen.getByRole('dialog').textContent).not.toMatch(/ERP_|Refused by the server/);
    });
});

describe('the requests to reopen', () => {
    const request = (over: Partial<CloseReopeningRow> = {}) =>
        ({
            id: 'q1', periodCode: '2026-01', closeRunId: 'r0', requestCode: 'LATE_DOCUMENT', evidenceReference: 'INV-88', reopeningStatus: 'REQUESTED',
            requestedByUserId: 'u-ana', decidedByUserId: null, decidedAt: null, closedCode: null, affected: null, version: 1, createdAt: '2026-03-05T08:00:00.000Z', ...over,
        }) as unknown as CloseReopeningRow;
    const open = async (row: CloseReopeningRow, rights: CloseRights) => {
        const view = renderMonths([period('2026-01', 'CLOSED')], rights, [], [row], 'reopenings');
        await act(async () => void fireEvent.click(screen.getAllByText('2026-01').at(-1) as HTMLElement));
        return view;
    };

    it('is decided by a second person, who names the version read', async () => {
        fetchMock.mockReturnValue(respond(200, {}));
        await open(request(), APPROVER);
        await press('erp-close-reopening-approve');
        await press('erp-close-decide-confirm');
        expect(sent().url).toBe('/api/t/acme/erp/books/b1/close/reopenings/q1/decision');
        expect(sent().body).toEqual({ expectedVersion: 1, decision: 'APPROVE' });
    });

    it('lets the person who asked only withdraw it', async () => {
        await open(request({ requestedByUserId: 'u-me' }), APPROVER);
        expect(byId('erp-close-reopening-approve')).toBeNull();
        expect(byId('erp-close-reopening-withdraw')).not.toBeNull();
        expect(byId('erp-close-reopening-waits')).not.toBeNull();
    });

    it('offers their own request where one person is enough, and says it will be marked', async () => {
        fetchMock.mockReturnValue(respond(200, {}));
        const own = await open(request({ requestedByUserId: 'u-me' }), ALONE);
        await press('erp-close-reopening-approve');
        expect(byId('erp-close-decide-alone')?.textContent).toMatch(/marked as approved by one person/);
        await press('erp-close-decide-confirm');
        expect(sent().body).toEqual({ expectedVersion: 1, decision: 'APPROVE' });
        own.unmount();
        await open(request(), ALONE);
        await press('erp-close-reopening-approve');
        expect(byId('erp-close-decide-alone')).toBeNull();
    });

    it('names the accepted SAF-T file of the month with a way to it, and says nothing of one an older reopening did not look for', async () => {
        const none = { packagesInvalidated: [], packagesToCorrect: [], statementsInvalidated: [], statementsToCorrect: [] };
        const { unmount } = await open(request({ reopeningStatus: 'APPROVED', effects: { ...none, filesToCheck: [{ id: 'f1', filingService: 'SAF_T' }] } } as Partial<CloseReopeningRow>), READER);
        const effects = byId('erp-close-reopening-effects') as HTMLElement;
        expect(effects).toHaveTextContent('to be checked once the month is closed again: 1');
        expect(within(effects).getByRole('link', { name: 'SAF-T file' })).toHaveAttribute('href', '/t/acme/erp/filings/packets/f1');
        unmount();
        await open(request({ reopeningStatus: 'APPROVED', effects: none } as Partial<CloseReopeningRow>), READER);
        expect(byId('erp-close-reopening-effects')).not.toHaveTextContent('SAF-T');
    });

    it('marks one that one person asked for and approved', async () => {
        await open(request({ reopeningStatus: 'APPROVED', requestedByUserId: 'u-ana', decidedByUserId: 'u-ana', decidedAt: '2026-03-06T08:00:00.000Z', approvedAlone: true }), READER);
        expect(document.body.textContent).toMatch(/Approved by one person/);
    });

    it('tells the reason to open the month apart from the reason for the decision', async () => {
        const errors = jest.spyOn(console, 'error').mockImplementation(() => undefined);
        await open(request({ reopeningStatus: 'REJECTED', decidedByUserId: 'u-me', decidedAt: '2026-03-06T08:00:00.000Z', closedCode: 'NOT_NEEDED' }), APPROVER);
        const labels = Array.from(document.querySelectorAll('dt')).map((dt) => dt.textContent);
        expect(new Set(labels).size).toBe(labels.length);
        expect(labels).toEqual(expect.arrayContaining(['Reason', 'Reason for the decision']));
        expect(errors.mock.calls.filter(([m]) => String(m).includes('same key'))).toEqual([]);
        errors.mockRestore();
    });
});

describe('one close', () => {
    const held = item('UNPOSTED', {}, [{ code: 'SALE_NOT_POSTED', ref: '1077', count: 3 }, { code: 'SOMETHING_NEW' }]);

    it('says what holds it up, names the records, and offers neither the signature nor the lock', () => {
        renderRun({ ...FROZEN, items: [signed('RECEIVABLES'), held] }, APPROVER);
        expect(byId('erp-close-run-waits')?.textContent).toMatch(/Lines still to clear before the month locks: 1/);
        expect(screen.getByTestId('erp-close-blocker-SALE_NOT_POSTED').textContent).toMatch(/not posted yet.*1077 and 2 more/);
        expect(screen.getByTestId('erp-close-blocker-generic').textContent).not.toMatch(/SOMETHING_NEW/);
        expect(byId('erp-close-sign-UNPOSTED')).toBeNull();
        expect(byId('erp-close-run-lock')).toBeNull();
    });

    it('says what a line only warns of, leads to it, and still lets the line be signed', () => {
        const vat = item('VAT');
        const warned = { ...vat, reading: { ...vat.reading, warnings: [{ code: 'VIES_NOT_PREPARED' }] } } as CloseItemWire;
        const { unmount } = renderRun({ items: [warned] });
        const line = screen.getByTestId('erp-close-item-VAT');
        expect(line).toHaveTextContent('This does not stop the close');
        expect(within(line).getByTestId('erp-close-blocker-VIES_NOT_PREPARED')).toHaveTextContent('no VIES statement is prepared');
        expect(within(line).getByRole('link')).toHaveAttribute('href', '/t/acme/erp/tax?book=b1&period=2026-02');
        expect(byId('erp-close-sign-VAT')).not.toBeNull();
        unmount();
        // A locked month shows what it was locked with, and is not nagged about it.
        renderRun({ closeStatus: 'LOCKED', items: [warned] });
        expect(screen.queryByTestId('erp-close-blocker-VIES_NOT_PREPARED')).toBeNull();
    });

    it('says how much VAT of the month\'s bills no month claims, and that it is not known rather than zero', () => {
        const vat = item('VAT');
        const warned = (amountMinor?: string) => ({
            ...vat, reading: { ...vat.reading, warnings: ['501', '502'].map((ref) => ({ code: 'VAT_NOT_CLAIMED', ref, count: 2, ...(amountMinor ? { amountMinor } : {}) })) },
        }) as CloseItemWire;
        const { unmount } = renderRun({ items: [warned('1160')] });
        const said = screen.getByTestId('erp-close-blocker-VAT_NOT_CLAIMED');
        expect(said).toHaveTextContent(/11\.60.* of the VAT on this month’s bills is claimed in no month/);
        expect(said).toHaveTextContent('Concerns: 501, 502');
        expect(byId('erp-close-sign-VAT')).not.toBeNull();
        unmount();
        renderRun({ items: [warned()] });
        const unknown = screen.getByTestId('erp-close-blocker-VAT_NOT_CLAIMED');
        expect(unknown).toHaveTextContent('How much is not known until');
        expect(unknown).not.toHaveTextContent(/0\.00|\{amount\}/);
    });

    it('holds December for the same VAT of any bill of the year, names the bills, and links to them', () => {
        const vat = item('VAT');
        const held = (amountMinor?: string) => ({
            ...vat, reading: { ...vat.reading, agrees: false, blockers: ['501', '502'].map((ref) => ({ code: 'VAT_YEAR_NOT_IN_COST', ref, count: 2, ...(amountMinor ? { amountMinor } : {}) })) },
        }) as CloseItemWire;
        const { unmount } = renderRun({ items: [held('1720')] });
        const said = screen.getByTestId('erp-close-blocker-VAT_YEAR_NOT_IN_COST');
        expect(said).toHaveTextContent(/17\.20.* of the VAT on this year’s bills .* the year cannot be closed without it/);
        expect(said).toHaveTextContent('Concerns: 501, 502');
        expect(said.querySelector('a')).toHaveAttribute('href', '/t/acme/erp/bills?book=b1');
        expect(byId('erp-close-sign-VAT')).toBeNull();
        unmount();
        renderRun({ items: [held()] });
        expect(screen.getByTestId('erp-close-blocker-VAT_YEAR_NOT_IN_COST')).toHaveTextContent('How much is not known until');
    });

    it('signs a line that agrees with the version of that line', async () => {
        fetchMock.mockReturnValue(respond(200, {}));
        renderRun({ items: [item('RECEIVABLES')] });
        await press('erp-close-sign-RECEIVABLES');
        await press('erp-close-step-confirm');
        expect(sent().url).toBe('/api/t/acme/erp/books/b1/close/runs/r1/items/RECEIVABLES/sign');
        expect(sent().body).toEqual({ expectedVersion: 7 });
        expect(mockRefresh).toHaveBeenCalled();
    });

    it('freezes with the version of the close, and a stale freeze is read again, never repeated', async () => {
        fetchMock.mockReturnValue(refuse('ERP_STALE_VERSION'));
        renderRun();
        await press('erp-close-run-freeze');
        await press('erp-close-step-confirm');
        expect(sent()).toEqual({ url: '/api/t/acme/erp/books/b1/close/runs/r1/freeze', body: { expectedVersion: 5 } });
        expect(byId('erp-close-step')).toBeNull();
        expect(mockToast.error).toHaveBeenCalledWith(expect.stringMatching(/changed since it was read/));
        expect(mockRefresh).toHaveBeenCalled();
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('is locked by an approver who did not freeze it, and only when its turn has come', async () => {
        fetchMock.mockReturnValue(refuse('ERP_CLOSE_NOT_CURRENT'));
        const own = renderRun({ ...FROZEN, frozenByUserId: 'u-me' }, APPROVER);
        expect(byId('erp-close-run-lock')).toBeNull();
        expect(byId('erp-close-run-waits')?.textContent).toMatch(/somebody else locks/);
        own.unmount();
        const early = renderRun(FROZEN, APPROVER, { earlierOpen: '2026-01' });
        expect(byId('erp-close-run-lock')).toBeNull();
        expect(byId('erp-close-run-earlier')?.textContent).toMatch(/2026-01/);
        early.unmount();
        renderRun(FROZEN, APPROVER);
        await press('erp-close-run-lock');
        await press('erp-close-step-confirm');
        expect(sent()).toEqual({ url: '/api/t/acme/erp/books/b1/close/runs/r1/lock', body: { expectedVersion: 5 } });
        expect(byId('erp-close-step-error')?.textContent).toMatch(/did not lock/);
        expect(byId('erp-close-step-error')?.textContent).not.toMatch(/ERP_/);
    });

    it('is locked by the person who froze it where one person is enough, after saying so', async () => {
        fetchMock.mockReturnValue(respond(200, {}));
        const own = renderRun({ ...FROZEN, frozenByUserId: 'u-me' }, ALONE);
        await press('erp-close-run-lock');
        expect(byId('erp-close-step-alone')?.textContent).toMatch(/marked as approved by one person/);
        await press('erp-close-step-confirm');
        expect(sent()).toEqual({ url: '/api/t/acme/erp/books/b1/close/runs/r1/lock', body: { expectedVersion: 5 } });
        own.unmount();
        renderRun(FROZEN, ALONE);
        await press('erp-close-run-lock');
        expect(byId('erp-close-step-alone')).toBeNull();
    });

    it('says when one person froze and locked it', () => {
        const locked = { ...FROZEN, closeStatus: 'LOCKED', lockedByUserId: 'u-ana', lockedAt: '2026-03-03T09:00:00.000Z' } as Partial<CloseRunWire>;
        const two = renderRun({ ...locked, approvedAlone: false } as Partial<CloseRunWire>, READER);
        expect(byId('erp-close-run-locked')?.textContent).not.toMatch(/one person/);
        two.unmount();
        const one = renderRun({ ...locked, approvedAlone: true } as Partial<CloseRunWire>, READER);
        expect(byId('erp-close-run-locked')?.textContent).toMatch(/frozen and locked by one person/);
        one.unmount();
        // The mark stays when the month is opened again.
        renderRun({ ...locked, closeStatus: 'REOPENED', approvedAlone: true } as Partial<CloseRunWire>, READER);
        expect(byId('erp-close-run-reopened')?.textContent).toMatch(/frozen and locked by one person/);
    });

    it('shows a dash, not zero, for a balance nobody has stated, and the zero once one is', () => {
        const zero = [{ figure: 'ACCOUNT_BALANCE', accountCode: '503', currency: 'EUR', ledgerMinor: '240000', sourceMinor: '0', differenceMinor: '240000' }];
        const missing = renderRun({ items: [item('BANK', {}, [{ code: 'IMPORT_MISSING' }], zero)] });
        const values = () => Array.from(screen.getByTestId('erp-close-figures-BANK').querySelectorAll('dd')).map((dd) => dd.textContent);
        expect(values()).toEqual([expect.stringMatching(/2,400\.00/), '\u2014', '\u2014']);
        missing.unmount();
        renderRun({ items: [item('BANK', {}, [{ code: 'DIFFERENCE' }], zero)] });
        expect(values()).toEqual([expect.stringMatching(/2,400\.00/), expect.stringMatching(/0\.00/), expect.stringMatching(/2,400\.00/)]);
    });

    it('says only whether withheld payroll matches, and names the pay run to post with a way to it', () => {
        const held = (liability: string, matches: boolean) => ({
            figure: `PAYROLL_${liability}`, accountCode: '421', currency: 'EUR', ledgerMinor: null, sourceMinor: null, differenceMinor: null, withheld: 'TOO_FEW_PEOPLE', matches,
        });
        renderRun({
            items: [item('PAYROLL', {}, [], [held('NET_PAY', true), held('INCOME_TAX', false)]), item('UNPOSTED', {}, [{ code: 'PAY_RUN_NOT_POSTED', ref: '2026-02/1', count: 1 }])],
        });
        const figures = screen.getByTestId('erp-close-figures-PAYROLL');
        expect(Array.from(figures.querySelectorAll('li')).map((li) => li.textContent)).toEqual([expect.stringMatching(/^Income tax.*Differs/), expect.stringMatching(/^Net pay.*Matches/)]);
        expect(figures.textContent).not.toMatch(/0[.,]00|EUR|€/);
        expect(figures.parentElement?.textContent).toMatch(/amounts are hidden because so few people/);
        const blocker = screen.getByTestId('erp-close-blocker-PAY_RUN_NOT_POSTED');
        expect(blocker.textContent).toMatch(/2026-02\/1/);
        expect(blocker.closest('li')?.querySelector('a')?.getAttribute('href')).toBe('/t/acme/erp/hr/payroll?book=b1&period=2026-02');
    });

    it('offers a reopening only while nobody has asked for one', () => {
        const LOCKED = { closeStatus: 'LOCKED', lockedByUserId: 'u-me', lockedAt: '2026-03-03T08:00:00.000Z' } as Partial<CloseRunWire>;
        const free = renderRun(LOCKED, PREPARER, { latestClosed: true });
        expect(byId('erp-close-run-reopen')).not.toBeNull();
        expect(byId('erp-close-run-locked')?.textContent).toMatch(/^Locked by you,/);
        free.unmount();
        renderRun(LOCKED, PREPARER, { latestClosed: true, reopeningAsked: true });
        expect(byId('erp-close-run-reopen')).toBeNull();
        expect(byId('erp-close-run-reopening-asked')?.querySelector('a')?.getAttribute('href')).toBe('/t/acme/erp/close?book=b1&view=reopenings');
    });

    it('shows a reader everything and offers nothing', async () => {
        renderRun({ items: [item('RECEIVABLES'), item('BANK')] }, READER, { adjustments: [entry()], imports: [balances()] });
        for (const id of ['refresh', 'freeze', 'lock', 'reopen']) expect(byId(`erp-close-run-${id}`)).toBeNull();
        expect(byId('erp-close-sign-RECEIVABLES')).toBeNull();
        await tab(/Outside balances/);
        expect(screen.getByTestId('erp-close-balances-BANK').textContent).toMatch(/2,500\.00/);
        for (const id of ['new', 'approve', 'reject']) expect(byId(`erp-close-import-${id}-BANK`)).toBeNull();
        await tab(/Closing entries/);
        expect(byId('erp-close-entry-new')).toBeNull();
    });
});

describe('outside balances', () => {
    it('sends only the accounts that were filled in, as of the last day, and leaves the rest unknown', async () => {
        fetchMock.mockReturnValue(respond(201, {}));
        mockSwrStore.set('/erp/books/b1/accounts?kind=POSTING&controlKind=BANK', {
            items: [
                { code: '503', label: 'Bank EUR', statementLine: 'BS.A', requiredDimensions: [] },
                { code: '504', label: 'Bank USD', statementLine: 'BS.A', requiredDimensions: [] },
            ],
        });
        renderRun({ items: [item('BANK', {}, [{ code: 'IMPORT_MISSING' }])] });
        await tab(/Outside balances/);
        await press('erp-close-import-new-BANK');
        type('erp-close-import-balance-503', '-1 250,40');
        type('erp-close-import-evidence', 'STMT-2');
        await press('erp-close-import-confirm');
        expect(sent().url).toBe('/api/t/acme/erp/books/b1/close/imports');
        expect(sent().body).toEqual({
            periodCode: '2026-02', sourceCode: 'BANK', asOfDay: '2026-02-28', balances: [{ accountCode: '503', balance: '-1250.40' }], pending: [],
            evidenceReference: 'STMT-2', commandId: expect.any(String),
        });
    });

    it('are not asked for payroll that ERP runs, and one entered before can only be sent back', async () => {
        const payroll = item('PAYROLL');
        const fromRuns = { ...payroll, reading: { ...payroll.reading, readFrom: 'PAY_RUNS' } } as unknown as CloseItemWire;
        const rows = { imports: [balances({ sourceCode: 'PAYROLL' } as Partial<CloseImportRow>)] };
        const elsewhere = renderRun({ items: [payroll] }, APPROVER, rows);
        await tab(/Outside balances/);
        for (const id of ['new', 'approve', 'reject']) expect(byId(`erp-close-import-${id}-PAYROLL`)).not.toBeNull();
        elsewhere.unmount();
        renderRun({ items: [fromRuns] }, APPROVER, rows);
        await tab(/Outside balances/);
        expect(screen.getByTestId('erp-close-balances-PAYROLL').textContent).toMatch(/pay runs/);
        for (const id of ['new', 'approve']) expect(byId(`erp-close-import-${id}-PAYROLL`)).toBeNull();
        expect(byId('erp-close-import-reject-PAYROLL')).not.toBeNull();
    });

    it('are approved by somebody else than the person who entered them', async () => {
        fetchMock.mockReturnValue(respond(200, {}));
        const items = [item('BANK', {}, [{ code: 'IMPORT_NOT_REVIEWED' }])];
        const own = renderRun({ items }, APPROVER, { imports: [balances({ preparedByUserId: 'u-me' })] });
        await tab(/Outside balances/);
        expect(byId('erp-close-import-approve-BANK')).toBeNull();
        own.unmount();
        renderRun({ items }, APPROVER, { imports: [balances()] });
        await tab(/Outside balances/);
        await press('erp-close-import-approve-BANK');
        await press('erp-close-decide-confirm');
        expect(sent()).toEqual({ url: '/api/t/acme/erp/books/b1/close/imports/i1/decision', body: { expectedVersion: 4, decision: 'APPROVE' } });
    });

    it('are approved by the person who entered them where one person is enough, and marked', async () => {
        const items = [item('BANK', {}, [{ code: 'IMPORT_NOT_REVIEWED' }])];
        const own = renderRun({ items }, ALONE, { imports: [balances({ preparedByUserId: 'u-me' })] });
        await tab(/Outside balances/);
        await press('erp-close-import-approve-BANK');
        expect(byId('erp-close-decide-alone')).not.toBeNull();
        own.unmount();
        renderRun({ items: [signed('BANK')] }, READER, {
            imports: [balances({ importStatus: 'APPROVED', decidedByUserId: 'u-ana', decidedAt: '2026-03-02T08:00:00.000Z', approvedAlone: true })],
        });
        await tab(/Outside balances/);
        expect(document.body.textContent).toMatch(/Approved by one person/);
    });
});

describe('accounts the close reads from the bank', () => {
    const read = (accountCode: string) => ({ figure: 'BANK_STATEMENT_BALANCE', accountCode, currency: 'EUR', ledgerMinor: '100', sourceMinor: '100', differenceMinor: '0' });
    const accounts = ['503', '504'].map((code) => ({ code, label: `Bank ${code}`, statementLine: 'BS.A', requiredDimensions: [] }));

    it('are named with the way to the bank, and nobody is asked for their balance', async () => {
        renderRun({ items: [item('BANK', {}, [], [read('503')])] });
        await tab(/Outside balances/);
        const said = screen.getByTestId('erp-close-balances-from-bank');
        expect(said.textContent).toMatch(/503.*read from their bank statements/);
        expect(said.querySelector('a')?.getAttribute('href')).toBe('/t/acme/erp/bank?book=b1');
        expect(byId('erp-close-import-new-BANK')).toBeNull();
        expect(byId('erp-close-import-new-PAYROLL')).not.toBeNull();
    });

    it('show the bank\u2019s figure, and a dash for the account beside them nobody has stated', () => {
        const other = { ...read('504'), figure: 'ACCOUNT_BALANCE', sourceMinor: '0', differenceMinor: '100' };
        renderRun({ items: [item('BANK', {}, [{ code: 'IMPORT_MISSING' }], [read('503'), other])] });
        const values = Array.from(screen.getByTestId('erp-close-figures-BANK').querySelectorAll('dd')).map((dd) => dd.textContent);
        expect(values).toEqual([expect.stringMatching(/1\.00/), '\u2014', '\u2014', expect.stringMatching(/1\.00/), expect.stringMatching(/1\.00/), expect.stringMatching(/0\.00/)]);
    });

    it('are left out where another account still needs a stated balance', async () => {
        mockSwrStore.set('/erp/books/b1/accounts?kind=POSTING&controlKind=BANK', { items: accounts });
        renderRun({ items: [item('BANK', {}, [{ code: 'IMPORT_MISSING' }], [read('503')])] });
        await tab(/Outside balances/);
        await press('erp-close-import-new-BANK');
        expect(byId('erp-close-import-balance-503')).toBeNull();
        expect(byId('erp-close-import-balance-504')).not.toBeNull();
    });

    it('keep the balance stated for another account, and let it be stated again', async () => {
        renderRun({ items: [item('BANK', {}, [], [read('503')])] }, PREPARER, { imports: [balances({ balances: [{ accountCode: '504', balanceMinor: '2000' }] } as Partial<CloseImportRow>)] });
        await tab(/Outside balances/);
        expect(byId('erp-close-import-new-BANK')).not.toBeNull();
    });

    it('send a person to the bank, or to the matches that wait for approval', () => {
        renderRun({ items: [item('BANK', {}, [{ code: 'BANK_STATEMENT_GAP', ref: '503' }]), item('UNPOSTED', {}, [{ code: 'BANK_MATCH_NOT_APPROVED', ref: '2026-02-20' }])] });
        const place = (code: string) => screen.getByTestId(`erp-close-blocker-${code}`).querySelector('a')?.getAttribute('href');
        expect(place('BANK_STATEMENT_GAP')).toBe('/t/acme/erp/bank?book=b1');
        expect(place('BANK_MATCH_NOT_APPROVED')).toBe('/t/acme/erp/bank/matches?book=b1');
        expect(screen.getByTestId('erp-close-blocker-BANK_MATCH_NOT_APPROVED').textContent).toMatch(/2026|Feb/);
        expect(document.body.textContent).not.toMatch(/2026-02-20/);
    });
});

describe('closing entries', () => {
    const accounts = [
        { code: '602', label: 'Services', statementLine: 'PL.B', requiredDimensions: [] },
        { code: '499', label: 'Other creditors', statementLine: 'BS.P', requiredDimensions: [] },
    ];

    it('proposes an accrual only when it balances and says when it is taken back', async () => {
        fetchMock.mockReturnValue(respond(201, {}));
        mockSwrStore.set('/erp/books/b1/accounts?kind=POSTING&controlKind=NONE', { items: accounts });
        renderRun();
        await tab(/Closing entries/);
        await press('erp-close-entry-new');
        choose('erp-close-entry-kind', 'ACCRUAL');
        choose('erp-close-line-account-0', '602');
        type('erp-close-line-amount-0', '120');
        choose('erp-close-line-account-1', '499');
        type('erp-close-line-amount-1', '100');
        type('erp-close-entry-evidence', 'MEMO-7');
        expect(byId('erp-close-entry-balance')?.textContent).toMatch(/differ by.*20/);
        expect((byId('erp-close-entry-confirm') as HTMLButtonElement).disabled).toBe(true);
        type('erp-close-line-amount-1', '120');
        await press('erp-close-entry-confirm');
        expect(sent().url).toBe('/api/t/acme/erp/books/b1/close/runs/r1/adjustments');
        expect(sent().body).toEqual({
            adjustmentKind: 'ACCRUAL', reversesOn: '2026-03-01', evidenceReference: 'MEMO-7', commandId: expect.any(String),
            lines: [expect.objectContaining({ accountCode: '602', side: 'DEBIT' }), expect.objectContaining({ accountCode: '499', side: 'CREDIT' })],
        });
    });

    it('asks a rate for every open currency and never supplies one', async () => {
        mockSwrStore.set('/erp/books/b1/accounts?kind=POSTING&controlKind=NONE', { items: accounts });
        renderRun({ items: [item('FX_REMEASUREMENT', {}, [{ code: 'NOT_REMEASURED', ref: 'PAYABLE USD' }])] });
        await tab(/Closing entries/);
        await press('erp-close-entry-new');
        choose('erp-close-entry-kind', 'FX_REMEASUREMENT');
        expect((byId('erp-close-rate-USD') as HTMLInputElement).value).toBe('');
        expect(screen.getByTestId('erp-close-valuation-PAYABLE')).toBeTruthy();
        expect(screen.queryByTestId('erp-close-valuation-BANK')).toBeNull();
        expect((byId('erp-close-entry-confirm') as HTMLButtonElement).disabled).toBe(true);
    });

    it('offers the transfer of the result only in December', async () => {
        renderRun();
        await tab(/Closing entries/);
        await press('erp-close-entry-new');
        expect([...(screen.getByTestId('erp-close-entry-kind') as HTMLSelectElement).options].map((o) => o.value)).not.toContain('CLOSING_TRANSFER');
    });

    it('is decided by somebody else, and a refusal is a sentence with what to do next', async () => {
        fetchMock.mockReturnValue(refuse('ERP_CLOSE_ADJUSTMENT_AWAITS_JOURNAL'));
        const own = renderRun({}, APPROVER, { adjustments: [entry({ proposedByUserId: 'u-me' })] });
        await tab(/Closing entries/);
        await act(async () => void fireEvent.click(screen.getByText('Accrual')));
        expect(byId('erp-close-entry-approve')).toBeNull();
        expect(byId('erp-close-entry-withdraw')).not.toBeNull();
        own.unmount();
        renderRun({}, APPROVER, { adjustments: [entry()] });
        await tab(/Closing entries/);
        await act(async () => void fireEvent.click(screen.getByText('Accrual')));
        await press('erp-close-entry-approve');
        await press('erp-close-decide-confirm');
        expect(sent()).toEqual({ url: '/api/t/acme/erp/books/b1/close/adjustments/a1/decision', body: { expectedVersion: 2, decision: 'APPROVE' } });
        expect(byId('erp-close-decide-error')?.textContent).toMatch(/waits for another person to post it in Journals/);
    });

    it('is decided by its author where one person is enough, and marked', async () => {
        const own = renderRun({}, ALONE, { adjustments: [entry({ proposedByUserId: 'u-me' })] });
        await tab(/Closing entries/);
        await act(async () => void fireEvent.click(screen.getByText('Accrual')));
        await press('erp-close-entry-approve');
        expect(byId('erp-close-decide-alone')).not.toBeNull();
        own.unmount();
        renderRun({}, READER, { adjustments: [entry({ adjustmentStatus: 'POSTED', decidedByUserId: 'u-ana', decidedAt: '2026-03-02T08:00:00.000Z', approvedAlone: true })] });
        await tab(/Closing entries/);
        await act(async () => void fireEvent.click(screen.getByText('Accrual')));
        expect(screen.getByRole('dialog').textContent).toMatch(/Approved by one person/);
    });
});

describe('the stock of a closing month', () => {
    const FIGURE = { figure: 'ACCOUNT_BALANCE', accountCode: '304', currency: 'EUR', ledgerMinor: '500000', sourceMinor: '500000', differenceMinor: '0' };
    const EXPLAINED = [{ code: 'STOCK_VALUED_LATER' as const, ref: 'SOF BOLT-8', count: 1, quantity: '2', amountMinor: '2000' }];

    it('keeps the explanation with the frozen figures', () => {
        const frozen = { currency: 'EUR', resultBeforeTaxMinor: '0', unresolved: [], trialBalance: [], sources: [{ code: 'INVENTORY', figures: [FIGURE], explained: EXPLAINED }, { code: 'BANK', figures: [] }] };
        mockSwrStore.set('/erp/books/b1/close/runs/r1/snapshots/1', { differences: [], frozen });
        render(<SnapshotSheet run={run(FROZEN)} snapshotNo={1} onClose={jest.fn()} />);
        expect(screen.getByTestId('erp-close-snapshot-source-INVENTORY').textContent).toMatch(/SOF BOLT-8.*20\.00/);
        expect(screen.queryByTestId('erp-close-snapshot-source-BANK')).toBeNull();
    });

    it('explains goods valued later and links to the stock check of the month', () => {
        const stock = item('INVENTORY', {}, [], [FIGURE]);
        const reading = { ...stock.reading, explained: EXPLAINED };
        renderRun({ items: [{ ...stock, reading } as CloseItemWire, signed('RECEIVABLES')] });
        expect(byId('erp-close-stock-check')?.getAttribute('href')).toBe('/t/acme/erp/stock-reconciliation?book=b1&period=2026-02');
        expect(screen.getByTestId('erp-close-explained-INVENTORY').textContent).toMatch(/SOF BOLT-8.*20\.00/);
        expect(screen.queryByTestId('erp-close-explained-RECEIVABLES')).toBeNull();
    });
});

describe('the words', () => {
    const catalogue = (locale: string) =>
        (JSON.parse(readFileSync(`messages/${locale}.json`, 'utf8')) as { modules: { erp: { close: Record<string, unknown> } } }).modules.erp.close;
    const flat = (node: unknown, path = ''): Array<[string, string]> =>
        typeof node === 'string' ? [[path, node]] : Object.entries(node as Record<string, unknown>).flatMap(([k, v]) => flat(v, path ? `${path}.${k}` : k));
    const LISTS: Record<string, readonly string[]> = {
        refusal: [...CLOSE_REFUSALS, 'generic'],
        blocker: [...CLOSE_BLOCKERS, 'generic'],
        figure: [...CLOSE_FIGURES, 'generic'],
        closed: [...CLOSE_CLOSED_CODES, ...Object.values(CLOSE_REJECTIONS).flat(), 'generic'],
        item: [...ERP_CLOSE_SOURCES, ...ERP_CLOSE_STEPS],
        itemHint: [...ERP_CLOSE_SOURCES, ...ERP_CLOSE_STEPS],
        standing: CLOSE_ITEM_STANDINGS,
        wait: CLOSE_WAITS,
        monthState: CLOSE_MONTH_STATES,
        balanceKind: [...CLOSE_BALANCE_KINDS, 'generic'],
        runStatus: [...Object.keys(CLOSE_RUN_VARIANT), 'generic'],
        importStatus: [...Object.keys(CLOSE_IMPORT_VARIANT), 'generic'],
        adjustmentStatus: [...Object.keys(CLOSE_ADJUSTMENT_VARIANT), 'generic'],
        reopeningStatus: [...Object.keys(CLOSE_REOPENING_VARIANT), 'generic'],
        reopeningCode: [...ERP_REOPENING_CODES, 'generic'],
        adjustmentKind: [...ERP_CLOSE_ADJUSTMENT_KINDS, 'generic'],
        adjustmentKindHint: ERP_CLOSE_ADJUSTMENT_KINDS,
        pendingCode: [...ERP_CLOSE_PENDING_CODES, 'generic'],
    };

    it.each(['en', 'bg'])('has a sentence for every code the server can return (%s)', (locale) => {
        const words = new Map(flat(catalogue(locale)));
        const missing = Object.entries(LISTS).flatMap(([group, codes]) => codes.map((code) => `${group}.${code}`).filter((key) => !words.get(key)));
        expect(missing).toEqual([]);
        expect([...words].filter(([, text]) => /—|ERP_|\{[^}]*,/.test(text))).toEqual([]);
    });

    it('says the same things in both languages, and every key the screens name exists', () => {
        const en = new Map(flat(catalogue('en')));
        const bg = new Map(flat(catalogue('bg')));
        expect([...bg.keys()].sort()).toEqual([...en.keys()].sort());
        const holes = (text: string) => (text.match(/\{\w+\}/g) ?? []).sort().join();
        expect([...en].filter(([key, text]) => new Set(holes(text)).size !== new Set(holes(bg.get(key) ?? '')).size).map(([key]) => key)).toEqual([]);
        const sources = repoRelativeFiles().filter((f) => /\(app\)\/erp\/close\/.*\.tsx?$/.test(f));
        expect(sources.length).toBeGreaterThan(20);
        const named = sources.flatMap((f) => [...readFileSync(f, 'utf8').matchAll(/'(?:modules\.)?erp\.close\.([\w.]+)'/g)].map((m) => m[1]));
        expect(named.length).toBeGreaterThan(150);
        expect([...new Set(named)].filter((key) => ![...en.keys()].some((k) => k === key || k.startsWith(`${key}.`)))).toEqual([]);
    });

    /** The server's own files, read as text: their usecases need a database to load. */
    const USECASES = 'src/app-layer/usecases/erp/close';
    const serverText = (pattern: RegExp) => repoRelativeFiles().filter((f) => pattern.test(f)).map((f) => readFileSync(f, 'utf8')).join('\n');

    it('offers exactly the reasons the server takes', () => {
        const listOf = (file: string, name: string) =>
            [...(new RegExp(`const ${name} = \\[([^\\]]+)\\]`).exec(readFileSync(`${USECASES}/${file}.ts`, 'utf8'))?.[1] ?? '').matchAll(/'([A-Z_]+)'/g)].map((m) => m[1]);
        expect(listOf('imports', 'ERP_CLOSE_IMPORT_REJECTION_CODES')).toEqual([...CLOSE_REJECTIONS.import]);
        expect(listOf('adjustments', 'ERP_CLOSE_ADJUSTMENT_REJECTION_CODES')).toEqual([...CLOSE_REJECTIONS.adjustment]);
        expect(listOf('reopenings', 'ERP_REOPENING_REJECTION_CODES')).toEqual([...CLOSE_REJECTIONS.reopening]);
    });

    it('covers every refusal and blocker the close answers with', () => {
        const codes = (text: string, pattern: RegExp) => [...new Set([...text.matchAll(pattern)].map((m) => m[1]))];
        const reasons = codes(serverText(new RegExp(`^${USECASES}/|^src/lib/erp/close/`)), /reason: '(ERP_[A-Z_]+)'/g);
        expect(reasons.length).toBeGreaterThan(20);
        // Raised and caught inside the reversal pass; it never leaves the server.
        const inside = ['ERP_CLOSE_REVERSED_BY_HAND'];
        expect(reasons.filter((r) => !inside.includes(r) && !(CLOSE_REFUSALS as readonly string[]).includes(r))).toEqual([]);
        const read = serverText(new RegExp(`^${USECASES}/(sources/|steps)|^src/app-layer/usecases/erp/(assets/close-source|tax-standing)`));
        const blockers = codes(read, /(?:\{ code: |blockersOf\(|named\(|left: |otherwise: )'([A-Z]+_[A-Z_]+)'/g);
        expect(blockers.sort()).toEqual([...CLOSE_BLOCKERS].sort());
    });

    it('tells one cause once, with the records it names', () => {
        expect(groupBlockers([{ code: 'BILL_NOT_POSTED', ref: '7', count: 5 }, { code: 'BILL_NOT_POSTED', ref: '9', count: 5 }])).toEqual([
            { code: 'BILL_NOT_POSTED', refs: ['7', '9'], count: 5 },
        ]);
        expect(groupBlockers([{ code: 'ASSETS_AWAITING_APPROVAL', ref: 'A-1, A-2' }])[0].refs).toEqual(['A-1', 'A-2']);
        expect(groupBlockers([{ code: 'SALE_HELD', ref: 'NO_ACCOUNT', count: 2 }])).toEqual([{ code: 'SALE_HELD', refs: [], count: 2 }]);
    });
});
