/**
 * One year's financial statements (Inflect Business P18.3), rendered from
 * the server's own reads.
 *
 *   1. The statements stand beside the year before; without figures for it
 *      the page says so and shows no column of zeros.
 *   2. A line opens the accounts frozen with the statements and their
 *      entries; a total opens the lines it adds up.
 *   3. Statements held back lead to the checks, each with what to do.
 *   4. Exactly the server's steps are offered, one of them primary, each
 *      naming the version on screen; an old version is read again.
 *   5. A signature names the content signed, a package every paper in it.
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

import { SetClient } from '@/app/t/[tenantSlug]/(app)/erp/financial-statements/[setId]/SetClient';
import {
    priorOf,
    statementEntriesPath,
    type PublicationsWire,
    type SignersWire,
    type StatementSetWire,
} from '@/lib/erp/statements/statements-ui';

const ROOT = '/api/t/acme/erp/books/b1/financial-statements';
const SET = `${ROOT}/sets/s1`;
const SHA = 'ab'.repeat(32);

const line = (code: string, parent: string | null, minor: number, label: string, over: Record<string, unknown> = {}) => ({
    line: code, parent, kind: 'LEAF', label: { en: label, bg: `${label} (бг)` }, minor: String(minor), thousands: String(Math.round(minor / 100000)),
    inMinor: null, outMinor: null, accounts: [], ...over,
});

const CAN = { submit: false, approve: false, return: false, withdraw: false, recordSignature: false, preparePublication: false };
function setWire(over: Record<string, unknown> = {}, can: Partial<typeof CAN> = {}): StatementSetWire {
    return {
        id: 's1', bookId: 'b1', fiscalYear: 2026, revision: 2, statementBasis: 'FINAL', framework: 'NAS', currency: 'EUR', setStatus: 'DRAFT', version: 7,
        blockerCount: 0, closedCode: null, correctionRequiredAt: null, contentHash: 'c'.repeat(64), profileId: 'p1', integrity: 'VERIFIED',
        createdAt: '2027-01-12T08:00:00.000Z', approvedAt: null, preparedByUserId: 'u-ana', submittedByUserId: null, approvedAlone: false, onePersonAllowed: false,
        statements: {
            catalogueStatus: 'NOT_REVIEWED',
            balanceSheet: [
                line('BS.ASSETS', null, 1250000, 'Total assets', { kind: 'TOTAL' }),
                line('BS.B.IV.2', 'BS.ASSETS', 1250000, 'Cash at bank', { accounts: [{ accountId: 'a1', code: '503', label: 'Current account', minor: '1250000' }] }),
            ],
            incomeStatement: [line('PL.RESULT', null, 340000, 'Result for the year', { kind: 'TOTAL' })],
            cashFlow: [line('CF.CLOSING', null, 1250000, 'Cash at the end', { kind: 'TOTAL', inMinor: '1500000', outMinor: '250000' })],
            equity: {
                columns: [{ column: 'BS.C.I', label: { en: 'Subscribed capital', bg: 'Записан капитал' } }],
                rows: [{ row: 'CLOSING', label: { en: 'At the end of the year', bg: 'В края' }, cells: [{ column: 'BS.C.I', minor: '500000' }], totalMinor: '840000' }],
            },
            roundings: [{ line: 'BS.B.IV.2', roundedAlone: '12', presented: '13' }],
            notes: [{ code: 'POLICIES', label: { en: 'Accounting policies', bg: 'Политика' } }],
        },
        comparatives: {
            source: 'FILED_FIGURES', cashFlowGiven: false, filedCurrency: 'BGN', statedIn: 'THOUSANDS', openingDifferences: [],
            lines: [{ line: 'BS.B.IV.2', minor: '900000', thousands: '9' }, { line: 'BS.ASSETS', minor: '900000', thousands: '9' }],
        },
        bridge: [{ line: 'BS.B.IV.2', filedMinor: '1760247', convertedMinor: '900000', shownMinor: '900000', adjustmentMinor: '0' }],
        unmapped: [], checks: [{ check: 'BALANCE_SHEET', passes: true }],
        differences: [{ line: 'BS.B.IV.2', priorMinor: '1200000', minor: '1250000', changeMinor: '50000' }],
        ...over, can: { ...CAN, ...can },
    } as unknown as StatementSetWire;
}

const signature = { signedOn: '2027-02-01', evidenceReference: 'Safe 3', evidenceSha256: SHA };
const signersWire = (signed: string[] = []): SignersWire =>
    ({
        contentHash: 'c'.repeat(64),
        complete: signed.length === 2,
        signers: ['PREPARER', 'MANAGER'].map((signerRole) => ({ signerRole, signature: signed.includes(signerRole) ? signature : null })),
    }) as unknown as SignersWire;

const packageRow = (over: Record<string, unknown> = {}) => ({
    id: 'k1', setId: 's1', packageNo: 'FS-0001', packageStatus: 'PREPARED', integrity: 'VERIFIED', closedCode: null, version: 1, manifestHash: 'd'.repeat(64),
    createdAt: '2027-03-01T08:00:00.000Z', externalReference: null, filedOn: null, can: { recordFiled: true, withdraw: true },
    manifest: {
        statements: { revision: 2 }, adoption: { adoptedOn: '2027-02-20' },
        components: [{ component: 'BALANCE_SHEET', source: 'STATEMENT_SET' }, { component: 'NOTES', source: 'ATTACHMENT', evidenceReference: 'Safe 4' }, { component: 'AUDIT_REPORT', source: 'OMITTED', omissionCode: 'AUDIT_NOT_REQUIRED' }],
    }, ...over,
});
const publicationsWire = (items: unknown[] = [], over: Record<string, unknown> = {}): PublicationsWire =>
    ({ items, truncated: false, active: true, facts: { channel: 'SINGLE_ENTRY_POINT', deadline: null }, ...over }) as unknown as PublicationsWire;

function renderSet(set: StatementSetWire, signers = signersWire(), publications = publicationsWire()) {
    return render(<SetClient entityLabel="Acme Ltd" set={set} signers={signers} publications={publications} attached={['NOTES']} today="2027-03-05" />);
}
const openTab = (name: RegExp) => fireEvent.click(screen.getByRole('tab', { name }));
const ACTIONS = ['submit', 'approve', 'return', 'withdraw', 'sign', 'publish'];
const offered = () => ACTIONS.filter((a) => byId(`erp-statement-${a}-open`));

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


describe('the statements', () => {
    it('stand beside the year before, in thousands or exact', () => {
        renderSet(setWire());
        const table = within(screen.getByTestId('erp-statement-balance-table'));
        const cash = () => table.getByText('Cash at bank').closest('tr')?.textContent ?? '';
        expect(table.getByText('2025')).toBeTruthy();
        expect(cash()).toMatch(/13.*9/);
        fireEvent.click(screen.getByRole('radio', { name: 'Exact' }));
        expect(cash()).toMatch(/12,500\.00.*9,000\.00/);
        // Only what was filed has a column: the cash flow was not.
        expect(within(screen.getByTestId('erp-statement-cash-table')).queryByText('2025')).toBeNull();
        expect(byId('erp-statement-roundings')?.textContent).toContain('Cash at bank');
    });

    it('say that figures for the year before are missing, and show no zeros for them', () => {
        const set = setWire({ comparatives: { source: 'NONE', cashFlowGiven: false, filedCurrency: null, statedIn: null, openingDifferences: [], lines: [] }, bridge: [] });
        renderSet(set);
        expect(byId('erp-statement-no-prior')?.textContent).toContain('2025');
        expect(within(screen.getByTestId('erp-statement-balance-table')).queryByText('2025')).toBeNull();
        expect(priorOf(set.comparatives, 'BS.ASSETS')).toBeNull();
    });

    it('open a total into its lines, a line into its accounts, and an account into its entries', async () => {
        const entry = (n: number) => ({ lineId: `l${n}`, journalId: `j${n}`, journalNumber: n, entryDate: '2026-05-04', documentRef: `INV-${n}`, memo: null, debit: '1250000', credit: '0', currency: 'EUR' });
        const read = { currencies: [{ currency: 'EUR', debit: '1250000', credit: '0' }], nextCursor: null };
        mockSwrStore.set(statementEntriesPath('b1', 's1', 'BS.B.IV.2', 'a1'), { ...read, items: [entry(41)], nextCursor: 'next' });
        mockSwrStore.set(statementEntriesPath('b1', 's1', 'BS.B.IV.2', 'a1', 'next'), { ...read, items: [entry(42)] });
        renderSet(setWire());
        fireEvent.click(within(screen.getByTestId('erp-statement-balance-table')).getByText('Total assets'));
        const sheet = () => within(byId('erp-statement-line-sheet') as HTMLElement);
        fireEvent.click(sheet().getByRole('button', { name: 'Cash at bank' }));
        await press('erp-statement-account-503');
        expect(sheet().getByRole('link', { name: /41/ }).getAttribute('href')).toBe('/t/acme/erp/journals/j41');
        await press('erp-statement-entries-more');
        expect(sheet().getByRole('link', { name: /42/ })).toBeTruthy();
        expect(byId('erp-statement-entries-more')).toBeNull();
    });

    it('show the conversion of the filed year and what this revision changed', () => {
        renderSet(setWire());
        openTab(/Year before/);
        expect(screen.getByTestId('erp-statement-bridge-table').textContent).toMatch(/17,602\.47.*9,000\.00/);
        openTab(/Changes/);
        expect(screen.getByTestId('erp-statement-changes-table').textContent).toMatch(/12,000\.00.*12,500\.00.*500\.00/);
    });

    it('are downloaded as files in both languages', () => {
        renderSet(setWire());
        expect(byId('erp-statement-file-csv-bg')?.getAttribute('href')).toBe(`${SET}/files/csv?lang=bg`);
        expect(byId('erp-statement-file-json-en')?.getAttribute('href')).toBe(`${SET}/files/json?lang=en`);
    });
});

describe('what holds them back', () => {
    const held = setWire(
        {
            blockerCount: 2,
            unmapped: [{ accountId: 'a9', code: '499', label: 'Sundry', why: 'NO_LINE', openingMinor: '0', closingMinor: '7700' }],
            checks: [
                { check: 'TRIAL_BALANCE', passes: true },
                { check: 'UNMAPPED', passes: false, about: ['499'] },
                { check: 'BALANCE_SHEET', passes: false, leftMinor: '1250000', rightMinor: '1242300' },
                { check: 'FROM_A_LATER_BUILD', passes: false },
            ],
        },
        { withdraw: true },
    );

    it('leads from the notice to each failed check, its figures and what to do', async () => {
        renderSet(held);
        expect(offered()).toEqual(['withdraw']);
        expect(byId('erp-statement-blocked')).toBeTruthy();
        await press('erp-statement-see-checks');
        expect(screen.getByTestId('erp-statement-check-BALANCE_SHEET').textContent).toMatch(/12,500\.00 against 12,423\.00 EUR/);
        expect(screen.getByTestId('erp-statement-check-UNMAPPED').textContent).toMatch(/Accounts and lines.*499/);
        // The list is on screen, so the notice that leads to it is gone.
        expect(byId('erp-statement-see-checks')).toBeNull();
        const list = [...document.querySelectorAll('[data-testid^="erp-statement-check-"]')].map((e) => e.getAttribute('data-testid'));
        expect(list.at(-1)).toBe('erp-statement-check-TRIAL_BALANCE');
        expect(screen.getByTestId('erp-statement-unmapped-table').textContent).toMatch(/499.*77\.00/);
        expect(document.body.textContent).not.toMatch(/FROM_A_LATER_BUILD|NO_LINE/);
    });

    it('says when the stored statements are not the ones that were prepared', () => {
        renderSet(setWire({ integrity: 'ALTERED' }));
        expect(byId('erp-statement-altered')).toBeTruthy();
    });
});

describe('the steps', () => {
    it("are the server's own: a reader sees none", () => {
        renderSet(setWire());
        expect(offered()).toEqual([]);
        expect(byId('erp-statement-altered')).toBeNull();
    });

    it('send them for approval with the version on screen, and read again after a success', async () => {
        fetchMock.mockImplementation(() => respond(200, { id: 's1' }));
        renderSet(setWire({}, { submit: true, withdraw: true }));
        expect(offered()).toEqual(['submit', 'withdraw']);
        await press('erp-statement-submit-open');
        await press('erp-statement-submit-confirm');
        expect(sent()).toEqual({ url: `${SET}/submit`, body: { expectedVersion: 7 } });
        expect(mockToast.success).toHaveBeenCalledTimes(1);
        expect(mockRefresh).toHaveBeenCalledTimes(1);
    });

    it('return them only with a reason; an old version closes the form and asks again', async () => {
        fetchMock.mockImplementation(() => refuse('ERP_STALE_VERSION'));
        renderSet(setWire({ setStatus: 'PENDING_APPROVAL' }, { approve: true, return: true }));
        expect(offered()).toEqual(['approve', 'return']);
        await press('erp-statement-return-open');
        expect((byId('erp-statement-return-confirm') as HTMLButtonElement).disabled).toBe(true);
        choose('erp-statement-return-reason', 'MAPPING_WRONG');
        await press('erp-statement-return-confirm');
        expect(sent()).toEqual({ url: `${SET}/decision`, body: { expectedVersion: 7, decision: 'RETURN', code: 'MAPPING_WRONG' } });
        expect(mockToast.error).toHaveBeenCalledTimes(1);
        expect(mockRefresh).toHaveBeenCalledTimes(1);
        expect(byId('erp-statement-return-confirm')).toBeNull();
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('name the checks a refusal names, and read the page again when the books moved on', async () => {
        fetchMock.mockImplementationOnce(() => refuse('ERP_STATEMENTS_BLOCKED', { checks: ['CASH'] })).mockImplementationOnce(() => refuse('ERP_STATEMENTS_SOURCE_CHANGED'));
        renderSet(setWire({ setStatus: 'PENDING_APPROVAL' }, { approve: true }));
        await press('erp-statement-approve-open');
        await press('erp-statement-approve-confirm');
        expect(byId('erp-statement-approve-error')?.textContent).toMatch(/Cash flow explains the change in cash/);
        expect(mockRefresh).not.toHaveBeenCalled();
        await press('erp-statement-approve-confirm');
        expect(byId('erp-statement-approve-error')?.textContent).toMatch(/out of date/);
        expect(mockRefresh).toHaveBeenCalledTimes(1);
    });

    it('points from a replaced revision to the newest one', () => {
        const { unmount } = renderSet(setWire({ setStatus: 'SUPERSEDED', closedCode: 'REPLACED' }));
        expect(byId('erp-statement-closed')?.textContent).toMatch(/newest revision/);
        unmount();
        renderSet(setWire({ setStatus: 'WITHDRAWN', closedCode: 'ENTERED_IN_ERROR' }));
        expect(byId('erp-statement-closed')?.textContent).not.toMatch(/newest revision/);
    });

    it('tell the preparer that another person approves', () => {
        renderSet(setWire({ setStatus: 'PENDING_APPROVAL' }, { withdraw: true }));
        expect(byId('erp-statement-pending')?.textContent).toMatch(/somebody who neither prepared/);
        expect(offered()).toEqual(['withdraw']);
    });

    it('ask for nobody else where one person is enough', () => {
        renderSet(setWire({ setStatus: 'PENDING_APPROVAL', onePersonAllowed: true }, { withdraw: true }));
        expect(byId('erp-statement-pending')?.textContent).toMatch(/may approve accounting entries/);
        expect(byId('erp-statement-pending')?.textContent).not.toMatch(/neither prepared/);
    });

    it.each([
        ['prepared', { preparedByUserId: 'u-me', submittedByUserId: 'u-ana' }, true],
        ['sent for approval', { submittedByUserId: 'u-me' }, true],
        ['did neither', { submittedByUserId: 'u-ana' }, false],
    ])('say they will be marked to an approver who %s', async (_name, by, warned) => {
        renderSet(setWire({ setStatus: 'PENDING_APPROVAL', onePersonAllowed: true, ...by }, { approve: true }));
        await press('erp-statement-approve-open');
        expect(byId('erp-statement-approve-alone') !== null).toBe(warned);
    });

    it('mark statements one person approved alone', () => {
        const approved = { setStatus: 'APPROVED', approvedAt: '2027-01-20T08:00:00.000Z' };
        const { unmount } = renderSet(setWire(approved));
        expect(byId('erp-statement-approved')?.textContent).not.toMatch(/one person/);
        unmount();
        renderSet(setWire({ ...approved, approvedAlone: true }));
        expect(byId('erp-statement-approved')?.textContent).toMatch(/by one person/);
    });
});

describe('signing and publishing', () => {
    const approved = (over: Record<string, unknown> = {}) =>
        setWire({ setStatus: 'APPROVED', approvedAt: '2027-01-20T08:00:00.000Z', ...over }, { recordSignature: true, preparePublication: true });

    it('records a signature against the content that was signed', async () => {
        fetchMock.mockImplementation(() => respond(201, { id: 'g1' }));
        renderSet(approved(), signersWire(['PREPARER']));
        expect(offered()).toEqual(['sign']);
        await press('erp-statement-sign-open');
        // The chooser answers nothing when the chosen role is chosen again: the role stays.
        fireEvent.change(screen.getByTestId('erp-statement-sign-role'), { target: { value: '__none' } });
        expect(screen.getByTestId('erp-statement-sign-role')).toHaveValue('MANAGER');
        fireEvent.change(screen.getByTestId('erp-statement-sign-day'), { target: { value: '2027-02-02' } });
        type('erp-statement-sign-paper-ref', 'Safe 3');
        type('erp-statement-sign-paper-sha', 'not a checksum');
        expect((byId('erp-statement-sign-confirm') as HTMLButtonElement).disabled).toBe(true);
        type('erp-statement-sign-paper-sha', SHA.toUpperCase());
        await press('erp-statement-sign-confirm');
        expect(sent()).toEqual({
            url: `${SET}/signatures`,
            body: { signerRole: 'MANAGER', contentHash: 'c'.repeat(64), signedOn: '2027-02-02', evidenceReference: 'Safe 3', evidenceSha256: SHA },
        });
    });

    it('prepares a package once everybody signed, with every paper it takes, as one command', async () => {
        fetchMock.mockImplementationOnce(() => refuse('ERP_PUBLICATION_ATTACHMENTS', { missing: ['NOTES'] })).mockImplementationOnce(() => respond(201, { id: 'k1' }));
        renderSet(approved(), signersWire(['PREPARER', 'MANAGER']));
        expect(offered()).toEqual(['publish']);
        await press('erp-statement-publish-open');
        fireEvent.change(screen.getByTestId('erp-statement-adopted-on'), { target: { value: '2027-02-20' } });
        // From 2026 the route of the one place they go in at is somebody's choice.
        choose('erp-statement-route', 'ATTACHED');
        for (const id of ['erp-statement-adoption', 'erp-statement-representative', 'erp-statement-part-NOTES']) {
            expect((byId('erp-statement-publication-form-confirm') as HTMLButtonElement).disabled).toBe(true);
            type(`${id}-ref`, 'Safe 4');
            type(`${id}-sha`, SHA);
        }
        await press('erp-statement-publication-form-confirm');
        expect(byId('erp-statement-publication-form-error')?.textContent).not.toMatch(/NOTES/);
        await press('erp-statement-publication-form-confirm');
        const paper = { evidenceReference: 'Safe 4', sha256: SHA };
        expect(sent(0)).toEqual({
            url: `${ROOT}/publications`,
            body: { commandId: expect.any(String), setId: 's1', route: 'ATTACHED', adoption: { ...paper, adoptedOn: '2027-02-20' }, representative: paper, attachments: [{ component: 'NOTES', ...paper }] },
        });
        expect(sent(1).body.commandId).toBe(sent(0).body.commandId);
    });

    it.each([
        ['a package already stands', publicationsWire([packageRow()])],
        ['preparing them is stopped', publicationsWire([], { active: false })],
    ])('offers no package while %s', (_name, publications) => {
        renderSet(approved(), signersWire(['PREPARER', 'MANAGER']), publications);
        expect(offered()).toEqual([]);
    });

    it('records the filing of a package at the version read, and withdraws one with a reason', async () => {
        fetchMock.mockImplementation(() => respond(200, { id: 'k1' }));
        renderSet(approved(), signersWire(['PREPARER', 'MANAGER']), publicationsWire([packageRow()]));
        openTab(/Signing/);
        const card = screen.getByTestId('erp-statement-package-FS-0001');
        expect(card.textContent).toMatch(/Safe 4/);
        expect(byId('erp-statement-publication-facts')?.textContent).toMatch(/single entry point/i);
        expect(byId('erp-statement-publication-facts')?.textContent).not.toMatch(/\d{4}/);
        expect(card.textContent).not.toMatch(/AUDIT_NOT_REQUIRED|STATEMENT_SET/);
        await press('erp-statement-package-FS-0001-filed');
        type('erp-statement-filed-ref', '20270305123456');
        fireEvent.change(screen.getByTestId('erp-statement-filed-day'), { target: { value: '2027-03-05' } });
        await press('erp-statement-filed-confirm');
        expect(sent(0)).toEqual({ url: `${ROOT}/publications/k1/filed`, body: { expectedVersion: 1, externalReference: '20270305123456', filedOn: '2027-03-05' } });
        await press('erp-statement-package-FS-0001-withdraw');
        choose('erp-statement-package-withdraw-reason', 'REFUSED_BY_REGISTRY');
        await press('erp-statement-package-withdraw-confirm');
        expect(sent(1)).toEqual({ url: `${ROOT}/publications/k1/withdraw`, body: { expectedVersion: 1, code: 'REFUSED_BY_REGISTRY' } });
    });

    it('waits for corrected statements after a month was opened again', () => {
        renderSet(setWire({ setStatus: 'APPROVED', correctionRequiredAt: '2027-02-10T08:00:00.000Z' }));
        expect(byId('erp-statement-to-correct')).toBeTruthy();
        expect(offered()).toEqual([]);
    });
});
