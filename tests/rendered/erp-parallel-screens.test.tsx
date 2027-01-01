/**
 * Trying ERP out before it takes over (Inflect Business P27.2): the trial
 * months, their certificates, the exercises, and one trial month.
 *
 *   1. The page says what the workspace is. Marking it as a rehearsal is asked
 *      twice and offered only where the server allows it.
 *   2. A comparison asks for every figure, reads a blank as a blank and never
 *      as a zero, and shows no pay amounts. A person is told what is missing
 *      before a month can be signed.
 *   3. Every act names the version on screen; a stale one reads the month again.
 *      A create keeps its command id while the same input is sent again.
 *   4. The same screens speak Bulgarian.
 */
import * as React from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';

let mockLocale = 'en';
jest.mock('next-intl', () => {
    const files: Record<string, unknown> = { en: jest.requireActual('../../messages/en.json'), bg: jest.requireActual('../../messages/bg.json') };
    const cache = new Map<string, (key: string, params?: Record<string, unknown>) => string>();
    const make = (ns: string) => {
        const locale = mockLocale;
        const hit = cache.get(`${locale}:${ns}`);
        if (hit) return hit;
        const t = (key: string, params?: Record<string, unknown>) => {
            let v = `${ns}.${key}`.split('.').reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined), files[locale]);
            if (typeof v !== 'string') return `MISSING ${ns}.${key}`;
            if (params) for (const [p, val] of Object.entries(params)) v = (v as string).replace(new RegExp('\\{' + p + '\\}', 'g'), String(val));
            return v as string;
        };
        cache.set(`${locale}:${ns}`, t);
        return t;
    };
    return { useTranslations: (ns: string) => make(ns), useLocale: () => mockLocale };
});

const mockPush = jest.fn();
const mockRefresh = jest.fn();
jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: mockPush, replace: jest.fn(), refresh: mockRefresh, back: jest.fn(), forward: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/erp/parallel',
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

const mockMutate = jest.fn(() => Promise.resolve());
jest.mock('@/lib/hooks/use-tenant-swr', () => ({
    useTenantSWR: (_path: string | null, options?: { fallbackData?: unknown }) => ({ data: options?.fallbackData, error: undefined, isLoading: false, isValidating: false, mutate: mockMutate }),
}));

jest.mock('@/components/ui/combobox', () => ({
    Combobox: ({ id, options, selected, setSelected }: {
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

import { ParallelClient } from '@/app/t/[tenantSlug]/(app)/erp/parallel/ParallelClient';
import { ParallelRunClient } from '@/app/t/[tenantSlug]/(app)/erp/parallel/[runId]/ParallelRunClient';
import { ERP_DRILL_KINDS } from '@/lib/erp/cutover/drills';
import { PARALLEL_CERTIFICATE_CONTRACT, PARALLEL_CHECK_KINDS, parallelLineCodes } from '@/lib/erp/cutover/parallel';
import type {
    CertificateRow, DrillRow, DrillsWire, ParallelCheckWire, ParallelRunRow, ParallelRunWire, ParallelVarianceWire, ParallelView, RehearsalWire,
} from '@/lib/erp/cutover/parallel-ui';

const HASH = 'a'.repeat(64);
const BOOK = { id: 'b1', code: 'MAIN', entityLabel: 'Acme Ltd', archived: false };
const EMPTY: RehearsalWire = { rehearsal: false, markedAt: null, markedByUserId: null, can: { mark: true } };
const REAL: RehearsalWire = { ...EMPTY, can: { mark: false } };
const REHEARSAL: RehearsalWire = { rehearsal: true, markedAt: '2026-10-01T08:00:00.000Z', markedByUserId: 'u-ana', can: { mark: false } };

function run(over: Partial<ParallelRunRow> = {}): ParallelRunRow {
    return {
        id: 'run12345', bookId: 'b1', periodCode: '2026-10', formerSystemLabel: 'Old Ledger', runStatus: 'OPEN', openedByUserId: 'u-ana', signedOffByUserId: null, signedOffAt: null,
        approvedAlone: false, abandonedAt: null, version: 4, createdAt: '2026-11-01T08:00:00.000Z', ...over,
    } as unknown as ParallelRunRow;
}
function drill(over: Partial<DrillRow> = {}): DrillRow {
    return {
        id: 'd1', bookId: 'b1', drillKind: 'RESTORE', drillOutcome: 'PASSED', startedAt: '2026-11-02T08:00:00.000Z', finishedAt: '2026-11-02T09:00:00.000Z', measures: { MINUTES_TAKEN: 42 },
        evidenceReference: 'DRILL-1', recordedByUserId: 'u-ana', reviewOutcome: null, reviewedByUserId: null, reviewedAt: null, approvedAlone: false, version: 1, canReview: true, needsAnother: false, ...over,
    } as unknown as DrillRow;
}
const standing = (over: Partial<Record<string, unknown>> = {}) => ({ ...Object.fromEntries(ERP_DRILL_KINDS.map((k) => [k, null])), ...over }) as unknown as DrillsWire['standing'];

interface Seen {
    rehearsal?: RehearsalWire;
    runs?: ParallelRunRow[];
    certificates?: CertificateRow[];
    drills?: DrillRow[];
    standing?: DrillsWire['standing'];
    may?: boolean;
    books?: Array<typeof BOOK>;
    view?: ParallelView;
}
function renderList({ rehearsal = REHEARSAL, runs = [], certificates = [], drills = [], standing: counted = standing(), may = true, books = [BOOK], view = 'months' }: Seen = {}) {
    const bookId = books[0]?.id ?? null;
    type Props = React.ComponentProps<typeof ParallelClient>;
    return render(
        <ParallelClient
            books={books}
            initialBookId={bookId}
            initialView={view}
            serverFilters={bookId ? { book: bookId } : {}}
            rehearsal={rehearsal}
            months={bookId ? ['2026-09', '2026-10', '2026-11'] : null}
            runs={bookId ? ({ bookId, rehearsal: rehearsal.rehearsal, runs, can: { open: may && rehearsal.rehearsal } } as unknown as Props['runs']) : null}
            certificates={bookId ? ({ bookId, rehearsal: rehearsal.rehearsal, certificates, can: { take: may && !rehearsal.rehearsal } } as unknown as Props['certificates']) : null}
            drills={bookId ? ({ bookId, drills, standing: counted, can: { record: may } } as unknown as Props['drills']) : null}
            userId="u-me"
        />,
    );
}

function variance(over: Partial<ParallelVarianceWire> = {}): ParallelVarianceWire {
    return {
        id: 'v1', lineCode: 'INVOICE.NET', formerAmount: '100000', erpAmount: '99999', differenceAmount: '-1', varianceStatus: 'OPEN', causeCode: null, evidenceReference: null,
        explainedByUserId: null, explainedAt: null, version: 3, ...over,
    } as unknown as ParallelVarianceWire;
}
function check(over: Partial<ParallelCheckWire> = {}): ParallelCheckWire {
    return {
        id: 'c1', checkKind: 'SALES', revision: 2, checkResult: 'DIFFERS', formerFiguresJson: { lines: [{ lineCode: 'INVOICE.NET', amount: '100000' }] },
        erpFiguresJson: { lines: [{ lineCode: 'INVOICE.NET', amount: '99999' }], linesCompared: 13 }, evidenceReference: 'REPORT-9', recordedByUserId: 'u-ana',
        createdAt: '2026-11-02T08:00:00.000Z', variances: [variance()], ...over,
    } as unknown as ParallelCheckWire;
}
const SCOPE = ['SALES', 'PURCHASES', 'PAYROLL', 'BANK'] as const;
const READY = { gaps: { missing: [], unexplained: [], secondNotSeparate: false }, monthLocked: true, needsAnother: false, signsAlone: false } as Partial<ParallelRunWire>;
const MAY_ALL = { record: [...SCOPE], explain: [...SCOPE], abandon: true, signOff: false };
const READS_ONLY = { record: [], explain: [], abandon: false, signOff: false };
function renderRun(over: Partial<ParallelRunWire> = {}, row: Partial<ParallelRunRow> = {}, archived = false) {
    const view = {
        run: run(row), scope: [...SCOPE], checks: [check()], gaps: { missing: ['PURCHASES', 'PAYROLL', 'BANK'], unexplained: ['SALES'], secondNotSeparate: false },
        payRuns: [], monthLocked: false, needsAnother: false, signsAlone: false, can: MAY_ALL, ...over,
    } as unknown as ParallelRunWire;
    return render(<ParallelRunClient view={view} bookLabel="MAIN" archived={archived} userId="u-me" />);
}

function respond(status: number, body: unknown) {
    return Promise.resolve({ ok: status < 400, status, json: () => Promise.resolve(body), text: () => Promise.resolve(JSON.stringify(body)) } as Response);
}
const refuse = (reason: string, extra: Record<string, unknown> = {}) => respond(409, { error: { code: 'CONFLICT', message: 'Refused by the server.', details: { reason, ...extra } } });

let fetchMock: jest.Mock;
beforeEach(() => {
    mockLocale = 'en';
    window.history.replaceState(null, '', '/t/acme/erp/parallel');
    for (const mock of [mockPush, mockRefresh, mockMutate, mockToast.error, mockToast.success]) mock.mockClear();
    fetchMock = jest.fn();
    global.fetch = fetchMock as unknown as typeof fetch;
});

function sent(call = 0): { url: string; body: Record<string, unknown> } {
    const [url, init] = fetchMock.mock.calls[call] as [string, RequestInit];
    return { url, body: JSON.parse(String(init.body)) as Record<string, unknown> };
}
const byId = (id: string) => document.getElementById(id);
const click = (el: Element) => act(async () => void fireEvent.click(el));
async function press(id: string) {
    const button = byId(id);
    if (!button) throw new Error(`No #${id} on the page`);
    await click(button);
}
const choose = (id: string, value: string) => fireEvent.change(screen.getByTestId(id), { target: { value } });
const type = (id: string, value: string) => fireEvent.change(byId(id) as HTMLInputElement, { target: { value } });
const words = (id: string) => byId(id)?.textContent ?? '';
const disabled = (id: string) => (byId(id) as HTMLButtonElement).disabled;

describe('what the workspace is', () => {
    it('explains a rehearsal, and marks an empty workspace only after it is asked twice', async () => {
        renderList({ rehearsal: EMPTY, books: [] });
        expect(words('erp-rehearsal')).toContain('Is this workspace for rehearsal?');
        expect(words('erp-rehearsal')).toContain('This cannot be undone.');
        await press('erp-rehearsal-mark');
        expect(fetchMock).not.toHaveBeenCalled();
        expect(screen.getByText(/It stays a rehearsal workspace for good/)).toBeTruthy();
        fetchMock.mockReturnValueOnce(respond(201, { rehearsal: true, replayed: false }));
        await press('erp-rehearsal-ask-confirm');
        expect(sent()).toEqual({ url: '/api/t/acme/erp/rehearsal', body: {} });
        expect(mockToast.success).toHaveBeenCalledWith('This is now a rehearsal workspace');
        expect(mockMutate).toHaveBeenCalled();
    });

    it('says who may mark it where this person may not', () => {
        renderList({ rehearsal: REAL, books: [] });
        expect(byId('erp-rehearsal-mark')).toBeNull();
        expect(words('erp-rehearsal')).toContain('The workspace’s owner can mark it');
    });

    it('sends the company’s own workspace elsewhere for its trial month and offers none here', () => {
        renderList({ rehearsal: REAL });
        expect(words('erp-rehearsal')).toContain('Trial months are worked in a separate workspace');
        expect(words('erp-rehearsal')).toContain('download its certificate there and add it here');
        expect(byId('erp-parallel-new')).toBeNull();
        expect(byId('erp-rehearsal-mark')).toBeNull();
    });
});

describe('the trial months', () => {
    it('starts one under the same command until something is changed, and opens it', async () => {
        renderList({ runs: [run()] });
        expect(screen.getByText('In progress')).toBeTruthy();
        await press('erp-parallel-new');
        // October is already compared, so it is not offered again.
        expect(within(screen.getByTestId('erp-parallel-open-month')).queryByText('2026-10')).toBeNull();
        choose('erp-parallel-open-month', '2026-11');
        type('erp-parallel-open-former', 'Old Ledger');
        fetchMock.mockReturnValueOnce(Promise.reject(new TypeError('offline'))).mockReturnValueOnce(refuse('ERP_PARALLEL_RUN_EXISTS')).mockReturnValueOnce(respond(201, { id: 'run99999' }));
        await press('erp-parallel-open-confirm');
        expect(words('erp-parallel-open-error')).toMatch(/No answer arrived/);
        await press('erp-parallel-open-confirm');
        expect(words('erp-parallel-open-error')).toMatch(/already a trial month in progress/);
        type('erp-parallel-open-former', 'Old Ledger 2');
        await press('erp-parallel-open-confirm');
        expect(sent(0)).toMatchObject({ url: '/api/t/acme/erp/books/b1/parallel-runs', body: { periodCode: '2026-11', formerSystemLabel: 'Old Ledger' } });
        expect(sent(1).body).toEqual(sent(0).body);
        expect(sent(2).body.commandId).not.toBe(sent(0).body.commandId);
        expect(mockPush).toHaveBeenCalledWith('/t/acme/erp/parallel/run99999');
    });

    it('offers nothing to somebody who only reads, nor in an archived book', () => {
        renderList({ may: false }).unmount();
        expect(byId('erp-parallel-new')).toBeNull();
        renderList({ books: [{ ...BOOK, archived: true }] });
        expect(byId('erp-parallel-new')).toBeNull();
        expect(words('erp-parallel-notice')).toContain('This book is archived');
    });
});

describe('the certificates', () => {
    const scope = ['SALES', 'PURCHASES', 'TRIAL_BALANCE', 'BANK', 'CLOSE'];
    const file = {
        certificate: {
            contract: PARALLEL_CERTIFICATE_CONTRACT, runId: 'run12345', periodCode: '2026-10', taxpayerDigest: HASH, scope, notInScope: PARALLEL_CHECK_KINDS.filter((k) => !scope.includes(k)),
            checks: scope.map((checkKind) => ({ checkKind, revision: 1, checkResult: 'MATCHES', linesCompared: 3, contentHash: HASH, causes: {} })),
            closeRevision: 1, closeFrozenHash: HASH, approvedAlone: false, signedAt: '2026-11-05T10:00:00.000Z',
        },
        certificateHash: HASH, seal: HASH,
    };

    it('are taken in the company’s workspace, from the file as it was downloaded', async () => {
        renderList({ rehearsal: REAL, view: 'certificates' });
        await press('erp-parallel-take');
        type('erp-parallel-take-content', '{"something":"else"}');
        expect(screen.getByText(/not a trial month’s certificate/)).toBeTruthy();
        expect(disabled('erp-parallel-take-form-confirm')).toBe(true);
        type('erp-parallel-take-content', JSON.stringify(file, null, 2));
        expect(words('erp-parallel-take-preview')).toContain('Trial month 2026-10');
        fetchMock.mockReturnValueOnce(refuse('ERP_PARALLEL_OTHER_COMPANY')).mockReturnValueOnce(respond(200, { replayed: true }));
        await press('erp-parallel-take-form-confirm');
        expect(words('erp-parallel-take-form-error')).toMatch(/for another company/);
        await press('erp-parallel-take-form-confirm');
        expect(sent()).toEqual({ url: '/api/t/acme/erp/books/b1/parallel-certificates', body: JSON.parse(JSON.stringify(file)) });
        expect(mockToast.success).toHaveBeenCalledWith('This certificate was already added');
    });

    it('are not taken in a rehearsal, which says where they go', () => {
        renderList({ view: 'certificates' });
        expect(byId('erp-parallel-take')).toBeNull();
        expect(screen.getByText(/Certificates are added in the company’s real workspace/)).toBeTruthy();
    });

    it('say what they cover and that one person signed', () => {
        const row = { certificateId: 'k1', runId: 'run12345', periodCode: '2026-10', scope: ['SALES', 'BANK'], approvedAlone: true, signedAt: '2026-11-05T10:00:00.000Z', takenAt: '2026-11-06T10:00:00.000Z' } as unknown as CertificateRow;
        renderList({ rehearsal: REAL, view: 'certificates', certificates: [row] });
        expect(screen.getByText('Sales, Bank balances')).toBeTruthy();
        expect(screen.getByText('Approved by one person')).toBeTruthy();
    });
});

describe('the exercises', () => {
    it('list every one that is asked for, with where each stands', () => {
        renderList({
            view: 'exercises', standing: standing({ RESTORE: { drillId: 'd1' } }),
            drills: [drill({ reviewOutcome: 'CONFIRMED', canReview: false }), drill({ id: 'd2', drillKind: 'ROLLBACK', drillOutcome: 'FAILED' }), drill({ id: 'd3', drillKind: 'CAPACITY' }), drill({ id: 'd4', drillKind: 'CORRECTION', reviewOutcome: 'REFUSED', canReview: false })],
        });
        const table = document.getElementById('erp-exercises-table') as HTMLElement;
        for (const state of ['Done and confirmed', 'Went wrong', 'Waits for review', 'Not accepted']) expect(within(table).getAllByText(state).length).toBeGreaterThan(0);
        expect(within(table).getAllByText('Not done')).toHaveLength(ERP_DRILL_KINDS.length - 4);
        expect(within(table).getAllByText('If ERP will prepare filings')).toHaveLength(5);
    });

    it('are recorded with every count, under one command while nothing changes', async () => {
        renderList({ view: 'exercises' });
        await press('erp-exercise-new');
        choose('erp-exercise-kind', 'SECOND_WRITER');
        choose('erp-exercise-outcome', 'PASSED');
        for (const [end, time] of [['start', '09:00'], ['finish', '08:00']]) {
            choose(`erp-exercise-${end}-day`, '2026-11-02');
            type(`erp-exercise-${end}-time`, time);
        }
        type('erp-exercise-SECOND_WRITES_TRIED', '5');
        type('erp-exercise-document', 'DRILL-2');
        expect(screen.getByText('It must finish after it starts.')).toBeTruthy();
        type('erp-exercise-finish-time', '10:00');
        expect(disabled('erp-exercise-form-confirm')).toBe(true);
        type('erp-exercise-SECOND_WRITES_REFUSED', '5');
        fetchMock.mockReturnValueOnce(Promise.reject(new TypeError('offline'))).mockReturnValueOnce(respond(200, { id: 'd9' }));
        await press('erp-exercise-form-confirm');
        expect(words('erp-exercise-form-error')).toMatch(/No answer arrived/);
        await press('erp-exercise-form-confirm');
        expect(sent()).toMatchObject({
            url: '/api/t/acme/erp/books/b1/drills',
            body: { drillKind: 'SECOND_WRITER', outcome: 'PASSED', startedAt: new Date('2026-11-02T09:00:00').toISOString(), measures: { SECOND_WRITES_TRIED: 5, SECOND_WRITES_REFUSED: 5 }, evidenceReference: 'DRILL-2' },
        });
        expect(sent(1).body).toEqual(sent(0).body);
        expect(mockToast.success).toHaveBeenCalledWith('Exercise recorded');
    });

    it('are reviewed at the version on screen, and a changed one is read again', async () => {
        renderList({ view: 'exercises', drills: [drill()] });
        await click(screen.getByRole('button', { name: 'Review Bring back a backup' }));
        expect(screen.getByText('It is recorded as having gone well.')).toBeTruthy();
        choose('erp-exercise-decision', 'REFUSED');
        fetchMock.mockReturnValueOnce(refuse('ERP_STALE_VERSION'));
        await press('erp-exercise-review-confirm');
        expect(sent()).toEqual({ url: '/api/t/acme/erp/drills/d1/review', body: { decision: 'REFUSED', expectedVersion: 1 } });
        expect(mockToast.error).toHaveBeenCalledWith(expect.stringMatching(/changed since it was read/));
        expect(byId('erp-exercise-review')).toBeNull();
        expect(mockMutate).toHaveBeenCalled();
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('tell the person who recorded one that somebody else reviews it', async () => {
        renderList({ view: 'exercises', drills: [drill({ recordedByUserId: 'u-me', canReview: false, needsAnother: true })] });
        expect(screen.queryByRole('button', { name: /^Review/ })).toBeNull();
        await click(within(document.getElementById('erp-exercises-table') as HTMLElement).getByText('Bring back a backup'));
        const card = screen.getByTestId('erp-exercise-d1');
        expect(card.textContent).toContain('You recorded this, so somebody else reviews it.');
        expect(card.textContent).toContain('Minutes it took');
        expect(card.textContent).toContain('42');
    });
});

describe('one trial month', () => {
    it('says what is still missing before it can be signed, in words', () => {
        renderRun();
        expect(words('erp-parallel-run-waits')).toContain('Still to compare: Purchases, First pay run, Bank balances.');
        expect(words('erp-parallel-run-waits')).toContain('Differences with no cause yet: Sales.');
        expect(words('erp-parallel-run-waits')).toContain('The month must be closed and locked in ERP.');
        expect(words('erp-parallel-run-compared')).toContain('1 of 4');
        expect(byId('erp-parallel-run-signOff')).toBeNull();
        expect(byId('erp-parallel-run-download')).toBeNull();
    });

    it('compares a month with no purchases only once a person says there were none', async () => {
        renderRun();
        await click(within(screen.getByTestId('erp-parallel-check-PURCHASES')).getByRole('button', { name: 'Enter figures: Purchases' }));
        type('erp-parallel-check-document', 'EMPTY-JOURNAL');
        expect(byId('erp-parallel-check-none')).toBeNull();
        await press('erp-parallel-check-zeros');
        expect(disabled('erp-parallel-check-form-confirm')).toBe(true);
        await press('erp-parallel-check-none');
        fetchMock.mockReturnValueOnce(respond(201, { variances: [] }));
        await press('erp-parallel-check-form-confirm');
        expect(sent().body).toMatchObject({ checkKind: 'PURCHASES', statedNone: true, evidenceReference: 'EMPTY-JOURNAL' });
    });

    it('asks for every figure and reads a blank as a blank, never as a zero', async () => {
        renderRun();
        await click(within(screen.getByTestId('erp-parallel-check-PURCHASES')).getByRole('button', { name: 'Enter figures: Purchases' }));
        for (const code of parallelLineCodes('PURCHASES')) expect(byId(`erp-parallel-line-${code}`)).not.toBeNull();
        type('erp-parallel-line-BILL.COUNT', '2');
        type('erp-parallel-line-BILL.NET', '100.555');
        expect(screen.getByText(/Write an amount with up to two decimals/)).toBeTruthy();
        type('erp-parallel-line-BILL.NET', '100.50');
        type('erp-parallel-check-document', 'REPORT-10');
        expect(disabled('erp-parallel-check-form-confirm')).toBe(true);
        await press('erp-parallel-check-zeros');
        fetchMock.mockReturnValueOnce(refuse('ERP_PARALLEL_ERP_NOT_READY', { waits: 'VAT_NOT_APPROVED' })).mockReturnValueOnce(respond(201, { variances: [] }));
        await press('erp-parallel-check-form-confirm');
        expect(words('erp-parallel-check-form-error')).toContain('VAT return is not approved in ERP yet');
        await press('erp-parallel-check-form-confirm');
        expect(sent()).toEqual({
            url: '/api/t/acme/erp/parallel-runs/run12345/checks',
            body: {
                checkKind: 'PURCHASES', evidenceReference: 'REPORT-10',
                former: [{ lineCode: 'BILL.COUNT', figure: '2' }, { lineCode: 'BILL.NET', figure: '100.50' }, { lineCode: 'BILL.VAT', figure: '0' }, { lineCode: 'BILL.GROSS', figure: '0' }],
            },
        });
        expect(mockRefresh).toHaveBeenCalled();
    });

    it('makes the second pay comparison about the pay run that is chosen, the month’s own first', async () => {
        const payRuns = [{ id: 'pr-nov', runNumber: 9, periodCode: '2026-11' }, { id: 'pr-oct', runNumber: 8, periodCode: run().periodCode }];
        const may = { ...MAY_ALL, record: ['PAYROLL', 'PAYROLL_SECOND'] };
        renderRun({ scope: ['PAYROLL', 'PAYROLL_SECOND'], can: may, payRuns } as unknown as Partial<ParallelRunWire>);
        await click(within(screen.getByTestId('erp-parallel-check-PAYROLL')).getByRole('button', { name: /^Enter figures/ }));
        expect(screen.queryByTestId('erp-parallel-check-pay-run')).toBeNull();
        await click(screen.getByRole('button', { name: 'Cancel' }));
        await click(within(screen.getByTestId('erp-parallel-check-PAYROLL_SECOND')).getByRole('button', { name: /^Enter figures/ }));
        const field = screen.getByTestId('erp-parallel-check-pay-run') as HTMLSelectElement;
        expect(field.value).toBe('pr-oct');
        expect(field.textContent).toContain('Pay run 9, 2026-11');
        choose('erp-parallel-check-pay-run', 'pr-nov');
        await press('erp-parallel-check-zeros');
        type('erp-parallel-check-document', 'REPORT-11');
        fetchMock.mockReturnValueOnce(respond(201, { variances: [] }));
        await press('erp-parallel-check-form-confirm');
        expect(sent().body).toMatchObject({ checkKind: 'PAYROLL_SECOND', payRunId: 'pr-nov' });
    });

    it('takes account balances pasted from a sheet and names an account ERP cannot have', async () => {
        renderRun();
        await click(screen.getByRole('button', { name: 'Enter figures: Bank balances' }));
        type('erp-parallel-check-document', 'REPORT-11');
        type('erp-parallel-check-accounts', 'bank account 1;100.00');
        expect(disabled('erp-parallel-check-form-confirm')).toBe(true);
        expect(screen.getByText(/ERP has no such accounts in this book: bank account 1/)).toBeTruthy();
        type('erp-parallel-check-accounts', '503\t1500,25\n504;-20');
        fetchMock.mockReturnValueOnce(respond(201, { variances: [] }));
        await press('erp-parallel-check-form-confirm');
        expect(sent().body.former).toEqual([{ lineCode: '503', figure: '1500.25' }, { lineCode: '504', figure: '-20' }]);
    });

    it('shows both sides of a comparison, and no amount of pay anywhere', async () => {
        const pay = check({ id: 'c2', checkKind: 'PAYROLL', formerFiguresJson: { linesCompared: 8 }, erpFiguresJson: { linesCompared: 8 }, variances: [variance({ id: 'v2', lineCode: 'NET_PAY', formerAmount: null, erpAmount: null, differenceAmount: null })] } as Partial<ParallelCheckWire>);
        renderRun({ checks: [check(), pay] });
        const card = screen.getByTestId('erp-parallel-check-PAYROLL');
        expect(card.textContent).toContain('Pay figures are compared but not kept here.');
        expect(within(card).queryByRole('button', { name: 'Figures: First pay run' })).toBeNull();
        await act(async () => void fireEvent.click(screen.getByRole('tab', { name: /Differences/ })));
        const row = within(document.getElementById('erp-parallel-differences-table') as HTMLElement).getByText('Net pay').closest('tr') as HTMLElement;
        expect(within(row).getAllByText('Not kept')).toHaveLength(3);
        expect(row.textContent).not.toMatch(/0\.00|€/);
        await click(within(row).getByRole('button', { name: 'Explain Net pay' }));
        // One cent cannot be claimed where the amount is not known.
        expect(within(screen.getByTestId('erp-parallel-explain-cause')).queryByText('Rounding')).toBeNull();
    });

    it('says which comparisons somebody without the right to pay may not make', () => {
        renderRun({ can: { ...MAY_ALL, record: ['SALES', 'PURCHASES'], explain: ['SALES', 'PURCHASES'] } });
        expect(words('erp-parallel-run-withheld')).toContain('First pay run, Bank balances');
        expect(screen.queryByRole('button', { name: 'Enter figures: First pay run' })).toBeNull();
    });

    it('explains a difference at the version on screen, and reads the month again when it moved', async () => {
        renderRun();
        await act(async () => void fireEvent.click(screen.getByRole('tab', { name: /Differences/ })));
        await click(screen.getByRole('button', { name: 'Explain Invoices, amount without VAT' }));
        choose('erp-parallel-explain-cause', 'ROUNDING');
        type('erp-parallel-explain-document', 'MEMO-3');
        fetchMock.mockReturnValueOnce(refuse('ERP_STALE_VERSION'));
        await press('erp-parallel-explain-confirm');
        expect(sent()).toEqual({ url: '/api/t/acme/erp/parallel-runs/run12345/variances/v1/explain', body: { causeCode: 'ROUNDING', evidenceReference: 'MEMO-3', expectedVersion: 3 } });
        expect(mockToast.error).toHaveBeenCalledWith(expect.stringMatching(/repeat your step/));
        expect(mockRefresh).toHaveBeenCalled();
        expect(byId('erp-parallel-explain')).toBeNull();
    });

    it('is signed at the version on screen, saying so when one person did both', async () => {
        renderRun({ ...READY, signsAlone: true, can: { ...MAY_ALL, signOff: true } });
        expect(words('erp-parallel-run-ready')).toContain('The month can be signed off.');
        await press('erp-parallel-run-signOff');
        expect(byId('erp-parallel-signoff-alone')).not.toBeNull();
        fetchMock.mockReturnValueOnce(refuse('ERP_PARALLEL_CHECK_STALE', { checkKinds: ['SALES'] })).mockReturnValueOnce(respond(200, { id: 'run12345' }));
        await press('erp-parallel-signoff-confirm');
        expect(words('erp-parallel-signoff-error')).toContain('This is about: Sales.');
        await press('erp-parallel-signoff-confirm');
        expect(sent()).toEqual({ url: '/api/t/acme/erp/parallel-runs/run12345/sign-off', body: { expectedVersion: 4 } });
        expect(mockToast.success).toHaveBeenCalledWith('Trial month signed off');
    });

    it('waits for somebody else when this person worked on it', () => {
        renderRun({ ...READY, needsAnother: true });
        expect(words('erp-parallel-run-waits')).toContain('You worked on this month, so somebody else signs it off.');
        expect(byId('erp-parallel-run-signOff')).toBeNull();
    });

    it('is stopped for a cause that is on the list', async () => {
        renderRun();
        await press('erp-parallel-run-abandon');
        expect(disabled('erp-parallel-abandon-confirm')).toBe(true);
        choose('erp-parallel-abandon-why', 'WRONG_MONTH');
        fetchMock.mockReturnValueOnce(respond(200, { id: 'run12345' }));
        await press('erp-parallel-abandon-confirm');
        expect(sent()).toEqual({ url: '/api/t/acme/erp/parallel-runs/run12345/abandon', body: { expectedVersion: 4, abandonCode: 'WRONG_MONTH' } });
    });

    it('gives its certificate once signed, and says why when it cannot', async () => {
        renderRun({ ...READY, can: READS_ONLY }, { runStatus: 'SIGNED_OFF', signedOffAt: '2026-11-05T10:00:00.000Z', signedOffByUserId: 'u-ana', approvedAlone: true });
        expect(words('erp-parallel-run-signed')).toContain('Signed off by Ana Ivanova');
        expect(words('erp-parallel-run-signed')).toContain('One person prepared and signed it.');
        fetchMock.mockReturnValueOnce(refuse('ERP_PARALLEL_NOT_SIGNED_OFF')).mockReturnValueOnce(Promise.resolve({ ok: true, status: 200, blob: () => Promise.resolve(new Blob(['{}'])) } as Response));
        const [create, revoke] = [URL.createObjectURL, URL.revokeObjectURL];
        URL.createObjectURL = jest.fn(() => 'blob:x');
        URL.revokeObjectURL = jest.fn();
        await press('erp-parallel-run-download');
        expect(words('erp-parallel-run-failure')).toContain('once the month is signed off');
        await press('erp-parallel-run-download');
        expect(fetchMock).toHaveBeenLastCalledWith('/api/t/acme/erp/parallel-runs/run12345/certificate');
        expect(mockToast.success).toHaveBeenCalledWith('Certificate downloaded');
        Object.assign(URL, { createObjectURL: create, revokeObjectURL: revoke });
    });

    it('offers no act in an archived book', () => {
        renderRun({ ...READY, can: { ...MAY_ALL, signOff: true } }, {}, true);
        for (const act of ['signOff', 'abandon']) expect(byId(`erp-parallel-run-${act}`)).toBeNull();
        expect(screen.queryByRole('button', { name: /Enter figures|Compare again/ })).toBeNull();
    });
});

describe('in Bulgarian', () => {
    it('both pages have every word they show', () => {
        mockLocale = 'bg';
        const list = renderList({ view: 'exercises', drills: [drill()] });
        expect(list.container.textContent).toContain('Не е направено');
        expect(document.body.textContent).not.toContain('MISSING');
        list.unmount();
        const month = renderRun({ checks: [check(), check({ id: 'c3', checkKind: 'BANK' })] });
        expect(month.container.textContent).toContain('Пробен месец 2026-10');
        expect(document.body.textContent).not.toContain('MISSING');
    });
});
