/**
 * The screens that bring records over from the former system (Inflect
 * Business P27.1).
 *
 *   1. A set is started once: one filled form is one command, sent again under
 *      the same id after no answer, and under a new one once it changed.
 *   2. Each act is offered as the server says, names the version on screen, and
 *      a stale one reads the set again and sends nothing by itself.
 *   3. A file with a wrong cell sends nothing and names the cell. A long file
 *      goes up in pieces, and a piece that was not answered is sent again.
 *   4. Nothing is signed while something must be put right, and nothing is
 *      accepted while ERP holds something else than what was signed.
 *   5. A record is shown only as the server gives it.
 */
import * as React from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';

const mockLocale = { now: 'en' };
jest.mock('next-intl', () => {
    const all = { en: jest.requireActual('../../messages/en.json'), bg: jest.requireActual('../../messages/bg.json') } as Record<string, Record<string, unknown>>;
    const resolve = (ns: string, key: string): unknown =>
        `${ns}.${key}`.split('.').reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined), all[mockLocale.now]);
    const cache = new Map<string, (key: string, params?: Record<string, unknown>) => string>();
    const make = (ns: string) => {
        const hit = cache.get(mockLocale.now + ns);
        if (hit) return hit;
        const t = (key: string, params?: Record<string, unknown>) => {
            let v = resolve(ns, key);
            if (typeof v !== 'string') return key;
            if (params) for (const [p, val] of Object.entries(params)) v = (v as string).replace(new RegExp('\\{' + p + '\\}', 'g'), String(val));
            return v as string;
        };
        cache.set(mockLocale.now + ns, t);
        return t;
    };
    return { useTranslations: (ns: string) => make(ns), useLocale: () => mockLocale.now };
});

const mockPush = jest.fn();
const mockRefresh = jest.fn();
jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: mockPush, replace: jest.fn(), refresh: mockRefresh, back: jest.fn(), forward: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/erp/migration',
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
const mockFailed = new Set<string>();
const mockMutate = jest.fn(() => Promise.resolve());
jest.mock('@/lib/hooks/use-tenant-swr', () => ({
    useTenantSWR: (path: string | null, options?: { fallbackData?: unknown }) => ({
        data: path && mockSwrStore.has(path) ? mockSwrStore.get(path) : options?.fallbackData,
        error: path && mockFailed.has(path) ? new Error('down') : undefined,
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

import { CreatePackModal } from '@/app/t/[tenantSlug]/(app)/erp/migration/CreatePackModal';
import { MigrationClient } from '@/app/t/[tenantSlug]/(app)/erp/migration/MigrationClient';
import { PackClient } from '@/app/t/[tenantSlug]/(app)/erp/migration/[packId]/PackClient';
import type { MigrationKind } from '@/lib/erp/cutover/migration';
import type { MigrationPackRow, MigrationPackWire, MigrationPartWire, MigrationRowWire } from '@/lib/erp/cutover/migration-ui';

// ─── What the server answers ─────────────────────────────────────────────

const HASH = 'a'.repeat(64);
const PACK = '/erp/migration-packs/pack-1';
const partOf = (rowKind: MigrationKind, over: Partial<MigrationPartWire> = {}) =>
    ({ id: `part-${rowKind}`, rowKind, partStatus: 'STAGED', rowCount: 3, loadedThrough: 0, targetId: null, version: 1, waiting: 3, loaded: 0, held: 0, setAside: 0, ...over }) as MigrationPartWire;
const NOTHING: MigrationPackWire['can'] = {
    stage: false, sign: false, load: false, accept: false, withdraw: false, read: true, refresh: false, readRows: true, stateStockCosts: false, stageKinds: [], loadKinds: [], setAsideKinds: [],
};
const packOf = (over: Omit<Partial<MigrationPackWire>, 'can'> & { can?: Partial<MigrationPackWire['can']> } = {}) =>
    ({
        id: 'pack-1', packNo: 3, bookId: 'book-1', sourceLabel: 'Old Ledger', sourceExportedAt: '2026-01-05T08:00:00.000Z', cutoverDay: '2026-01-01', sourceCurrency: 'BGN', packStatus: 'STAGING',
        manifestJson: null, manifestHash: null, readingJson: null, signedByUserId: null, signedAt: null, acceptedByUserId: null, acceptedAt: null, withdrawnCode: null, withdrawnAt: null,
        approvedAlone: false, version: 7, createdAt: '2026-01-05T08:00:00.000Z', parts: [], acceptNeedsAnother: false, ...over, can: { ...NOTHING, ...over.can },
    }) as unknown as MigrationPackWire;
const manifestOf = (rounding = '0.00', roundingAccountCode: string | null = null) => ({
    rounding, roundingAccountCode, stockCounterAccountCode: null, opening: null,
    parts: [{ rowKind: 'OPENING_BALANCES', rowCount: 2, controls: { debit: '1955.83', credit: '1955.83', balances: { '411': '1955.83' } } }],
});
const previewOf = (findings: unknown[], over: Record<string, unknown> = {}) => ({ packId: 'pack-1', version: 7, manifest: manifestOf(), manifestHash: HASH, findings, ...over });
const rowOf = (over: Partial<MigrationRowWire> = {}) =>
    ({
        id: 'row-1', lineNo: 4, sourceId: 'C-4', rowStatus: 'HELD', outcomeCode: 'ERP_MIGRATION_REGISTRATIONS_MAX', targetType: null, targetId: null, setAsideCode: null, setAsideByUserId: null,
        version: 1, content: { legalName: 'Alfa Ltd' }, mayBeSetAside: true, ...over,
    }) as MigrationRowWire;

const mockFetch = jest.fn();
type Answer = { status: number; body: unknown } | 'NO_ANSWER';
let answers: Answer[] = [];
const refusal = (status: number, reason: string, details: Record<string, unknown> = {}): Answer => ({ status, body: { error: { code: 'CONFLICT', message: 'server sentence', details: { reason, ...details } } } });
const sentTo = (path: string) => mockFetch.mock.calls.filter(([url, init]) => String(url).endsWith(path) && init?.method === 'POST').map(([, init]) => JSON.parse(String(init.body)) as Record<string, unknown>);

beforeEach(() => {
    jest.clearAllMocks();
    mockLocale.now = 'en';
    mockSwrStore.clear();
    mockFailed.clear();
    answers = [];
    mockFetch.mockImplementation(() => {
        const next = answers.shift() ?? { status: 200, body: {} };
        if (next === 'NO_ANSWER') return Promise.reject(new TypeError('network'));
        const text = JSON.stringify(next.body);
        return Promise.resolve({ ok: next.status < 400, status: next.status, headers: new Headers({ 'content-type': 'application/json' }), json: () => Promise.resolve(next.body), text: () => Promise.resolve(text) });
    });
    global.fetch = mockFetch as unknown as typeof fetch;
});

const el = (id: string) => document.getElementById(id);
const click = async (id: string) => {
    const target = el(id);
    if (!target) throw new Error(`no #${id}`);
    await act(async () => {
        fireEvent.click(target);
    });
};
const choose = async (id: string, value: string) =>
    act(async () => {
        fireEvent.change(screen.getByTestId(id), { target: { value } });
    });
const tab = async (name: RegExp) =>
    act(async () => {
        fireEvent.click(screen.getByRole('tab', { name }));
    });

// ─── The list and a new set ──────────────────────────────────────────────

describe('the sets of a book', () => {
    const books = [{ id: 'book-1', code: 'B1', entityLabel: 'Beta', archived: false }];
    const row = (over: Partial<MigrationPackRow>) =>
        ({ id: 'pack-1', packNo: 1, sourceLabel: 'Old Ledger', cutoverDay: '2026-01-01', sourceCurrency: 'BGN', packStatus: 'SIGNED', signedAt: '2026-01-06T08:00:00.000Z', acceptedAt: null, version: 2, createdAt: '2026-01-05T08:00:00.000Z', ...over }) as MigrationPackRow;
    const show = (mayStart: boolean, archived = false, truncated = false) =>
        render(<MigrationClient books={books.map((b) => ({ ...b, archived }))} initialBookId="book-1" serverFilters={{}} packs={{ items: [row({})], truncated }} mayStart={mayStart} />);

    it('names each set and where it stands, and offers a new one only to a person who prepares the books', () => {
        const { unmount } = show(true);
        expect(screen.getAllByText('Set 1: Old Ledger').length).toBeGreaterThan(0);
        expect(screen.getAllByText('Signed').length).toBeGreaterThan(0);
        expect(el('erp-migration-new')).not.toBeNull();
        unmount();
        show(false);
        expect(el('erp-migration-new')).toBeNull();
    });

    it('starts nothing in an archived book, and says why', () => {
        show(true, true);
        expect(el('erp-migration-new')).toBeNull();
        expect(el('erp-migration-notice')).not.toBeNull();
    });

    it('says when older sets are not shown', () => {
        const { unmount } = show(true);
        expect(el('erp-migration-notice')).toBeNull();
        unmount();
        show(true, false, true);
        expect(el('erp-migration-notice')?.textContent).toContain('50 newest');
    });
});

it('sends one filled form as one command, and a changed one as another', async () => {
    const onDone = jest.fn();
    render(<CreatePackModal bookId="book-1" onClose={jest.fn()} onDone={onDone} />);
    const type = (value: string) => fireEvent.change(el('erp-migration-create-source') as HTMLInputElement, { target: { value } });
    type('Old Ledger');
    fireEvent.change(screen.getByTestId('erp-migration-create-exported'), { target: { value: '2026-01-05' } });
    fireEvent.change(screen.getByTestId('erp-migration-create-day'), { target: { value: '2026-01-01' } });
    answers = ['NO_ANSWER', 'NO_ANSWER', { status: 201, body: { id: 'pack-9' } }];
    await click('erp-migration-create-confirm');
    expect(el('erp-migration-create-error')?.textContent).toContain('No answer');
    await click('erp-migration-create-confirm');
    type('Older Ledger');
    await click('erp-migration-create-confirm');
    const sent = sentTo('/erp/books/book-1/migration-packs');
    expect(sent).toHaveLength(3);
    expect(sent[0]).toMatchObject({ sourceLabel: 'Old Ledger', cutoverDay: '2026-01-01', sourceCurrency: 'BGN' });
    expect(sent[1]).toEqual(sent[0]);
    expect(sent[2].commandId).not.toBe(sent[0].commandId);
    expect(onDone).toHaveBeenCalledWith('pack-9');
});

// ─── One set ─────────────────────────────────────────────────────────────

describe('what a set offers', () => {
    const ACTS = ['upload', 'sign', 'refresh', 'costs', 'accept', 'withdraw'].map((k) => `erp-migration-${k}`);
    const offered = () => ACTS.filter((id) => el(id) !== null).map((id) => id.replace('erp-migration-', ''));

    it.each<[string, MigrationPackWire, string[], string]>([
        ['a reader', packOf({ parts: [partOf('CUSTOMERS')], can: { read: false, readRows: false } }), [], 'signature'],
        ['an empty set', packOf({ can: { stage: true, sign: true, withdraw: true, stageKinds: ['CUSTOMERS'] } }), ['upload', 'withdraw'], 'upload'],
        ['a filled set', packOf({ parts: [partOf('CUSTOMERS')], can: { stage: true, sign: true, withdraw: true, stageKinds: ['CUSTOMERS'] } }), ['upload', 'sign', 'withdraw'], 'then sign'],
        ['whoever signed it', packOf({ packStatus: 'SIGNED', acceptNeedsAnother: true, parts: [partOf('CUSTOMERS', { partStatus: 'LOADED', waiting: 0, loaded: 3 })], can: { refresh: true } }), ['refresh'], 'nother person'],
        ['a second person', packOf({ packStatus: 'SIGNED', parts: [partOf('CUSTOMERS', { partStatus: 'LOADED', waiting: 0, loaded: 3 })], can: { refresh: true, accept: true } }), ['refresh', 'accept'], ''],
        ['a set taken back', packOf({ packStatus: 'WITHDRAWN', withdrawnCode: 'SOURCE_CHANGED', parts: [partOf('CUSTOMERS', { partStatus: 'WITHDRAWN' })] }), [], ''],
    ])('%s', (_who, pack, want, says) => {
        render(<PackClient initial={pack} />);
        expect(offered()).toEqual(want);
        expect(el('erp-migration-next')?.textContent).toContain(says);
    });

    it('takes a set back for a named reason and the version on screen, and reads it again when it moved', async () => {
        render(<PackClient initial={packOf({ can: { withdraw: true } })} />);
        await click('erp-migration-withdraw');
        expect((el('erp-migration-withdraw-dialog-confirm') as HTMLButtonElement).disabled).toBe(true);
        await choose('erp-migration-withdraw-code', 'SOURCE_CHANGED');
        answers = [refusal(409, 'ERP_STALE_VERSION')];
        await click('erp-migration-withdraw-dialog-confirm');
        expect(sentTo(`${PACK}/withdraw`)).toEqual([{ expectedVersion: 7, withdrawnCode: 'SOURCE_CHANGED' }]);
        expect(el('erp-migration-withdraw-dialog-confirm')).toBeNull();
        expect(mockToast.error).toHaveBeenCalledTimes(1);
        expect(mockMutate).toHaveBeenCalled();
    });

    it('says the same in Bulgarian, with no code and no key left on screen', () => {
        mockLocale.now = 'bg';
        mockSwrStore.set(`${PACK}/manifest`, previewOf([{ code: 'ERP_MIGRATION_UNBALANCED', rowKind: 'OPENING_BALANCES', amounts: { debit: '10.00', credit: '9.00' } }]));
        const { container } = render(<PackClient initial={packOf({ parts: [partOf('OPENING_BALANCES', { rowCount: 2 })], can: { stage: true, sign: true, withdraw: true, stageKinds: ['CUSTOMERS'] } })} />);
        expect(container.textContent).toContain('Начални салда');
        expect(container.textContent).not.toMatch(/erp\.migration|ERP_[A-Z]|[A-Z]+_[A-Z]+/);
    });
});

describe('the overview', () => {
    const signed = (parts: MigrationPartWire[], can: Partial<MigrationPackWire['can']> = {}) => packOf({ packStatus: 'SIGNED', manifestJson: manifestOf('0.01', '609') as never, manifestHash: HASH, parts, can });

    it('shows what must be put right, the totals in the former currency and the fingerprint', () => {
        mockSwrStore.set(`${PACK}/manifest`, previewOf([{ code: 'ERP_MIGRATION_ACCOUNT_UNKNOWN', rowKind: 'OPENING_BALANCES', count: 1, accounts: ['999'], lines: [2] }]));
        render(<PackClient initial={packOf({ parts: [partOf('OPENING_BALANCES', { rowCount: 2 })] })} />);
        const findings = screen.getByTestId('erp-migration-findings').textContent ?? '';
        expect(findings).toContain('999');
        expect(screen.getByTestId('erp-migration-kind-OPENING_BALANCES').textContent).toMatch(/BGN\s?1,955\.83/);
        expect(el('erp-migration-hash')?.textContent).toBe(HASH);
    });

    it('says the cents the conversion left and the account they went to', () => {
        render(<PackClient initial={signed([partOf('OPENING_BALANCES')])} />);
        expect(el('erp-migration-rounding')?.textContent).toMatch(/€0\.01.*609/);
    });

    it('offers the opening once, on its first kind, and links what waits for approval to where it is decided', () => {
        render(
            <PackClient
                initial={signed(
                    [partOf('OPENING_BALANCES'), partOf('OPEN_RECEIVABLES'), partOf('CUSTOMERS'), partOf('ASSETS', { partStatus: 'LOADED', waiting: 0, loaded: 3 })],
                    { loadKinds: ['CUSTOMERS', 'OPENING_BALANCES', 'OPEN_RECEIVABLES'] },
                )}
            />,
        );
        expect([el('erp-migration-load-CUSTOMERS'), el('erp-migration-load-OPENING_BALANCES')].every(Boolean)).toBe(true);
        expect(el('erp-migration-load-OPEN_RECEIVABLES')).toBeNull();
        expect(el('erp-migration-approve-ASSETS')?.getAttribute('href')).toBe('/t/acme/erp/assets?book=book-1');
    });

    it('asks for the rest until none is left, and stops when a portion moved nothing', async () => {
        const over = (waiting: number) => partOf('CUSTOMERS', { partStatus: 'LOADING', waiting, loaded: 3 - waiting });
        render(<PackClient initial={signed([partOf('CUSTOMERS', { waiting: 2, held: 1 })], { loadKinds: ['CUSTOMERS'] })} />);
        await click('erp-migration-load-CUSTOMERS');
        answers = [2, 1, 1].map((waiting) => ({ status: 200, body: { part: over(waiting), more: true } }));
        await click('erp-migration-load-confirm');
        // Held records are tried again once, at the start.
        expect(sentTo('/parts/CUSTOMERS/load')).toEqual([{ retryHeld: true }, {}, {}]);
        expect(mockToast.success).toHaveBeenCalledTimes(1);
    });

    it('keeps what was brought over when an answer is lost', async () => {
        render(<PackClient initial={signed([partOf('CUSTOMERS')], { loadKinds: ['CUSTOMERS'] })} />);
        await click('erp-migration-load-CUSTOMERS');
        answers = [{ status: 200, body: { part: partOf('CUSTOMERS', { waiting: 1, loaded: 2 }), more: true } }, 'NO_ANSWER'];
        await click('erp-migration-load-confirm');
        expect(el('erp-migration-load-error')).not.toBeNull();
        expect(el('erp-migration-load-progress')?.textContent).toContain('2 of 3');
        expect((el('erp-migration-load-confirm') as HTMLButtonElement).disabled).toBe(false);
    });
});

// ─── Upload ──────────────────────────────────────────────────────────────

describe('uploading a file', () => {
    const file = (text: string) => {
        const bytes = new TextEncoder().encode(text);
        const f = new File([bytes], 'rows.csv', { type: 'text/csv' });
        Object.defineProperty(f, 'arrayBuffer', { value: () => Promise.resolve(bytes.buffer) });
        return f;
    };
    const pick = async (text: string) =>
        act(async () => {
            fireEvent.change(el('erp-migration-upload-file') as HTMLInputElement, { target: { files: [file(text)] } });
        });
    const HEAD = 'Record number,Account,Side,Amount';
    const open = async (parts: MigrationPartWire[] = []) => {
        render(<PackClient initial={packOf({ parts, can: { stage: true, stageKinds: ['OPENING_BALANCES'] } })} />);
        await click('erp-migration-upload');
        await choose('erp-migration-upload-kind', 'OPENING_BALANCES');
    };
    const confirm = () => el('erp-migration-upload-dialog-confirm') as HTMLButtonElement;

    it('asks which decimal sign the file has, and never guesses it', async () => {
        await open();
        await pick(`${HEAD}\n1,411,Debit,10.00\n`);
        expect(confirm().disabled).toBe(true);
        expect(el('erp-migration-upload-ready')).toBeNull();
        await choose('erp-migration-upload-decimal', '.');
        expect(el('erp-migration-upload-ready')?.textContent).toContain('1');
        await click('erp-migration-upload-dialog-confirm');
        expect(sentTo(`${PACK}/rows`)).toEqual([{ rowKind: 'OPENING_BALANCES', fromLine: 1, rows: [{ sourceId: '1', content: { accountCode: '411', side: 'DEBIT', amount: '10.00' } }] }]);
    });

    it('names a wrong cell by its line and heading, and sends nothing', async () => {
        await open();
        await choose('erp-migration-upload-decimal', '.');
        await pick(`${HEAD}\n1,411,Debit,10.00\n2,411,Debit,ten\n`);
        const said = el('erp-migration-upload-refused')?.textContent ?? '';
        expect(said).toContain('Line 3, Amount:');
        expect(confirm().disabled).toBe(true);
        expect(mockFetch).not.toHaveBeenCalled();
    });

    it('sends 500 at a time, and an unanswered piece again as it was', async () => {
        await open();
        await choose('erp-migration-upload-decimal', '.');
        await pick(`${HEAD}\n${Array.from({ length: 501 }, (_, i) => `${i + 1},411,Debit,1.00`).join('\n')}\n`);
        answers = [{ status: 201, body: { staged: 500 } }, 'NO_ANSWER'];
        await click('erp-migration-upload-dialog-confirm');
        expect(el('erp-migration-upload-progress')?.textContent).toContain('500 of 501');
        await click('erp-migration-upload-dialog-confirm');
        const sent = sentTo(`${PACK}/rows`);
        expect(sent.map((s) => [s.fromLine, (s.rows as unknown[]).length])).toEqual([[1, 500], [501, 1], [501, 1]]);
        expect(sent[2]).toEqual(sent[1]);
        expect(mockToast.success).toHaveBeenCalledTimes(1);
    });

    it('asks what a second file holds, and continues after what is there', async () => {
        await open([partOf('OPENING_BALANCES', { rowCount: 3 })]);
        await choose('erp-migration-upload-decimal', '.');
        await pick(`${HEAD}\n4,411,Debit,1.00\n`);
        expect(confirm().disabled).toBe(true);
        await choose('erp-migration-upload-place', 'next');
        await click('erp-migration-upload-dialog-confirm');
        expect(sentTo(`${PACK}/rows`)[0].fromLine).toBe(4);
    });
});

// ─── Sign and accept ─────────────────────────────────────────────────────

describe('signing', () => {
    const open = async (findings: unknown[]) => {
        mockSwrStore.set(`${PACK}/manifest`, previewOf(findings, { version: 8 }));
        mockSwrStore.set('/erp/books/book-1/accounts?kind=POSTING&controlKind=NONE', { items: [{ code: '609', label: 'Other costs' }] });
        render(<PackClient initial={packOf({ parts: [partOf('OPENING_BALANCES')], can: { sign: true } })} />);
        await click('erp-migration-sign');
    };

    it('signs the proof that is on screen', async () => {
        await open([]);
        await click('erp-migration-sign-dialog-confirm');
        expect(sentTo(`${PACK}/sign`)).toEqual([{ expectedVersion: 8, manifestHash: HASH }]);
    });

    it('signs nothing while something must be put right, and asks for the account the cents go to', async () => {
        await open([{ code: 'ERP_MIGRATION_ROUNDING_ACCOUNT', rowKind: 'OPENING_BALANCES' }]);
        expect((el('erp-migration-sign-dialog-confirm') as HTMLButtonElement).disabled).toBe(true);
        expect(screen.getByTestId('erp-migration-sign-rounding')).not.toBeNull();
        expect(screen.queryByTestId('erp-migration-sign-stock')).toBeNull();
    });

    it('reads a proof that changed and waits for the person', async () => {
        await open([]);
        mockMutate.mockClear();
        answers = [refusal(409, 'ERP_MIGRATION_MANIFEST_CHANGED')];
        await click('erp-migration-sign-dialog-confirm');
        expect(el('erp-migration-sign-changed')).not.toBeNull();
        expect(mockMutate).toHaveBeenCalled();
        expect(sentTo(`${PACK}/sign`)).toHaveLength(1);
    });
});

describe('the comparison', () => {
    const reading = (accepts: boolean) => ({
        packId: 'pack-1', version: 7, accepts,
        parts: [
            {
                rowKind: 'OPENING_BALANCES', packNo: 3, state: accepts ? 'MATCHES' : 'DIFFERS', signed: 2, loaded: 2, setAside: 0, waiting: 0, held: 0,
                differences: accepts ? [] : [{ code: 'AMOUNT_DIFFERS', key: '411', expected: '1000.00', found: '999.99' }],
            },
            { rowKind: 'ASSETS', packNo: 3, state: 'NONE', signed: 0, loaded: 0, setAside: 0, waiting: 0, held: 0, differences: [] },
        ],
    });
    const pack = packOf({ packStatus: 'SIGNED', parts: [partOf('OPENING_BALANCES', { partStatus: 'APPROVED', waiting: 0, loaded: 2 })], can: { accept: true } });

    it('words each difference with its account and both amounts, and does not accept over one', async () => {
        mockSwrStore.set(`${PACK}/reading`, reading(false));
        render(<PackClient initial={pack} />);
        await tab(/Reconciliation/);
        const said = screen.getByTestId('erp-migration-reading-OPENING_BALANCES').textContent ?? '';
        expect(said).toContain('411');
        expect(said).toContain('€1,000.00');
        expect(said).toContain('€999.99');
        await click('erp-migration-accept');
        expect((el('erp-migration-accept-confirm') as HTMLButtonElement).disabled).toBe(true);
    });

    it('accepts what agrees, naming the version', async () => {
        mockSwrStore.set(`${PACK}/reading`, reading(true));
        render(<PackClient initial={pack} />);
        await click('erp-migration-accept');
        await click('erp-migration-accept-confirm');
        expect(sentTo(`${PACK}/accept`)).toEqual([{ expectedVersion: 7 }]);
    });
});

// ─── Records ─────────────────────────────────────────────────────────────

describe('the records', () => {
    const HELD = `${PACK}/rows?rowKind=CUSTOMERS&limit=50&rowStatus=HELD`;
    const pack = (setAsideKinds: MigrationKind[]) => packOf({ packStatus: 'SIGNED', parts: [partOf('CUSTOMERS', { partStatus: 'LOADING', waiting: 0, held: 1, loaded: 2 })], can: { setAsideKinds } });

    it('opens on what is held and says why, and leaves one out with a reason', async () => {
        mockSwrStore.set(HELD, { contentShown: true, nextAfterLine: null, rows: [rowOf()] });
        render(<PackClient initial={pack(['CUSTOMERS'])} />);
        await tab(/Records/);
        expect(screen.getAllByText('Alfa Ltd').length).toBeGreaterThan(0);
        await click('erp-migration-set-aside-4');
        await choose('erp-migration-set-aside-code', 'NOT_NEEDED');
        await click('erp-migration-set-aside-confirm');
        expect(sentTo('/rows/row-1/set-aside')).toEqual([{ code: 'NOT_NEEDED' }]);
    });

    it('offers to leave out only what the server says may be', async () => {
        mockSwrStore.set(HELD, { contentShown: true, nextAfterLine: null, rows: [rowOf({ mayBeSetAside: false })] });
        render(<PackClient initial={pack(['CUSTOMERS'])} />);
        await tab(/Records/);
        expect(el('erp-migration-set-aside-4')).toBeNull();
    });

    it('shows withheld records as withheld', async () => {
        mockSwrStore.set(HELD, { contentShown: false, nextAfterLine: null, rows: [rowOf({ content: null, sourceId: null })] });
        render(<PackClient initial={pack([])} />);
        await tab(/Records/);
        expect(el('erp-migration-rows-withheld')).not.toBeNull();
        expect(within(screen.getByTestId('erp-migration-rows-table')).queryByText('C-4')).toBeNull();
    });
});
