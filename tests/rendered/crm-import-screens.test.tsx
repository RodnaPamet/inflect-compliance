/**
 * The CRM import screens (Inflect Business P03.3c), rendered.
 *
 *   1. The pure parts: what happens to each row (a reject says why by its
 *      code; a match on a record the caller cannot see is never named), where
 *      an import stands, when a row may be decided, the source code a file
 *      name suggests, and the reason a refusal carries.
 *   2. The upload sends one multipart request with the file, what it holds,
 *      the source and an import key; a retry in the same window reuses the
 *      key, and a refusal of the file is worded by its reason.
 *   3. The rows say what happens to each; only a flagged row offers a
 *      decision, and the decision names the suggested record chosen.
 *   4. Commit keeps asking until nothing is left to commit.
 *   5. Reversing asks first, and its confirmation starts with "Remove".
 */
import * as React from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';

jest.mock('next-intl', () => {
    const en = jest.requireActual('../../messages/en.json') as Record<string, unknown>;
    const resolve = (ns: string, key: string): unknown =>
        `${ns}.${key}`.split('.').reduce<unknown>(
            (o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined),
            en,
        );
    const cache = new Map<string, (key: string, params?: Record<string, unknown>) => string>();
    const make = (ns: string) => {
        const hit = cache.get(ns);
        if (hit) return hit;
        const t = (key: string, params?: Record<string, unknown>) => {
            let v = resolve(ns, key);
            if (typeof v !== 'string') return key;
            if (params)
                for (const [p, val] of Object.entries(params))
                    v = (v as string).replace(new RegExp('\\{' + p + '\\}', 'g'), String(val));
            return v as string;
        };
        cache.set(ns, t);
        return t;
    };
    return { useTranslations: (ns: string) => make(ns), useLocale: () => 'en' };
});

const mockRefresh = jest.fn();
jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme', importId: 'imp-1' }),
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: mockRefresh, back: jest.fn(), forward: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/crm/imports/imp-1',
    useSearchParams: () => new URLSearchParams(''),
}));

jest.mock('@/lib/tenant-context-provider', () => ({
    ...jest.requireActual('@/lib/tenant-context-provider'),
    useTenantContext: () => ({ tenantSlug: 'acme' }),
    useTenantHref: () => (path: string) => `/t/acme${path}`,
    useTenantApiUrl: () => (path: string) => `/api/t/acme${path}`,
}));

jest.mock('@/components/ui/user-combobox', () => ({
    useTenantMembers: () => ({ data: [{ id: 'u-ana', name: 'Ana Petrova', email: 'ana@example.test' }] }),
}));

const mockMutate = jest.fn();
jest.mock('@/lib/hooks/use-tenant-swr', () => ({
    useTenantSWR: (_path: string | null, options?: { fallbackData?: unknown }) => ({
        data: options?.fallbackData,
        error: undefined,
        isLoading: false,
        mutate: mockMutate,
    }),
}));

const mockToast = { success: jest.fn(), error: jest.fn(), info: jest.fn(), warning: jest.fn() };
jest.mock('@/components/ui/hooks', () => ({
    ...jest.requireActual('@/components/ui/hooks'),
    useToast: () => mockToast,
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
        <select
            data-testid={id}
            value={selected?.value ?? '__none'}
            onChange={(e) => setSelected(options.find((o) => o.value === e.target.value) ?? null)}
        >
            <option value="__none">—</option>
            {options.map((o) => (
                <option key={o.value} value={o.value}>
                    {o.label}
                </option>
            ))}
        </select>
    ),
}));

jest.mock('@/components/ui/tooltip', () => ({
    __esModule: true,
    Tooltip: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    TooltipProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    InfoTooltip: ({ content }: { content: string }) => <span>{content}</span>,
    DynamicTooltipWrapper: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

import { refusalReasonOf } from '@/app/t/[tenantSlug]/(app)/crm/_shared/crm-ui';
import {
    importRowsPath,
    importStepOf,
    mayDecideRow,
    rowOutcomeOf,
    sourceCodeFromFileName,
    startingMapping,
    type CrmImportDetail,
    type CrmImportRowItem,
} from '@/app/t/[tenantSlug]/(app)/crm/imports/import-ui';
import { ImportDetailClient } from '@/app/t/[tenantSlug]/(app)/crm/imports/[importId]/ImportDetailClient';
import { NewImportModal } from '@/app/t/[tenantSlug]/(app)/crm/imports/NewImportModal';

function batch(over: Partial<CrmImportDetail> = {}): CrmImportDetail {
    return {
        id: 'imp-1',
        kind: 'PEOPLE',
        status: 'READY',
        reversing: false,
        sourceCode: 'old-crm',
        encoding: 'utf-8',
        delimiter: ',',
        headers: ['ID', 'Name', 'Email'],
        mapping: { externalId: 0, fullName: 1, email: 2 },
        suggestedMapping: { externalId: 0, fullName: 1, email: 2 },
        defaultJurisdiction: null,
        rowCount: 4,
        counts: {
            byStatus: { STAGED: 0, REJECTED: 1, READY: 2, NEEDS_REVIEW: 1, SKIPPED: 0, COMMITTED: 0 },
            toCreate: 1,
            toMatch: 1,
        },
        version: 3,
        createdByUserId: 'u-ana',
        committedAt: null,
        pausedAt: null,
        reversedAt: null,
        createdAt: '2026-12-13T10:00:00.000Z',
        ...over,
    };
}

function row(over: Partial<CrmImportRowItem>): CrmImportRowItem {
    return {
        id: 'row-1',
        lineNumber: 2,
        cells: ['p-1', 'Мария Иванова', 'maria@example.test'],
        status: 'READY',
        plan: 'CREATE',
        rejectReason: null,
        matchBasis: 'NEW',
        target: null,
        linkAccount: null,
        suggestions: [],
        sameAsLine: null,
        decided: false,
        ...over,
    };
}

const ROWS: CrmImportRowItem[] = [
    row({}),
    row({ id: 'row-2', lineNumber: 3, cells: ['p-2', 'Petar Petrov', 'petar@example.test'], plan: 'MATCH', matchBasis: 'CONTACT_AND_NAME', target: null }),
    row({ id: 'row-3', lineNumber: 4, cells: ['p-3', 'Ivan', 'not-an-address'], status: 'REJECTED', plan: null, rejectReason: 'EMAIL_INVALID', matchBasis: null }),
    row({
        id: 'row-4',
        lineNumber: 5,
        cells: ['p-4', 'Elena Georgieva', ''],
        status: 'NEEDS_REVIEW',
        plan: null,
        matchBasis: 'NAME_SIMILARITY',
        suggestions: [{ id: 'per-9', name: 'Elena Georgieva-Dimova' }],
    }),
];

function renderDetail(b: CrmImportDetail = batch(), rows: CrmImportRowItem[] = ROWS) {
    return render(
        <ImportDetailClient
            batch={b}
            initialRows={{ items: rows, nextCursor: null }}
            initialRowsPath={importRowsPath(b.id, null)}
            kept={[]}
            encodingGuessed={false}
        />,
    );
}

function jsonResponse(status: number, body: unknown) {
    return { ok: status >= 200 && status < 300, status, json: async () => body } as unknown as Response;
}

const originalFetch = global.fetch;
let fetchMock: jest.Mock;
beforeEach(() => {
    fetchMock = jest.fn();
    global.fetch = fetchMock as unknown as typeof fetch;
    jest.clearAllMocks();
});
afterAll(() => {
    global.fetch = originalFetch;
});

describe('the import screens’ pure parts', () => {
    it('says what happens to each row, never naming a record the caller cannot see', () => {
        expect(rowOutcomeOf(row({}))).toEqual({ key: 'outcome.create' });
        expect(rowOutcomeOf(row({ plan: 'MATCH', target: null }))).toEqual({ key: 'outcome.matchHidden' });
        expect(rowOutcomeOf(row({ plan: 'MATCH', target: { id: 'a', name: 'Sofia Bakery' } }))).toEqual({
            key: 'outcome.match',
            values: { name: 'Sofia Bakery' },
        });
        expect(rowOutcomeOf(row({ sameAsLine: 2 }))).toEqual({ key: 'outcome.sameAs', values: { line: 2 } });
        expect(rowOutcomeOf(row({ status: 'REJECTED', rejectReason: 'DUPLICATE_IN_FILE' }))).toEqual({ key: 'reject.DUPLICATE_IN_FILE' });
        expect(rowOutcomeOf(row({ status: 'COMMITTED', target: null }))).toEqual({ key: 'outcome.committed' });
        expect(rowOutcomeOf(row({ status: 'NEEDS_REVIEW', plan: null }))).toEqual({ key: 'outcome.review' });
    });

    it('knows where an import stands and when a row may be decided', () => {
        expect(importStepOf({ status: 'STAGED', reversing: false })).toBe('MAP');
        expect(importStepOf({ status: 'READY', reversing: false })).toBe('MAP');
        expect(importStepOf({ status: 'COMMITTING', reversing: false })).toBe('COMMIT');
        expect(importStepOf({ status: 'PAUSED', reversing: true })).toBe('REVERSING');
        expect(importStepOf({ status: 'REVERSED', reversing: false })).toBe('REVERSED');
        const ready = { status: 'READY' as const, reversing: false };
        expect(mayDecideRow(ready, { status: 'NEEDS_REVIEW', decided: false })).toBe(true);
        expect(mayDecideRow(ready, { status: 'READY', decided: true })).toBe(true);
        expect(mayDecideRow(ready, { status: 'READY', decided: false })).toBe(false);
        expect(mayDecideRow(ready, { status: 'COMMITTED', decided: true })).toBe(false);
        expect(mayDecideRow({ status: 'COMMITTED', reversing: false }, { status: 'NEEDS_REVIEW', decided: false })).toBe(false);
        expect(mayDecideRow({ status: 'PAUSED', reversing: true }, { status: 'NEEDS_REVIEW', decided: false })).toBe(false);
    });

    it('suggests a source code from a file name, and starts from the suggested mapping', () => {
        expect(sourceCodeFromFileName('Old CRM export (2026).csv')).toBe('old-crm-export-2026');
        expect(sourceCodeFromFileName('клиенти.csv')).toBe('');
        expect(startingMapping({ kind: 'ACCOUNTS', mapping: null, suggestedMapping: { name: 1, fullName: 2 } })).toEqual({ name: 1 });
    });

    it('reads a refusal reason only from the error envelope', () => {
        expect(refusalReasonOf({ error: { code: 'BAD_REQUEST', message: 'x', details: { reason: 'CRM_IMPORT_FILE_EMPTY' } } })).toBe(
            'CRM_IMPORT_FILE_EMPTY',
        );
        expect(refusalReasonOf({ error: { details: { reason: 'not a code' } } })).toBeNull();
        expect(refusalReasonOf(null)).toBeNull();
    });
});

describe('the upload', () => {
    function renderUpload() {
        const onStaged = jest.fn();
        render(<NewImportModal open onClose={jest.fn()} onStaged={onStaged} />);
        return { onStaged };
    }

    function chooseFile(name: string) {
        const input = document.getElementById('crm-import-file') as HTMLInputElement;
        const file = new File(['ID,Name\n1,Sofia Bakery\n'], name, { type: 'text/csv' });
        fireEvent.change(input, { target: { files: [file] } });
    }

    it('sends the file, what it holds, the source and one import key, kept across a retry', async () => {
        const { onStaged } = renderUpload();
        chooseFile('Old CRM.csv');
        expect((document.getElementById('crm-import-source') as HTMLInputElement).value).toBe('old-crm');
        fetchMock
            .mockResolvedValueOnce(jsonResponse(503, { error: { code: 'UNAVAILABLE', message: 'Try again.' } }))
            .mockResolvedValueOnce(jsonResponse(201, { batch: { id: 'imp-7' }, replayed: false, encodingCertain: false }));
        await act(async () => {
            fireEvent.click(document.getElementById('crm-import-upload') as HTMLElement);
        });
        expect(onStaged).not.toHaveBeenCalled();
        await act(async () => {
            fireEvent.click(document.getElementById('crm-import-upload') as HTMLElement);
        });
        expect(fetchMock).toHaveBeenCalledTimes(2);
        const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
        expect(url).toBe('/api/t/acme/crm/imports');
        expect(init.method).toBe('POST');
        const first = init.body as FormData;
        const second = (fetchMock.mock.calls[1] as [string, RequestInit])[1].body as FormData;
        expect(first.get('kind')).toBe('ACCOUNTS');
        expect(first.get('sourceCode')).toBe('old-crm');
        expect((first.get('file') as File).name).toBe('Old CRM.csv');
        expect(first.get('encoding')).toBeNull();
        expect(String(first.get('importKey'))).toMatch(/^crm-import-/);
        expect(second.get('importKey')).toBe(first.get('importKey'));
        expect(onStaged).toHaveBeenCalledWith({ id: 'imp-7', replayed: false, encodingCertain: false });
    });

    it('words a refusal of the file by its reason', async () => {
        renderUpload();
        chooseFile('people.csv');
        fetchMock.mockResolvedValueOnce(
            jsonResponse(400, {
                error: { code: 'BAD_REQUEST', message: 'The file cannot be imported.', details: { reason: 'CRM_IMPORT_TOO_MANY_ROWS' } },
            }),
        );
        await act(async () => {
            fireEvent.click(document.getElementById('crm-import-upload') as HTMLElement);
        });
        expect(screen.getByRole('alert')).toHaveTextContent('The file has more than 5,000 rows. Split it and import each part.');
    });

    it('asks for a source code before sending anything', async () => {
        renderUpload();
        chooseFile('клиенти.csv');
        await act(async () => {
            fireEvent.click(document.getElementById('crm-import-upload') as HTMLElement);
        });
        expect(fetchMock).not.toHaveBeenCalled();
        expect(screen.getByRole('alert')).toHaveTextContent('Give the source a code');
    });
});

describe('an import’s rows', () => {
    it('says what happens to each row and offers a decision only on a flagged one', () => {
        renderDetail();
        const table = within(screen.getByTestId('crm-import-rows-table'));
        expect(table.getByText('Мария Иванова')).toBeInTheDocument();
        expect(table.getByText('Creates a new record')).toBeInTheDocument();
        expect(table.getByText('Adds to an existing record')).toBeInTheDocument();
        expect(table.getByText('The email address is not valid.')).toBeInTheDocument();
        // The flagged row's status and its outcome both say it waits on a decision.
        expect(table.getAllByText('Needs a decision')).toHaveLength(2);
        expect(document.getElementById('crm-import-decide-5')).not.toBeNull();
        expect(document.getElementById('crm-import-decide-2')).toBeNull();
        expect(document.getElementById('crm-import-decide-4')).toBeNull();
    });

    it('records the suggested record a person chooses for a flagged row', async () => {
        renderDetail();
        fireEvent.click(document.getElementById('crm-import-decide-5') as HTMLElement);
        expect(screen.getByText('A record with a similar name is already in the CRM.')).toBeInTheDocument();
        fireEvent.change(screen.getByTestId('crm-import-decision-choice'), { target: { value: 'merge:per-9' } });
        fetchMock.mockResolvedValueOnce(jsonResponse(200, { id: 'row-4' }));
        await act(async () => {
            fireEvent.click(document.getElementById('crm-import-decision-save') as HTMLElement);
        });
        const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
        expect(url).toBe('/api/t/acme/crm/imports/imp-1/rows/row-4/decision');
        expect(init.method).toBe('PUT');
        expect(JSON.parse(String(init.body))).toEqual({ decision: 'MERGE', targetId: 'per-9' });
        expect(mockMutate).toHaveBeenCalled();
        expect(mockRefresh).toHaveBeenCalled();
    });
});

describe('committing and reversing', () => {
    it('keeps committing until nothing is left', async () => {
        renderDetail(batch({ status: 'COMMITTING' }));
        fetchMock
            .mockResolvedValueOnce(jsonResponse(200, { batch: { status: 'COMMITTING' }, remaining: 40, needsReview: 0, waiting: 0, created: 10, matched: 0 }))
            .mockResolvedValueOnce(jsonResponse(200, { batch: { status: 'COMMITTED' }, remaining: 0, needsReview: 0, waiting: 0, created: 7, matched: 2 }));
        await act(async () => {
            fireEvent.click(document.getElementById('crm-import-commit') as HTMLElement);
        });
        expect(fetchMock).toHaveBeenCalledTimes(2);
        expect((fetchMock.mock.calls[0] as [string])[0]).toBe('/api/t/acme/crm/imports/imp-1/commit');
        expect(mockToast.success).toHaveBeenCalledWith('Import committed.');
    });

    it('stops and says so when the remaining rows wait for a decision', async () => {
        renderDetail(batch({ status: 'COMMITTING' }));
        fetchMock.mockResolvedValueOnce(
            jsonResponse(200, { batch: { status: 'COMMITTING' }, remaining: 0, needsReview: 1, waiting: 1, created: 7, matched: 2 }),
        );
        await act(async () => {
            fireEvent.click(document.getElementById('crm-import-commit') as HTMLElement);
        });
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(mockToast.info).toHaveBeenCalledWith(expect.stringContaining('2 rows still need a decision'));
    });

    it('asks before reversing, and the confirmation says what it removes', () => {
        renderDetail(batch({ status: 'COMMITTED', committedAt: '2026-12-13T11:00:00.000Z' }));
        expect(document.getElementById('crm-import-commit')).toBeNull();
        fireEvent.click(document.getElementById('crm-import-reverse') as HTMLElement);
        expect(screen.getAllByText('Reverse this import?').length).toBeGreaterThan(0);
        expect(screen.getByRole('button', { name: 'Remove imported records' })).toBeInTheDocument();
        expect(fetchMock).not.toHaveBeenCalled();
    });
});
