/**
 * The move to ERP on screen (Inflect Business P27).
 *
 *   1. A move is planned by whoever may, once: the same input sent again is the
 *      same command. Who may not is told why.
 *   2. Something without a confirmed outcome is never shown as done, and what
 *      only people outside ERP decide is never shown as met.
 *   3. ERP is released only after every check passed. A number another document
 *      took is not offered to the lost one.
 *   4. A move offers one next step and only the acts the server offers. Each
 *      asks first, names the version on screen, and is never retried alone.
 */
import * as React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';

/** Keys the pages asked for and `en.json` does not hold. */
const mockHoles = new Set<string>();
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
            if (typeof v !== 'string') {
                mockHoles.add(`${ns}.${key}`);
                return key;
            }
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
    usePathname: () => '/t/acme/erp/cutover',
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
        options?: Array<{ value: string; label: string }>;
        selected: { value: string } | null;
        setSelected: (o: { value: string; label: string } | null) => void;
    }) => (
        <select data-testid={id} value={selected?.value ?? '__none'} onChange={(e) => setSelected(options?.find((o) => o.value === e.target.value) ?? null)}>
            <option value="__none">—</option>
            {(options ?? []).map((o) => (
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
    UserCombobox: ({ id, onChange }: { id: string; onChange: (userId: string | null) => void }) => <input data-testid={id} onChange={(e) => onChange(e.target.value || null)} />,
    useTenantMembers: () => ({ data: [{ id: 'u-ana', name: 'Ana Ivanova', email: 'ana@example.test' }] }),
}));

/** The banner is a server component. */
const mockGetTenantCtx = jest.fn();
const mockReadStanding = jest.fn();
jest.mock('@/app-layer/context', () => ({ getTenantCtx: (...args: unknown[]) => mockGetTenantCtx(...args) }));
jest.mock('@/app-layer/usecases/erp/standing', () => ({ readErpStanding: (...args: unknown[]) => mockReadStanding(...args) }));
jest.mock('@/app-layer/usecases/erp/policy', () => ({ holdsErpKey: (ctx: { mayView?: boolean }) => ctx.mayView === true }));
jest.mock('@/lib/observability/logger', () => ({ logger: { warn: jest.fn(), info: jest.fn(), error: jest.fn(), debug: jest.fn() } }));
jest.mock('next-intl/server', () => ({ getTranslations: async (ns: string) => jest.requireMock('next-intl').useTranslations(ns) }));

import { CutoverClient } from '@/app/t/[tenantSlug]/(app)/erp/cutover/CutoverClient';
import { CutoverDetailClient } from '@/app/t/[tenantSlug]/(app)/erp/cutover/[cutoverId]/CutoverDetailClient';
import { ErpStandingBanner } from '@/app/t/[tenantSlug]/(app)/erp/_shared/ErpStandingBanner';
import { ERP_AREAS } from '@/lib/erp/cutover/areas';
import {
    authorityPath, cutoversPath, lostEffectPath, lostEffectsPath, releaseGatePath, RESTORE_HOLD_PATH, unsettledPath, type CutoverItem, type CutoverListWire, type CutoverWire,
    type LostDocumentWire, type LostEffectRow, type RestoreWire, type SettleChoicesWire, type UnsettledRow,
} from '@/lib/erp/cutover/cutover-ui';
import { evaluateErpReleaseGate, type ErpReleaseFacts } from '@/lib/erp/release-gate';
import { ERP_RESTORE_CHECK_KINDS } from '@/lib/erp/restore-hold';

const API = '/api/t/acme';
const BOOKS = [{ id: 'b1', code: 'MAIN', entityLabel: 'Acme Ltd', archived: false }];

function respond(status: number, body: unknown) {
    return Promise.resolve({ ok: status < 400, status, json: () => Promise.resolve(body), text: () => Promise.resolve(JSON.stringify(body)) } as Response);
}
const refuse = (reason: string, extra: Record<string, unknown> = {}) =>
    respond(409, { error: { code: 'CONFLICT', message: 'Refused by the server.', details: { reason, ...extra } } });

let fetchMock: jest.Mock;
beforeEach(() => {
    mockSwrStore.clear();
    mockHoles.clear();
    for (const mock of [mockPush, mockRefresh, mockMutate, mockToast.error, mockToast.success, mockToast.warning, mockGetTenantCtx, mockReadStanding]) mock.mockClear();
    fetchMock = jest.fn();
    global.fetch = fetchMock as unknown as typeof fetch;
});
/** A key with no sentence would reach the screen as a code. */
afterEach(() => expect([...mockHoles]).toEqual([]));

function sent(call = 0): { url: string; body: Record<string, unknown> } {
    const [url, init] = fetchMock.mock.calls[call] as [string, RequestInit];
    return { url, body: JSON.parse(String(init.body)) as Record<string, unknown> };
}
const byId = (id: string) => document.getElementById(id);
const isOff = (id: string) => (byId(id) as HTMLButtonElement).disabled;
async function press(id: string) {
    const button = byId(id);
    if (!button) throw new Error(`No #${id} on the page`);
    await act(async () => void fireEvent.click(button));
}
const pressNamed = (name: string) => act(async () => void fireEvent.click(screen.getByRole('button', { name })));
const choose = (id: string, value: string) => fireEvent.change(screen.getByTestId(id), { target: { value } });
const type = (id: string, value: string) => fireEvent.change(byId(id) as HTMLInputElement, { target: { value } });
const tab = (name: RegExp) => act(async () => void fireEvent.click(screen.getByRole('tab', { name })));

// ─── The list page ────────────────────────────────────────────────────────

const NOT_HELD = { held: false, hold: null, can: { settle: false, release: false } } as RestoreWire;
const checks = (over: Partial<Record<string, string[]>> = {}) => ERP_RESTORE_CHECK_KINDS.map((kind) => ({ kind, passed: !over[kind], codes: over[kind] ?? [] }));
function held(lastChecks: ReturnType<typeof checks> | null = null, can = { settle: true, release: true }): RestoreWire {
    return {
        held: true, can,
        hold: {
            id: 'h1', version: 4, checksPassed: lastChecks?.every((c) => c.passed) ?? false, withheld: { effects: 0, checksFailed: 0 },
            heldAt: '2026-06-10T08:00:00.000Z', restoredFromAt: '2026-06-09T22:00:00.000Z', manifest: {}, lastCheckedAt: lastChecks ? '2026-06-10T09:00:00.000Z' : null, lastChecks, releasedAt: null,
        },
    } as unknown as RestoreWire;
}
function moves(over: Record<string, unknown> = {}): CutoverListWire {
    return {
        cutovers: [{
            id: 'c1', bookId: 'b1', cutoverNo: 2, cutoverDay: '2026-06-01', cutoverStatus: 'PLANNED', formerSystemLabel: 'Ajur', withCrm: false, endedCode: null, createdByUserId: 'u-ana',
            areas: [{ domain: 'SALES' }],
        }],
        nextCursor: null,
        areas: ERP_AREAS.map((area) => ({ area, state: area === 'PAYMENTS' ? 'NATIVE' : area === 'SALES' ? 'PLANNED' : null, nativeFrom: area === 'PAYMENTS' ? '2026-05-01' : null, cutoverId: null })),
        freeAreas: ['FILINGS', 'PAYROLL', 'STOCK'], can: { plan: true }, ...over,
    } as unknown as CutoverListWire;
}
function renderList(view: string | null, { list = moves(), restore = NOT_HELD }: { list?: CutoverListWire; restore?: RestoreWire } = {}) {
    mockSwrStore.set(cutoversPath('b1'), list);
    return render(<CutoverClient books={BOOKS} initialBookId="b1" initialView={view} serverFilters={{ book: 'b1' }} cutovers={list} restore={restore} userId="u-me" />);
}

describe('who writes what, and the moves', () => {
    it('says for each area whether ERP writes it, since when, and lists the moves', async () => {
        renderList(null);
        expect(screen.getByTestId('erp-cutover-area-PAYMENTS').textContent).toMatch(/In ERP.*Since/);
        expect(screen.getByTestId('erp-cutover-area-SALES').textContent).toMatch(/Still in the former system.*A move is planned/);
        expect(screen.getByTestId('erp-cutover-area-STOCK').textContent).not.toMatch(/In ERP|planned/);
        expect(byId('erp-cutover-to-migration')?.getAttribute('href')).toBe('/t/acme/erp/migration?book=b1');
        expect(byId('erp-cutover-to-parallel')?.getAttribute('href')).toBe('/t/acme/erp/parallel?book=b1');
        expect(byId('erp-cutover-view-restore')).toBeNull();
        await act(async () => void fireEvent.click(screen.getAllByText('Move 2')[0]));
        expect(mockPush).toHaveBeenCalledWith('/t/acme/erp/cutover/c1');
    });

    it('names what is written on the wrong side', () => {
        mockSwrStore.set(authorityPath('b1'), { mismatches: [{ code: 'ROUTE_STILL_EXTERNAL', area: 'SALES', count: 3 }] });
        renderList(null);
        expect(document.querySelectorAll('[data-testid^="erp-cutover-mismatch-"]')).toHaveLength(1);
    });

    it.each([
        [{ can: { plan: false } }, 'Somebody who manages the books plans a move'],
        [{ can: { plan: false }, freeAreas: [] }, 'Every area of this book is in ERP or already in a move'],
    ])('says why no move is offered', (over, why) => {
        renderList(null, { list: moves(over) });
        expect(byId('erp-cutover-new')).toBeNull();
        expect(byId('erp-cutover-why-not')?.textContent).toContain(why);
    });

    it('sends the same plan again under the same command after no answer, and a changed one as a new command', async () => {
        fetchMock.mockReturnValueOnce(Promise.reject(new TypeError('offline'))).mockReturnValueOnce(refuse('ERP_CUTOVER_AREA_TAKEN')).mockReturnValueOnce(respond(201, { cutover: { id: 'c9' } }));
        renderList(null);
        await press('erp-cutover-new');
        expect(byId('erp-cutover-plan-SALES')).toBeNull();
        choose('erp-cutover-plan-day', '2026-07-15');
        await press('erp-cutover-plan-PAYROLL');
        expect(byId('erp-cutover-plan-month')).not.toBeNull();
        expect(isOff('erp-cutover-plan-confirm')).toBe(true);
        choose('erp-cutover-plan-day', '2026-07-01');
        mockMutate.mockClear();
        type('erp-cutover-plan-former', ' Ajur ');
        await press('erp-cutover-plan-confirm');
        expect(byId('erp-cutover-plan-error')?.textContent).toMatch(/No answer arrived/);
        await press('erp-cutover-plan-confirm');
        expect(sent(0).url).toBe(`${API}/erp/books/b1/cutovers`);
        expect(sent(0).body).toEqual({ cutoverDay: '2026-07-01', areas: ['PAYROLL'], formerSystemLabel: 'Ajur', withCrm: false, setupKind: 'FULL', commandId: expect.any(String) });
        expect(sent(1).body).toEqual(sent(0).body);
        await press('erp-cutover-plan-STOCK');
        await press('erp-cutover-plan-confirm');
        // The area somebody took meanwhile is read again: the moves, and who writes what.
        expect(mockMutate).toHaveBeenCalledTimes(4);
        expect(sent(2).body.areas).toEqual(['PAYROLL', 'STOCK']);
        expect(sent(2).body.commandId).not.toBe(sent(0).body.commandId);
        expect(mockPush).toHaveBeenCalledWith('/t/acme/erp/cutover/c9');
    });

    it('plans the shorter checklist for sales and filings alone, and asks nothing about a former program or CRM', async () => {
        fetchMock.mockReturnValueOnce(respond(201, { cutover: { id: 'c9' } }));
        renderList(null, { list: moves({ freeAreas: ['SALES', 'FILINGS', 'PAYROLL'] }) });
        await press('erp-cutover-new');
        type('erp-cutover-plan-former', 'Ajur');
        await press('erp-cutover-plan-crm');
        await press('erp-cutover-plan-PAYROLL');
        await press('erp-cutover-plan-BY_HAND');
        for (const gone of ['PAYROLL', 'former', 'crm']) expect(byId(`erp-cutover-plan-${gone}`)).toBeNull();
        choose('erp-cutover-plan-day', '2026-07-15');
        expect(isOff('erp-cutover-plan-confirm')).toBe(true);
        await press('erp-cutover-plan-FILINGS');
        await press('erp-cutover-plan-confirm');
        expect(sent(0).body).toEqual({ cutoverDay: '2026-07-15', areas: ['FILINGS'], formerSystemLabel: null, withCrm: false, setupKind: 'BY_HAND', commandId: expect.any(String) });
    });

    it('does not offer the shorter checklist where neither of its areas is free', async () => {
        renderList(null, { list: moves({ freeAreas: ['PAYMENTS', 'STOCK'] }) });
        await press('erp-cutover-new');
        expect(byId('erp-cutover-plan-BY_HAND')).toBeNull();
    });
});

describe('what nobody has confirmed', () => {
    const effect = (over: Partial<UnsettledRow>): UnsettledRow => ({
        kind: 'PAYMENT_DISPATCH', id: 'd1', bookId: 'b1', state: 'UNKNOWN', since: '2026-06-02T08:00:00.000Z', dueOn: '2026-06-05', overdue: true, ownerUserId: 'u-ana', subjectId: 'batch-1', access: 'TREASURY', ...over,
    });

    it('opens the page where each is settled, and says what is not shown', async () => {
        mockSwrStore.set(unsettledPath('b1'), {
            effects: [effect({}), effect({ kind: 'EXTERNAL_INVOICE', id: 'x1', ownerUserId: null, dueOn: null, overdue: false })], truncated: true, withheld: { count: 2, overdue: 1 },
        });
        renderList('unconfirmed');
        expect(screen.getAllByText('Overdue')).toHaveLength(1);
        expect(screen.getAllByText('Ana Ivanova').length).toBeGreaterThan(0);
        expect(screen.getAllByText('Nobody yet').length).toBeGreaterThan(0);
        for (const id of ['erp-cutover-withheld', 'erp-cutover-unconfirmed-more', 'erp-cutover-unconfirmed-rule']) expect(byId(id)).not.toBeNull();
        expect(byId('erp-cutover-unconfirmed-x1')).toBeNull();
        await press('erp-cutover-unconfirmed-d1');
        expect(mockPush).toHaveBeenCalledWith('/t/acme/erp/payments/batch-1');
    });

    it('never calls the list empty while something is kept from the reader', () => {
        mockSwrStore.set(unsettledPath('b1'), { effects: [], truncated: false, withheld: { count: 1, overdue: 0 } });
        renderList('unconfirmed');
        expect(screen.getByText('Nothing you may see waits for an answer')).toBeTruthy();
        expect(screen.queryByText('Nothing waits for an answer')).toBeNull();
    });
});

describe('readiness', () => {
    const FACTS: ErpReleaseFacts = {
        withCrm: false, cutoverStatus: 'ACTIVE', nativeAreas: 1, areasNotMoved: 0, payrollMoved: false, lockedCloses: 1, reopenedCloses: 0, parallelMonths: 1, payrollComparisons: 0, openVariances: 0,
        duplicateDocuments: 0, duplicateSettlements: 0, duplicateFilings: 0, unsettledEffects: 0, unsettledTruncated: false, openRestoreHolds: 0, restoreDrills: 1, correctionDrills: 1, crmHandoffs: 0, rollbackDrills: 0,
    };
    it('keeps what people outside ERP decide open even when every fact passes', () => {
        const gate = evaluateErpReleaseGate(FACTS);
        expect(gate.factsPass).toBe(true);
        mockSwrStore.set(releaseGatePath('b1'), gate);
        renderList('readiness');
        const sum = byId('erp-cutover-readiness-sum')?.textContent ?? '';
        expect(sum).toMatch(/found nothing missing in its own records/);
        expect(sum).toMatch(/not a release by itself/);
        const outside = screen.getAllByText('Waits for a person');
        expect(outside).toHaveLength(gate.stillOpen.length);
    });
});

// ─── After a restore ──────────────────────────────────────────────────────

const LOST = {
    id: 'e1', bookId: 'b1', kind: 'SALES_DOCUMENT', reference: 'doc-7', sourceReference: 'crm:7', documentNumber: 7, happenedOn: '2026-06-09', state: 'OPEN', settlement: null, settledTargetId: null,
    evidenceReference: null, settledAt: null, version: 3, can: { recover: true, settle: true },
} as LostEffectRow;
const DOC = {
    effect: LOST, named: true, documentKind: 'INVOICE', voidCode: null, grossMinor: 12000, onlyVoidLost: false, taken: null, awaitsPosting: false, mayPost: false,
    sources: [{ id: 's1', sourceKind: 'CRM_INVOICE_REQUEST', sourceRevision: 1, documentDay: '2026-06-09', currency: 'EUR', grossMinor: 12000, fromCrm: true }],
    crmCustomers: [{ crmAccountId: 'acc-1', customerId: 'cus-1', customerNumber: 'C-0001', legalName: 'Beta OOD' }], invoice: null, written: false,
} as unknown as LostDocumentWire;
const TAKEN = { ...DOC, taken: { id: 'other', documentNumber: '0000000007', status: 'ISSUED', version: 5, posted: false } } as unknown as LostDocumentWire;

function renderRestore(restore: RestoreWire, rows: LostEffectRow[] = [LOST], doc: LostDocumentWire = DOC) {
    mockSwrStore.set(lostEffectsPath('h1'), { items: rows, nextCursor: null });
    mockSwrStore.set(lostEffectPath('e1', 'recover-document'), doc);
    return renderList(null, { restore });
}
const openLost = () => act(async () => void fireEvent.click(screen.getAllByText('7')[0]));

describe('ERP on hold after a restore', () => {
    it('comes first, shows no check as passed before one ran, and does not offer the release', async () => {
        renderRestore(held());
        expect(byId('erp-restore-held')).not.toBeNull();
        for (const kind of ERP_RESTORE_CHECK_KINDS) expect(screen.getByTestId(`erp-restore-check-${kind}`).textContent).toContain('Not run');
        expect(isOff('erp-restore-release')).toBe(true);
        fetchMock.mockReturnValue(respond(200, held(checks())));
        await press('erp-restore-run-checks');
        expect(sent()).toEqual({ url: `${API}${RESTORE_HOLD_PATH}/checks`, body: {} });
        expect(mockMutate).toHaveBeenCalled();
    });

    it('says what a check found, and leaves the release to the owner', () => {
        renderRestore(held(checks({ DOCUMENTS: ['LOST_EFFECT_OPEN', 'NUMBER_UNEXPLAINED'] }), { settle: false, release: false }), [{ ...LOST, can: { recover: false, settle: false } }]);
        expect(screen.getByTestId('erp-restore-check-DOCUMENTS').textContent).toMatch(/Needs work/);
        expect(screen.getByTestId('erp-restore-check-PAYMENTS').textContent).toMatch(/Nothing found/);
        for (const id of ['erp-restore-run-checks', 'erp-restore-release', 'erp-restore-new']) expect(byId(id)).toBeNull();
        expect(screen.getByText('Only the workspace owner releases ERP.')).toBeTruthy();
    });

    it('releases once every check passed, naming the hold it read, and says when something still waits', async () => {
        renderRestore(held(checks()));
        fetchMock.mockReturnValueOnce(refuse('ERP_RESTORE_CHECKS_FAILED')).mockReturnValueOnce(respond(200, { republishFailed: 1, republishTruncated: false }));
        await press('erp-restore-release');
        expect(isOff('erp-restore-release-dialog-confirm')).toBe(true);
        type('erp-restore-sign-cash', 'CASH-9');
        expect(isOff('erp-restore-release-dialog-confirm')).toBe(true);
        type('erp-restore-sign-stock', 'NOTES-9');
        await press('erp-restore-release-dialog-confirm');
        expect(sent()).toEqual({ url: `${API}${RESTORE_HOLD_PATH}/release`, body: { expectedVersion: 4, cashSignOff: 'CASH-9', stockSignOff: 'NOTES-9' } });
        expect(byId('erp-restore-release-dialog-error')).not.toBeNull();
        expect(mockMutate).toHaveBeenCalled();
        await press('erp-restore-release-dialog-confirm');
        expect(mockToast.success).toHaveBeenCalled();
        expect(mockToast.warning).toHaveBeenCalled();
    });

    it('settles a lost document outside ERP only with the document that proves it', async () => {
        renderRestore(held());
        await openLost();
        await press('erp-restore-settle-open');
        expect(screen.getByTestId('erp-restore-settle-how').textContent).not.toMatch(/Recorded again/i);
        choose('erp-restore-settle-how', 'SETTLED_OUTSIDE');
        expect(isOff('erp-restore-settle-confirm')).toBe(true);
        type('erp-restore-settle-evidence', 'ACT-12');
        mockMutate.mockClear();
        fetchMock.mockReturnValueOnce(refuse('ERP_LOST_EFFECT_SETTLED')).mockReturnValue(respond(200, {}));
        await press('erp-restore-settle-confirm');
        expect(mockMutate).toHaveBeenCalled();
        await press('erp-restore-settle-confirm');
        expect(sent()).toEqual({ url: `${API}${lostEffectPath('e1', 'settle')}`, body: { settlement: 'SETTLED_OUTSIDE', expectedVersion: 3, evidenceReference: 'ACT-12' } });
    });

    it('offers what was entered again for a lost payment, and never that the payment is made again', async () => {
        const PAID = { ...LOST, kind: 'PAYMENT_BATCH', reference: 'batch-3', sourceReference: 'P-3', documentNumber: null, can: { recover: false, settle: true } } as LostEffectRow;
        mockSwrStore.set(lostEffectPath('e1', 'settle'), {
            items: [{ id: 'item-1', kind: 'OPEN_ITEM', label: 'INV-44', party: 'Seller EOOD', amount: '120.00', currency: 'EUR', day: '2026-06-01' }], truncated: false, withheld: 2,
        } as unknown as SettleChoicesWire);
        renderRestore(held(), [PAID]);
        await act(async () => void fireEvent.click(screen.getAllByText('batch-3')[0]));
        await press('erp-restore-settle-open');
        expect(screen.getByTestId('erp-restore-settle-how').textContent).not.toMatch(/Recorded again/i);
        expect(screen.queryByTestId('erp-restore-settle-target')).toBeNull();
        choose('erp-restore-settle-how', 'SETTLED_OUTSIDE');
        const target = screen.getByTestId('erp-restore-settle-target');
        expect(target.textContent).toMatch(/INV-44 · Seller EOOD · .*120\.00.* · 01 Jun 2026/);
        expect(byId('erp-restore-settle-choices')?.textContent).toMatch(/Salary amounts are left out/);
        type('erp-restore-settle-evidence', 'STMT-7');
        choose('erp-restore-settle-target', 'item-1');
        fetchMock.mockReturnValue(respond(200, {}));
        await press('erp-restore-settle-confirm');
        expect(sent().body).toEqual({ settlement: 'SETTLED_OUTSIDE', expectedVersion: 3, targetId: 'item-1', evidenceReference: 'STMT-7' });
    });

    it('says when there is nothing to choose yet, and settles nothing without a choice', async () => {
        const FILED = { ...LOST, kind: 'DECLARATION', reference: 'decl-3', sourceReference: 'D-3', documentNumber: null, can: { recover: false, settle: true } } as LostEffectRow;
        mockSwrStore.set(lostEffectPath('e1', 'settle'), { items: [], truncated: false, withheld: 0 } as unknown as SettleChoicesWire);
        renderRestore(held(), [FILED]);
        await act(async () => void fireEvent.click(screen.getAllByText('decl-3')[0]));
        await press('erp-restore-settle-open');
        choose('erp-restore-settle-how', 'RECORDED_AGAIN');
        expect(byId('erp-restore-settle-choices')?.textContent).toMatch(/nothing to choose yet/);
        expect(isOff('erp-restore-settle-confirm')).toBe(true);
    });

    it('writes a lost invoice again for the CRM sale it came from', async () => {
        mockSwrStore.set('accounts', {});
        renderRestore(held());
        await openLost();
        await press('erp-restore-again');
        expect(screen.getByTestId('erp-restore-crm-customer').textContent).toContain('Beta OOD');
        expect(byId('erp-restore-missing-source')).toBeNull();
        expect(isOff('erp-restore-again-dialog-confirm')).toBe(true);
    });

    it('says what is missing when the sale itself is not back yet', async () => {
        renderRestore(held(), [LOST], { ...DOC, sources: [] } as LostDocumentWire);
        await openLost();
        await press('erp-restore-again');
        expect(byId('erp-restore-missing-source')).not.toBeNull();
        expect(isOff('erp-restore-again-dialog-confirm')).toBe(true);
    });

    /** The company's accounts and its printed bank account, which a full invoice names. */
    function withBook() {
        const accounts = (code: string, label: string) => ({ items: [{ code, label, statementLine: null, requiredDimensions: [] }] });
        mockSwrStore.set('/erp/books/b1/accounts?kind=POSTING&controlKind=RECEIVABLE', accounts('411', 'Customers'));
        mockSwrStore.set('/erp/books/b1/accounts?kind=POSTING&controlKind=NONE', accounts('703', 'Services'));
        mockSwrStore.set('/erp/books/b1/accounts?kind=POSTING&controlKind=VAT', accounts('4532', 'VAT on sales'));
        mockSwrStore.set('/erp/books/b1', { policies: [{ effectiveFrom: '2026-01-01', vatStatus: 'REGISTERED', status: 'APPROVED' }] });
        mockSwrStore.set('/erp/filings/saft/profile?bookId=b1', { details: { profile: { ibans: ['BG80BNBG96611020345678', 'BG18RZBB91550123456789'] } } });
    }
    async function fillAccounts() {
        choose('erp-restore-receivable', '411');
        choose('erp-restore-revenue', '703');
        choose('erp-restore-vat', '4532');
        fetchMock.mockReturnValue(respond(200, {}));
        await press('erp-restore-again-dialog-confirm');
    }

    it('writes a lost invoice again with the quantity, the unit price and the bank account it printed', async () => {
        withBook();
        renderRestore(held());
        await openLost();
        await press('erp-restore-again');
        choose('erp-restore-crm-customer', 'acc-1');
        type('erp-restore-line-1-label', 'Consulting');
        type('erp-restore-line-1-quantity', '10');
        type('erp-restore-line-1-unit', 'h');
        type('erp-restore-line-1-unitPrice', '10');
        choose('erp-restore-due', '2026-06-23');
        expect(screen.queryByTestId('erp-restore-iban')).toBeNull();
        choose('erp-restore-channel', 'BANK_TRANSFER');
        choose('erp-restore-iban', 'BG18RZBB91550123456789');
        await fillAccounts();
        expect(sent()).toEqual({
            url: `${API}${lostEffectPath('e1', 'recover-document')}`,
            body: {
                expectedVersion: 3,
                document: {
                    kind: 'INVOICE', routedSourceId: 's1', customerId: 'cus-1', crmAccountId: 'acc-1', dueDay: '2026-06-23', paymentChannel: 'BANK_TRANSFER', payToIban: 'BG18RZBB91550123456789',
                    lines: [{ label: 'Consulting', netMinor: 10000, vatRateBp: 2000, quantity: '10', unit: 'h', unitPrice: '10' }],
                },
                posting: { receivableAccount: '411', revenueAccount: '703', vatAccount: '4532' },
            },
        });
    });

    it('asks a lost invoice in another currency for the rate it printed, and sends it back', async () => {
        withBook();
        renderRestore(held(), [LOST], { ...DOC, sources: DOC.sources.map((s) => ({ ...s, currency: 'USD' })) } as LostDocumentWire);
        await openLost();
        await press('erp-restore-again');
        choose('erp-restore-crm-customer', 'acc-1');
        type('erp-restore-line-1-label', 'Consulting');
        type('erp-restore-line-1-quantity', '10');
        type('erp-restore-line-1-unit', 'h');
        type('erp-restore-line-1-unitPrice', '10');
        choose('erp-restore-due', '2026-06-23');
        choose('erp-restore-channel', 'BANK_TRANSFER');
        choose('erp-restore-iban', 'BG18RZBB91550123456789');
        choose('erp-restore-receivable', '411');
        choose('erp-restore-revenue', '703');
        choose('erp-restore-vat', '4532');
        expect(isOff('erp-restore-again-dialog-confirm')).toBe(true);
        expect(screen.queryByTestId('erp-restore-currency')).toBeNull();
        type('erp-restore-eurRate', '1,25');
        choose('erp-restore-eurRateDay', '2026-06-09');
        fetchMock.mockReturnValue(respond(200, {}));
        await press('erp-restore-again-dialog-confirm');
        expect((sent().body as { document: Record<string, unknown> }).document).toMatchObject({ eurRate: '1.25', eurRateDay: '2026-06-09', eurRateSource: 'TYPED' });
    });

    it('takes the amounts alone for an invoice that printed no quantity', async () => {
        withBook();
        renderRestore(held());
        await openLost();
        await press('erp-restore-again');
        choose('erp-restore-crm-customer', 'acc-1');
        choose('erp-restore-line-form', 'PLAIN');
        type('erp-restore-line-label-0', 'Consulting');
        type('erp-restore-line-net-0', '100');
        choose('erp-restore-due', '2026-06-23');
        choose('erp-restore-channel', 'BANK_TRANSFER');
        await fillAccounts();
        const { document } = sent().body as { document: Record<string, unknown> };
        expect(document.lines).toEqual([{ label: 'Consulting', netMinor: 10000, vatRateBp: 2000 }]);
        expect(document).not.toHaveProperty('payToIban');
    });

    it('asks the tax point of an invoice written in ERP, whose sale was lost with it', async () => {
        renderRestore(held(), [LOST], { ...DOC, sources: [], written: true } as LostDocumentWire);
        await openLost();
        await press('erp-restore-again');
        expect(byId('erp-restore-missing-source')).toBeNull();
        expect(screen.queryByTestId('erp-restore-source')).toBeNull();
        expect(screen.getByTestId('erp-restore-tax-point')).toBeTruthy();
        expect(isOff('erp-restore-again-dialog-confirm')).toBe(true);
    });

    it('never offers a number another document took, and cancels that one at its own version', async () => {
        renderRestore(held(), [LOST], TAKEN);
        await openLost();
        expect(byId('erp-restore-taken')?.textContent).toContain('0000000007');
        expect(isOff('erp-restore-again')).toBe(true);
        mockMutate.mockClear();
        fetchMock.mockReturnValueOnce(refuse('ERP_RESTORE_NOT_HELD')).mockReturnValue(respond(200, {}));
        await press('erp-restore-void');
        await press('erp-restore-void-dialog-confirm');
        expect(mockMutate).toHaveBeenCalled();
        await press('erp-restore-void-dialog-confirm');
        expect(sent()).toEqual({ url: `${API}${lostEffectPath('e1', 'void-number')}`, body: { expectedVersion: 5 } });
    });

    it('adds something missing with the number a customer holds', async () => {
        renderRestore(held(), []);
        await press('erp-restore-new');
        choose('erp-restore-record-kind', 'SALES_DOCUMENT');
        if (byId('erp-restore-record-book') || screen.queryByTestId('erp-restore-record-book')) choose('erp-restore-record-book', 'b1');
        choose('erp-restore-record-day', '2026-06-09');
        choose('erp-restore-record-document', 'INVOICE');
        type('erp-restore-record-number', '8');
        type('erp-restore-record-reference', 'doc-8');
        expect(isOff('erp-restore-record-confirm')).toBe(true);
        type('erp-restore-record-source', 'crm:8');
        fetchMock.mockReturnValue(refuse('ERP_STALE_VERSION'));
        await press('erp-restore-record-confirm');
        expect(sent().body).toEqual({ kind: 'SALES_DOCUMENT', bookId: 'b1', reference: 'doc-8', sourceReference: 'crm:8', day: '2026-06-09', documentNumber: 8, documentKind: 'INVOICE' });
        expect(byId('erp-restore-record')).toBeNull();
        expect(mockToast.error).toHaveBeenCalled();
    });

    it('offers a book that only the operator’s list still names, and reads the list again when it is refused', async () => {
        const standing = held();
        const manifestBooks = [{ bookId: 'b1', highestNumber: 12 }, { bookId: 'b-lost', highestNumber: 31 }];
        renderRestore({ ...standing, hold: { ...standing.hold, manifestBooks } } as unknown as RestoreWire, [{ ...LOST, bookId: 'b-lost' }]);
        // The list names the lost book too, not a dash.
        expect(screen.getByText('A book the restore lost (b-lost), last number 31')).toBeTruthy();
        await press('erp-restore-new');
        const offered = [...screen.getByTestId('erp-restore-record-book').querySelectorAll('option')].map((o) => o.value);
        expect(offered.filter((id) => id === 'b1' || id === 'b-lost')).toEqual(['b1', 'b-lost']);
        choose('erp-restore-record-book', 'b-lost');
        choose('erp-restore-record-day', '2026-06-09');
        choose('erp-restore-record-document', 'INVOICE');
        type('erp-restore-record-number', '31');
        type('erp-restore-record-reference', 'doc-31');
        type('erp-restore-record-source', 'crm:31');
        mockMutate.mockClear();
        fetchMock.mockReturnValue(refuse('ERP_LOST_EFFECT_LISTED'));
        await press('erp-restore-record-confirm');
        expect(sent().body).toMatchObject({ bookId: 'b-lost', documentNumber: 31 });
        expect(byId('erp-restore-record')).not.toBeNull();
        expect(mockMutate).toHaveBeenCalled();
    });

    it('reads the hold again when the checks were refused', async () => {
        renderRestore(held());
        fetchMock.mockReturnValue(refuse('ERP_RESTORE_NOT_HELD'));
        mockMutate.mockClear();
        await press('erp-restore-run-checks');
        expect(mockMutate).toHaveBeenCalled();
    });
});

// ─── One move ─────────────────────────────────────────────────────────────

const line = (code: string, over: Partial<CutoverItem> = {}): CutoverItem => ({
    id: `i-${code}`, itemCode: code, itemSubject: '', itemStatus: 'DONE', version: 2, evidenceReference: 'DOC-1', validUntil: null, ownerUserId: null, backupUserId: null, formerLastNumber: null,
    answeredByUserId: 'u-ana', answeredAt: '2026-05-20T08:00:00.000Z', taskId: null, system: false, mayBeNotNeeded: false, ...over,
}) as unknown as CutoverItem;
const NOTHING = { refresh: false, answer: false, freeze: false, unfreeze: false, sign: [], activate: [], return: [], abandon: false, abandonArea: [], close: false };
function move(over: Record<string, unknown> = {}, can: Record<string, unknown> = {}): CutoverWire {
    return {
        ...moves().cutovers[0], version: 6, bookCode: 'MAIN', freezeHash: null, frozenAt: null, frozenByUserId: null, endedAt: null, items: [line('BACKUP_RUNNING')], open: [], figures: null, signatures: [],
        capacities: ['OWNER', 'CONTROLLER'], missing: ['OWNER', 'CONTROLLER'], closableFrom: '2026-06-30',
        areas: [{ id: 'a1', domain: 'SALES', domainState: 'PLANNED', nativeFrom: null, nativeByUserId: null, returnedAt: null, returnedByUserId: null, returnedCode: null }],
        blocked: { areas: [], close: null }, ...over, can: { ...NOTHING, ...can },
    } as unknown as CutoverWire;
}
const renderMove = (over: Record<string, unknown> = {}, can: Record<string, unknown> = {}) => render(<CutoverDetailClient cutover={move(over, can)} userId="u-me" />);
const FROZEN = { cutoverStatus: 'FROZEN', freezeHash: 'f'.repeat(64), frozenAt: '2026-06-01T06:00:00.000Z', frozenByUserId: 'u-ana', figures: { numbering: { series: [{ prefix: 'A', last: 41, count: 41, voided: 1 }], floors: [] } } };

describe('one move', () => {
    it('puts the open lines first, links their task and freezes nothing while one is open', () => {
        renderMove({ items: [line('BACKUP_RUNNING'), line('RECEIPTS_RESOLVED', { itemStatus: 'OPEN', system: true, taskId: 'task-1' })], open: ['RECEIPTS_RESOLVED'] }, { answer: true, refresh: true });
        const items = [...document.querySelectorAll('[data-testid^="erp-cutover-item-"]')].map((e) => e.getAttribute('data-testid'));
        expect(items).toEqual(['erp-cutover-item-RECEIPTS_RESOLVED', 'erp-cutover-item-BACKUP_RUNNING']);
        expect(document.querySelector('a[href="/t/acme/tasks/task-1"]')).not.toBeNull();
        expect(byId('erp-cutover-next')).toBeNull();
        // ERP reads this line itself, so nobody is offered to call it done.
        expect(byId('erp-cutover-answer-i-RECEIPTS_RESOLVED')).toBeNull();
        expect(byId('erp-cutover-answer-i-BACKUP_RUNNING')).not.toBeNull();
    });

    it('links the record behind a line ERP reads itself, and never shows its id', () => {
        const read = (code: string, evidenceReference: string | null) => line(code, { system: true, evidenceReference, answeredByUserId: null, answeredAt: null });
        renderMove({ items: [read('MIGRATION_ACCEPTED', 'pack-9'), read('PARALLEL_CERTIFIED', 'cert-9'), read('DRILL', 'drill-9'), read('EFFECTS_SETTLED', null)] });
        const hrefs = [...document.querySelectorAll('[data-testid^="erp-cutover-item-"]')].map((e) => e.querySelector('a')?.getAttribute('href') ?? null);
        expect(hrefs).toEqual(['/t/acme/erp/migration/pack-9', '/t/acme/erp/parallel?book=b1&view=certificates', '/t/acme/erp/parallel?book=b1&view=exercises', null]);
        for (const id of ['pack-9', 'cert-9', 'drill-9']) expect(screen.queryByText(id)).toBeNull();
    });

    it('takes two different people for the deadlines, with the document and the version on screen', async () => {
        renderMove({ items: [line('DEADLINE_OWNER', { itemStatus: 'OPEN', evidenceReference: null })], open: ['DEADLINE_OWNER'] }, { answer: true });
        await press('erp-cutover-answer-i-DEADLINE_OWNER');
        if (screen.queryByTestId('erp-cutover-answer-value')) choose('erp-cutover-answer-value', 'DONE');
        choose('erp-cutover-answer-owner', 'u-ana');
        choose('erp-cutover-answer-backup', 'u-ana');
        type('erp-cutover-answer-evidence', 'ORDER-3');
        expect(isOff('erp-cutover-answer-confirm')).toBe(true);
        choose('erp-cutover-answer-backup', 'u-boris');
        fetchMock.mockReturnValue(respond(200, {}));
        await press('erp-cutover-answer-confirm');
        expect(sent()).toEqual({
            url: `${API}/erp/cutovers/c1/items/i-DEADLINE_OWNER/answer`,
            body: { answer: 'DONE', expectedVersion: 2, evidenceReference: 'ORDER-3', ownerUserId: 'u-ana', backupUserId: 'u-boris' },
        });
        expect(mockRefresh).toHaveBeenCalled();
    });

    it('asks before it freezes, names what stopped it, and reads the move again', async () => {
        fetchMock.mockReturnValue(refuse('ERP_CUTOVER_CHECKLIST_OPEN', { items: ['SERVICE_SIGN_OFF:SAF_T'] }));
        renderMove({}, { freeze: true });
        await press('erp-cutover-next');
        expect(fetchMock).not.toHaveBeenCalled();
        expect(byId('erp-cutover-step-after')).not.toBeNull();
        await press('erp-cutover-freeze-dialog-confirm');
        expect(sent()).toEqual({ url: `${API}/erp/cutovers/c1/freeze`, body: { expectedVersion: 6 } });
        expect(byId('erp-cutover-freeze-dialog-error')?.textContent).toMatch(/It is about: Tax service tested: standard audit file/);
        expect(mockRefresh).toHaveBeenCalled();
    });

    it('never repeats a stale step: it says so, closes and reads again', async () => {
        fetchMock.mockReturnValue(refuse('ERP_STALE_VERSION'));
        renderMove(FROZEN, { unfreeze: true });
        await press('erp-cutover-unfreeze');
        await press('erp-cutover-unfreeze-dialog-confirm');
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(byId('erp-cutover-unfreeze-dialog')).toBeNull();
        expect(mockToast.error).toHaveBeenCalledWith('This changed since it was read. It has been read again; repeat your step.');
        expect(mockRefresh).toHaveBeenCalled();
    });

    it('reads the move again after any refusal, once its dialog closes', async () => {
        fetchMock.mockReturnValue(refuse('ERP_CUTOVER_CHECKLIST_OPEN', { items: [] }));
        renderMove({ ...FROZEN, items: [line('BACKUP_RUNNING')] }, { answer: true, refresh: true, unfreeze: true });
        await press('erp-cutover-unfreeze');
        await press('erp-cutover-unfreeze-dialog-confirm');
        expect(byId('erp-cutover-unfreeze-dialog-error')).not.toBeNull();
        await pressNamed('Not now');
        expect(mockRefresh).toHaveBeenCalledTimes(1);
        await press('erp-cutover-answer-i-BACKUP_RUNNING');
        await pressNamed('Cancel');
        expect(mockRefresh).toHaveBeenCalledTimes(2);
        await press('erp-cutover-refresh');
        expect(byId('erp-cutover-refresh-error')).not.toBeNull();
        expect(mockRefresh).toHaveBeenCalledTimes(3);
    });

    it('signs the figures that were frozen, only as what the person may sign', async () => {
        renderMove({ ...FROZEN, signatures: [{ capacity: 'CONTROLLER', signedHash: 'f'.repeat(64), signedByUserId: 'u-ana', createdAt: '2026-06-01T07:00:00.000Z' }], missing: ['OWNER'] }, { sign: ['OWNER'] });
        await press('erp-cutover-next');
        expect(screen.getByTestId('erp-cutover-signature-CONTROLLER').textContent).toMatch(/Signed by Ana Ivanova/);
        expect(byId('erp-cutover-sign-CONTROLLER')).toBeNull();
        fetchMock.mockReturnValue(respond(200, {}));
        await press('erp-cutover-sign-OWNER');
        await press('erp-cutover-sign-dialog-confirm');
        expect(sent()).toEqual({ url: `${API}/erp/cutovers/c1/sign`, body: { capacity: 'OWNER', freezeHash: 'f'.repeat(64) } });
    });

    it('does not count a signature of an earlier freeze', async () => {
        renderMove({ ...FROZEN, signatures: [{ capacity: 'CONTROLLER', signedHash: 'e'.repeat(64), signedByUserId: 'u-ana', createdAt: '2026-05-31T07:00:00.000Z' }] });
        await tab(/Signatures/);
        expect(screen.getByTestId('erp-cutover-signature-CONTROLLER').textContent).toMatch(/Missing/);
    });

    it('shows what was frozen, and says where nothing was', async () => {
        renderMove(FROZEN);
        await tab(/Figures/);
        expect(screen.getByTestId('erp-cutover-figures-numbering').textContent).toMatch(/41/);
        expect(screen.getByTestId('erp-cutover-figures-payments').textContent).toMatch(/Nothing of this kind/);
        expect(byId('erp-cutover-hash')?.textContent).toContain('ffff');
    });

    it('starts an area only where the server offers it, and says in words why another waits', async () => {
        const area = (domain: string, domainState: string) => ({ ...(move().areas[0] as object), id: `a-${domain}`, domain, domainState });
        renderMove(
            { ...FROZEN, missing: [], areas: [area('PAYMENTS', 'FROZEN'), area('SALES', 'FROZEN')], blocked: { areas: [{ area: 'SALES', act: 'ACTIVATE', reason: 'ERP_CUTOVER_DAY_NOT_COME' }], close: null } },
            { activate: ['PAYMENTS'] },
        );
        await press('erp-cutover-next');
        const why = screen.getByTestId('erp-cutover-blocked-SALES').textContent ?? '';
        expect(why).toMatch(/^Not yet: \S+/);
        expect(why).not.toMatch(/ERP_|_/);
        expect(byId('erp-cutover-activate-SALES')).toBeNull();
        await press('erp-cutover-activate-PAYMENTS');
        expect(fetchMock).not.toHaveBeenCalled();
        fetchMock.mockReturnValue(respond(200, {}));
        await press('erp-cutover-activate-dialog-confirm');
        expect(sent()).toEqual({ url: `${API}/erp/cutovers/c1/areas/PAYMENTS/activate`, body: { expectedVersion: 6 } });
    });

    it('gives an area back only with a cause', async () => {
        renderMove({ ...FROZEN, cutoverStatus: 'ACTIVE', missing: [], areas: [{ ...(move().areas[0] as object), domainState: 'NATIVE', nativeFrom: '2026-06-01', nativeByUserId: 'u-ana' }] }, { return: ['SALES'] });
        await tab(/Areas/);
        await press('erp-cutover-return-SALES');
        expect(isOff('erp-cutover-return-dialog-confirm')).toBe(true);
        choose('erp-cutover-step-why', 'FIGURES_WRONG');
        fetchMock.mockReturnValue(refuse('ERP_CUTOVER_LIVE_EFFECTS', { effect: 'FILING' }));
        await press('erp-cutover-return-dialog-confirm');
        expect(sent()).toEqual({ url: `${API}/erp/cutovers/c1/areas/SALES/return`, body: { expectedVersion: 6, returnedCode: 'FIGURES_WRONG' } });
        expect(byId('erp-cutover-return-dialog-error')?.textContent).not.toMatch(/FILING|ERP_CUTOVER/);
    });

    it('offers a reader nothing, and an ended move no next step', () => {
        const { unmount } = renderMove();
        for (const id of ['erp-cutover-refresh', 'erp-cutover-unfreeze', 'erp-cutover-abandon', 'erp-cutover-next', 'erp-cutover-answer-i-BACKUP_RUNNING']) expect(byId(id)).toBeNull();
        expect(byId('erp-cutover-why-no-answer')).not.toBeNull();
        unmount();
        renderMove({ cutoverStatus: 'ABANDONED', endedAt: '2026-06-02T08:00:00.000Z', endedCode: 'POSTPONED' });
        expect(byId('erp-cutover-waits')).toBeNull();
        expect(byId('erp-cutover-ended')).not.toBeNull();
    });
});

// ─── Above every ERP page ─────────────────────────────────────────────────

describe('the notice above ERP', () => {
    async function banner(standing: unknown, mayView = true) {
        mockGetTenantCtx.mockResolvedValue({ mayView });
        mockReadStanding.mockResolvedValue(standing);
        return render(<>{await ErpStandingBanner({ tenantSlug: 'acme' })}</>);
    }
    it('says a rehearsal is one, and that ERP is on hold', async () => {
        await banner({ rehearsal: true, held: true });
        expect(byId('erp-standing-rehearsal')?.textContent).toBe('Rehearsal workspace. Nothing here is a real document, and nothing is sent.');
        expect(byId('erp-standing-held')?.querySelector('a')?.getAttribute('href')).toBe('/t/acme/erp/cutover?view=restore');
    });
    it('links nobody to a page they may not open, and shows nothing where there is nothing to say', async () => {
        const { unmount } = await banner({ rehearsal: false, held: true }, false);
        expect(byId('erp-standing-held')?.querySelector('a')).toBeNull();
        unmount();
        for (const standing of [null, { rehearsal: false, held: false }]) {
            const shown = await banner(standing);
            expect(byId('erp-standing')).toBeNull();
            shown.unmount();
        }
    });
    it('lets the page open when the standing cannot be read', async () => {
        mockGetTenantCtx.mockRejectedValue(new Error('down'));
        render(<>{await ErpStandingBanner({ tenantSlug: 'acme' })}</>);
        expect(byId('erp-standing')).toBeNull();
    });
});
