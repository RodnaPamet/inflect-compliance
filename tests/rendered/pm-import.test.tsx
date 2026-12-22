/**
 * The PM module's settings, Import (Islestone module A39b; Islestone's
 * `tests/rendered/import-settings.test.tsx`, sub-phase 5.5a, same licensor; its
 * owner decisions 731 to 733 and 738), in English and Bulgarian: the imports
 * and the CSV button only for a person who may run one, nothing read while the
 * deployment keeps imports closed; a chosen file sent as the request's body; an
 * import's page offering exactly the acts its `viewer` names, each on the
 * import's version, with one primary; the mapping and the people saved as
 * edited; "What the import will do" from the dry run; and "Undo import" behind
 * the project's key prefix, typed.
 */
import * as React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { axe } from 'jest-axe';
import { Toaster } from 'sonner';
import { SWRConfig } from 'swr';

let mockLocale: 'en' | 'bg' = 'en';
const mockPush = jest.fn();
jest.mock('next-intl', () => jest.requireActual('../helpers/pm-intl-mock').pmIntlMock(() => mockLocale));
jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: mockPush, replace: jest.fn(), refresh: jest.fn(), back: jest.fn(), forward: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/admin/pm/import',
    useSearchParams: () => new URLSearchParams(),
}));

import { withColumn } from '@/components/pm/import/ImportMapping';
import { ImportSettings } from '@/components/pm/import/ImportSettings';
import { ImportView } from '@/components/pm/import/ImportView';
import { IMPORT_POLL_MS } from '@/components/pm/import/use-imports';
import { getPermissionsForRole } from '@/lib/permissions';
import type { WorkImportDto, WorkImportListItem, WorkImportViewer } from '@/lib/pm/import/types';
import { TenantProvider } from '@/lib/tenant-context-provider';

const NONE: WorkImportViewer = { setMapping: false, setPeople: false, dryRun: false, import: false, stop: false, resume: false, cancel: false, undo: false, importAgain: false };
const MAPPING = {
    version: 1 as const,
    target: { kind: 'new' as const, teamId: 'team1', name: 'Pumps', keyPrefix: 'PMP' },
    columns: [{ target: 'title' as const }, { target: 'status' as const }],
    statuses: {},
    types: {},
    defaultTypeId: 'type1',
    priorities: {},
    defaults: {},
};

function dto(over: Partial<WorkImportDto> = {}): WorkImportDto {
    return {
        id: 'imp1',
        sourceKind: 'CSV',
        status: 'CHECKED',
        version: 4,
        createdAt: '2026-12-17T09:00:00.000Z',
        checkedAt: '2026-12-17T09:01:00.000Z',
        importStartedAt: null,
        completedAt: null,
        undoneAt: null,
        undoUntil: null,
        failureCode: null,
        file: { fileName: 'pumps.csv', encoding: 'windows-1251', encodingCertain: false, delimiter: ';', headers: ['Summary', 'Status'], rowCount: 3, bytes: 120 },
        sample: [['Fix the pump', 'Done']],
        columnValues: { '1': ['Done'] },
        suggested: [{ target: 'title' }, { target: 'status' }],
        mapping: MAPPING,
        dryRun: {
            counts: { WORK_ITEM: { CREATED: 2, REFUSED: 1 } },
            refused: { TITLE_MISSING: 1 },
            notes: {},
            keys: { kept: 0, renumbered: 2 },
            rows: 3,
            blocking: 0,
            values: { statuses: ['done'], types: [], priorities: [] },
        },
        outcome: null,
        progress: null,
        undo: null,
        startedBy: { id: 'u-ada', name: 'Ada' },
        actingUser: { id: 'u-ada', name: 'Ada' },
        previousImportId: null,
        project: null,
        undoConfirmation: null,
        jira: null,
        viewer: { ...NONE, setMapping: true, setPeople: true, dryRun: true, import: true, cancel: true },
        ...over,
    };
}
const ITEM: WorkImportListItem = { id: 'imp1', sourceKind: 'CSV', status: 'COMPLETED', fileName: 'pumps.csv', jira: null, createdAt: '2026-12-17T09:00:00.000Z', completedAt: '2026-12-17T09:05:00.000Z', startedBy: { id: 'u-ada', name: 'Ada' }, created: 2, refused: 1 };
const COMPLETED = dto({
    status: 'COMPLETED',
    version: 9,
    completedAt: '2026-12-17T09:05:00.000Z',
    undoUntil: '2027-01-16',
    outcome: { counts: { WORK_ITEM: { CREATED: 2, REFUSED: 1 } }, refused: { TITLE_MISSING: 1 }, peopleGone: 1 },
    project: { id: 'p1', keyPrefix: 'PMP', name: 'Pumps' },
    undoConfirmation: 'PMP',
    viewer: { ...NONE, undo: true, importAgain: true },
});
const PEOPLE = {
    people: [
        { sourceUserId: 's-ada', name: 'ada@acme.example', suggestedUserId: 'u-ada', matchedUserId: null, basis: 'NOBODY', decided: false },
        { sourceUserId: 's-bo', name: 'Bo', suggestedUserId: null, matchedUserId: null, basis: 'NOBODY', decided: false },
    ],
};

interface Call {
    method: string;
    path: string;
    body: unknown;
    ifMatch: string | null;
    type: string | null;
}
type Answer = { status?: number; body: unknown };
const READS: Record<string, Answer> = {
    'GET /pm/teams': { body: [{ id: 'team1', name: 'Field' }] },
    'GET /pm/teams/team1': { body: { id: 'team1', name: 'Field', workflowStates: [{ id: 'st-done', name: 'Done', category: 'COMPLETED', archivedAt: null }, { id: 'st-old', name: 'Old', category: 'STARTED', archivedAt: '2026-01-01T00:00:00.000Z' }] } },
    'GET /pm/projects': { body: [{ id: 'p-live', teamId: 'team1', name: 'Boilers', keyPrefix: 'BLR', version: 1, archivedAt: null }] },
    'GET /pm/projects/p-live/custom-fields': { body: [{ id: 'cf-site', projectId: 'p-live', name: 'Site', type: 'TEXT', sortKey: 'a', archived: false, options: [] }] },
    'GET /pm/work-item-types': { body: [{ id: 'type1', name: 'Task', archivedAt: null }] },
    'GET /pm/members': { body: [{ id: 'u-ada', name: 'Ada', email: 'ada@acme.example' }] },
    'GET /pm/imports/imp1/people': { body: { people: [] } },
};
/** Answers by `METHOD /path` (a query is left out of the key); anything else is a failure of the test. */
function installFetch(answers: Record<string, Answer | (() => Answer)>): Call[] {
    const calls: Call[] = [];
    const all: Record<string, Answer | (() => Answer)> = { ...READS, ...answers };
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = String(input).replace(/^.*\/api\/t\/acme/, '');
        const method = init?.method ?? 'GET';
        const headers = new Headers(init?.headers);
        calls.push({ method, path, body: typeof init?.body === 'string' ? JSON.parse(init.body) : init?.body, ifMatch: headers.get('If-Match'), type: headers.get('Content-Type') });
        const found = all[`${method} ${path.split('?')[0]}`];
        if (!found) throw new Error(`no answer for ${method} ${path}`);
        const { status = 200, body } = typeof found === 'function' ? found() : found;
        const text = JSON.stringify(body);
        return { ok: status < 400, status, url: path, headers: new Headers(), json: async () => JSON.parse(text), text: async () => text } as Response;
    }) as unknown as typeof fetch;
    return calls;
}
const writes = (calls: Call[]) => calls.filter((c) => c.method !== 'GET');

function renderPage(ui: React.ReactElement) {
    return render(
        <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
            <TenantProvider
                value={{
                    userId: 'u-ada',
                    tenantId: 't-1',
                    tenantSlug: 'acme',
                    tenantName: 'Acme',
                    role: 'ADMIN',
                    membershipRole: 'ADMIN',
                    permissions: { canRead: true, canWrite: true, canAdmin: true, canAudit: false, canExport: true },
                    appPermissions: getPermissionsForRole('ADMIN'),
                    modules: { processCanvas: false, pm: true },
                }}
            >
                <main>{ui}</main>
                <Toaster />
            </TenantProvider>
        </SWRConfig>,
    );
}
const region = (name: string) => screen.findByRole('region', { name });
const view = <ImportView importId="imp1" open />;

beforeEach(() => {
    mockLocale = 'en';
    mockPush.mockClear();
});

describe("a column's target", () => {
    it('leaves the column that had it, except labels, comments and custom fields, which many columns may hold', () => {
        expect(withColumn([{ target: 'title' }, { target: 'ignore' }], 1, { target: 'title' })).toEqual([{ target: 'ignore' }, { target: 'title' }]);
        expect(withColumn([{ target: 'labels' }, { target: 'ignore' }], 1, { target: 'labels' })).toEqual([{ target: 'labels' }, { target: 'labels' }]);
        expect(withColumn([{ target: 'customField', customFieldId: 'a' }, { target: 'ignore' }], 1, { target: 'customField', customFieldId: 'b' })).toHaveLength(2);
        expect(withColumn([{ target: 'title' }, { target: 'status' }], 1, { target: 'ignore' })).toEqual([{ target: 'title' }, { target: 'ignore' }]);
    });
});

describe('settings, Import', () => {
    it('lists the imports, each opening its page, and offers the CSV import, with no axe violations', async () => {
        installFetch({ 'GET /pm/imports': { body: { imports: [ITEM] } } });
        const { container } = renderPage(<ImportSettings canImport open />);
        expect(await screen.findByRole('link', { name: 'pumps.csv' })).toHaveAttribute('href', '/t/acme/admin/pm/import/imp1');
        expect(screen.getByText('2 created, 1 refused')).toBeInTheDocument();
        expect(screen.getByText('Completed')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'CSV import' })).toBeEnabled();
        expect(await axe(container)).toHaveNoViolations();
    });

    it('sends the chosen file as the body, named in the address, and opens the import it made', async () => {
        const calls = installFetch({ 'GET /pm/imports': { body: { imports: [] } }, 'POST /pm/imports/csv': { status: 201, body: dto({ id: 'imp7', status: 'MAPPING' }) } });
        renderPage(<ImportSettings canImport open />);
        expect(await screen.findByText('No imports yet.')).toBeInTheDocument();
        const file = new File(['Summary\nFix the pump\n'], 'помпи & co.csv', { type: 'application/vnd.ms-excel' });
        fireEvent.change(screen.getByTestId('pm-import-file-input'), { target: { files: [file] } });
        await waitFor(() => expect(mockPush).toHaveBeenCalledWith('/t/acme/admin/pm/import/imp7'));
        const [post] = writes(calls);
        expect(post).toMatchObject({ path: `/pm/imports/csv?${new URLSearchParams({ name: 'помпи & co.csv' }).toString()}`, type: 'text/csv' });
        expect(post!.body).toBe(file);
    });

    it('says why a file was refused, and stays on the page', async () => {
        installFetch({ 'GET /pm/imports': { body: { imports: [] } }, 'POST /pm/imports/csv': { status: 400, body: { error: { code: 'BAD_REQUEST', message: 'The file is empty.' } } } });
        renderPage(<ImportSettings canImport open />);
        fireEvent.change(await screen.findByTestId('pm-import-file-input'), { target: { files: [new File([''], 'empty.csv')] } });
        expect(await screen.findByText('The file is empty.')).toBeInTheDocument();
        expect(mockPush).not.toHaveBeenCalled();
    });

    it('offers and reads nothing for a person who may not run one, nor while the deployment keeps imports closed', () => {
        const calls = installFetch({});
        const { unmount } = renderPage(<ImportSettings canImport={false} open />);
        expect(screen.getByText(/is for the people who manage these settings/)).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'CSV import' })).toBeNull();
        unmount();
        renderPage(<ImportSettings canImport open={false} />);
        expect(screen.getByText('Imports are not switched on for this deployment.')).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'CSV import' })).toBeNull();
        expect(calls).toEqual([]);
    });
});

describe('one import', () => {
    it("shows what it will do and sends Import on the import's version, with one primary button", async () => {
        const calls = installFetch({ 'GET /pm/imports/imp1': { body: dto() }, 'POST /pm/imports/imp1/import': { body: dto({ status: 'IMPORTING', version: 5, viewer: { ...NONE, stop: true }, progress: { done: 1, total: 3 } }) }, 'GET /pm/imports': { body: { imports: [] } } });
        const { container } = renderPage(view);
        const check = await region('What the import will do');
        expect(screen.getByRole('heading', { level: 1, name: 'pumps.csv' })).toBeInTheDocument();
        expect(within(check).getByText('3 rows read; 0 keys kept, 2 items numbered anew')).toBeInTheDocument();
        expect(screen.getByText('3 rows, 2 columns, read as windows-1251, separated by semicolons')).toBeInTheDocument();
        expect(within(check).getByText('Title missing: 1')).toBeInTheDocument();
        expect(within(check).getByRole('row', { name: 'Work items 2 1' })).toBeInTheDocument();
        expect(screen.getByText(/The file's encoding was guessed/)).toBeInTheDocument();
        expect(within(check).getAllByRole('button').map((b) => b.textContent)).toEqual(['Import', 'Check the file', 'Cancel import']);
        expect(await axe(container)).toHaveNoViolations();
        fireEvent.click(within(check).getByRole('button', { name: 'Import' }));
        expect(await screen.findByText('1 of 3 rows (33%)')).toBeInTheDocument();
        expect(writes(calls)).toEqual([{ method: 'POST', path: '/pm/imports/imp1/import', body: undefined, ifMatch: '"4"', type: null }]);
        expect(within(await region('What the import will do')).getAllByRole('button').map((b) => b.textContent)).toEqual(['Stop']);
    });

    it('offers nothing the viewer does not name', async () => {
        installFetch({ 'GET /pm/imports/imp1': { body: dto({ viewer: NONE }) } });
        renderPage(view);
        expect(within(await region('What the import will do')).queryAllByRole('button')).toHaveLength(0);
        expect(screen.queryByRole('button', { name: 'Save mapping' })).toBeNull();
        expect(screen.getByRole('textbox', { name: /Project name/ })).toBeDisabled();
    });

    it('says why an act was refused and reads the import again', async () => {
        const calls = installFetch({ 'GET /pm/imports/imp1': { body: dto() }, 'POST /pm/imports/imp1/import': { status: 409, body: { error: { code: 'CONFLICT', message: 'This import has changed. Read it again.' } } } });
        renderPage(view);
        fireEvent.click(within(await region('What the import will do')).getByRole('button', { name: 'Import' }));
        expect(await screen.findByText('This import has changed. Read it again.')).toBeInTheDocument();
        await waitFor(() => expect(calls.filter((c) => c.method === 'GET' && c.path === '/pm/imports/imp1')).toHaveLength(2));
    });

    it('saves the mapping as edited: the target, a column, a status value', async () => {
        const user = userEvent.setup();
        const calls = installFetch({ 'GET /pm/imports/imp1': { body: dto({ dryRun: null }) }, 'PUT /pm/imports/imp1/mapping': { body: dto({ version: 5, dryRun: null }) }, 'GET /pm/imports': { body: { imports: [] } } });
        renderPage(view);
        const mapping = await region('Mapping');
        fireEvent.change(within(mapping).getByRole('textbox', { name: /Key prefix/ }), { target: { value: 'pump' } });
        // The team's live states only.
        await user.click(await within(mapping).findByRole('combobox', { name: 'What Done becomes' }));
        expect(screen.queryByRole('option', { name: 'Old' })).toBeNull();
        await user.click(await screen.findByRole('option', { name: 'Done' }));
        await user.click(within(mapping).getByRole('button', { name: 'Save mapping' }));
        await waitFor(() => expect(writes(calls)).toHaveLength(1));
        expect(writes(calls)[0]).toMatchObject({ method: 'PUT', path: '/pm/imports/imp1/mapping', ifMatch: '"4"', body: { ...MAPPING, target: { ...MAPPING.target, keyPrefix: 'PUMP' }, statuses: { done: 'st-done' } } });
        expect(await screen.findByText(/Mapping saved/)).toBeInTheDocument();
    });

    it('starts a status and a type as the one of the same name, until a mapping is saved', async () => {
        const user = userEvent.setup();
        const fresh = dto({
            dryRun: null,
            mapping: null,
            status: 'MAPPING',
            file: { ...dto().file!, headers: ['Summary', 'Status', 'Type'] },
            sample: [['Fix the pump', 'done', 'TASK']],
            columnValues: { '1': ['DONE ', 'Parked', 'Old'], '2': ['TASK', 'Bug'] },
            suggested: [{ target: 'title' }, { target: 'status' }, { target: 'type' }],
        });
        const calls = installFetch({ 'GET /pm/imports/imp1': { body: fresh }, 'PUT /pm/imports/imp1/mapping': { body: dto({ version: 5, dryRun: null }) }, 'GET /pm/imports': { body: { imports: [] } } });
        renderPage(view);
        const mapping = await region('Mapping');
        await user.click(within(mapping).getByRole('radio', { name: 'An existing project' }));
        await user.click(within(mapping).getByRole('combobox', { name: /^Project/ }));
        await user.click(await screen.findByRole('option', { name: 'BLR · Boilers' }));
        await waitFor(() => expect(within(mapping).getByRole('combobox', { name: 'What DONE becomes' })).toHaveTextContent('Done'));
        // No such state, and one that is archived: the team's default, as before.
        expect(within(mapping).getByRole('combobox', { name: 'What Parked becomes' })).toHaveTextContent("The team's default state");
        expect(within(mapping).getByRole('combobox', { name: 'What Old becomes' })).toHaveTextContent("The team's default state");
        await user.click(within(mapping).getByRole('combobox', { name: 'Type for other rows' }));
        await user.click(await screen.findByRole('option', { name: 'Task' }));
        await user.click(within(mapping).getByRole('button', { name: 'Save mapping' }));
        await waitFor(() => expect(writes(calls)).toHaveLength(1));
        expect(writes(calls)[0]!.body).toEqual({ ...MAPPING, target: { kind: 'existing', projectId: 'p-live' }, columns: [...MAPPING.columns, { target: 'type' }], statuses: { done: 'st-done' }, types: { task: 'type1' }, priorities: {} });
    });

    it("offers an existing project's own fields as columns, and sends no mapping that is not complete", async () => {
        const user = userEvent.setup();
        const calls = installFetch({ 'GET /pm/imports/imp1': { body: dto({ dryRun: null, mapping: null, status: 'MAPPING' }) } });
        renderPage(view);
        const mapping = await region('Mapping');
        await user.click(within(mapping).getByRole('radio', { name: 'An existing project' }));
        await user.click(within(mapping).getByRole('button', { name: 'Save mapping' }));
        expect(await screen.findByText('The mapping is not complete.')).toBeInTheDocument();
        await user.click(within(mapping).getByRole('combobox', { name: /^Project/ }));
        await user.click(await screen.findByRole('option', { name: 'BLR · Boilers' }));
        await user.click(within(mapping).getByRole('combobox', { name: 'What column Summary becomes' }));
        expect(await screen.findByRole('option', { name: 'Field: Site' })).toBeInTheDocument();
        expect(writes(calls)).toEqual([]);
    });

    it('offers each person the address suggests, and saves every one as chosen', async () => {
        const calls = installFetch({ 'GET /pm/imports/imp1': { body: dto() }, 'GET /pm/imports/imp1/people': { body: PEOPLE }, 'PUT /pm/imports/imp1/people': { body: dto({ version: 5 }) }, 'GET /pm/imports': { body: { imports: [] } } });
        const { container } = renderPage(view);
        const people = await region('People');
        expect(within(people).getByText('Suggested by address')).toBeInTheDocument();
        expect(within(people).getByText('Not decided')).toBeInTheDocument();
        await waitFor(() => expect(within(people).getByRole('combobox', { name: 'Member for ada@acme.example' })).toHaveTextContent('Ada'));
        expect(await axe(container)).toHaveNoViolations();
        fireEvent.click(within(people).getByRole('button', { name: 'Save people' }));
        await waitFor(() => expect(writes(calls)).toHaveLength(1));
        expect(writes(calls)[0]).toMatchObject({ method: 'PUT', path: '/pm/imports/imp1/people', ifMatch: '"4"', body: { people: [{ sourceUserId: 's-ada', userId: 'u-ada' }, { sourceUserId: 's-bo', userId: null }] } });
    });

    it('still names whom each person became once the import is done', async () => {
        const matched = { people: [{ ...PEOPLE.people[0], matchedUserId: 'u-ada', basis: 'EMAIL', decided: true }] };
        installFetch({ 'GET /pm/imports/imp1': { body: COMPLETED }, 'GET /pm/imports/imp1/people': { body: matched } });
        renderPage(view);
        const person = await screen.findByRole('combobox', { name: 'Member for ada@acme.example' });
        await waitFor(() => expect(person).toHaveTextContent('Ada'));
        expect(person).toBeDisabled();
        expect(screen.queryByRole('button', { name: 'Save people' })).toBeNull();
    });

    it('reads an import a job works on again every five seconds, and stops when it is done', async () => {
        jest.useFakeTimers();
        try {
            let status: WorkImportDto['status'] = 'CHECKING';
            const calls = installFetch({ 'GET /pm/imports/imp1': () => ({ body: dto({ status, dryRun: null, mapping: null, viewer: NONE }) }) });
            const reads = () => calls.filter((c) => c.path === '/pm/imports/imp1').length;
            renderPage(view);
            await act(async () => void (await jest.advanceTimersByTimeAsync(10)));
            expect(screen.getByText('Checking the file…')).toBeInTheDocument();
            expect(reads()).toBe(1);
            status = 'CHECKED';
            await act(async () => void (await jest.advanceTimersByTimeAsync(IMPORT_POLL_MS)));
            expect(reads()).toBe(2);
            await act(async () => void (await jest.advanceTimersByTimeAsync(3 * IMPORT_POLL_MS)));
            expect(reads()).toBe(2);
        } finally {
            jest.useRealTimers();
        }
    });

    it('names what a failed import stopped at, and a code it has no sentence for as it is', async () => {
        installFetch({ 'GET /pm/imports/imp1': { body: dto({ status: 'FAILED', failureCode: 'IMPORTER_GONE', dryRun: { ...dto().dryRun!, notes: { NEW_CODE: 2 } }, viewer: NONE }) } });
        renderPage(view);
        expect(await screen.findByText('The import stopped: The person running the import is no longer a member')).toBeInTheDocument();
        expect(screen.getByText('NEW_CODE: 2')).toBeInTheDocument();
    });

    it("undoes it only once the project's key prefix is typed, on its version", async () => {
        const calls = installFetch({ 'GET /pm/imports/imp1': { body: COMPLETED }, 'POST /pm/imports/imp1/undo': { body: { ...COMPLETED, status: 'UNDOING', version: 10, viewer: NONE } }, 'GET /pm/imports': { body: { imports: [] } } });
        const { container } = renderPage(view);
        const outcome = await region('What the import did');
        expect(within(outcome).getByRole('link', { name: 'Download refused rows' })).toHaveAttribute('href', '/api/t/acme/pm/imports/imp1/refused.csv');
        expect(within(outcome).getByText('1 person had left and was written as nobody.')).toBeInTheDocument();
        expect(within(outcome).getByRole('button', { name: 'Import again' })).toBeInTheDocument();
        expect(await axe(container)).toHaveNoViolations();
        fireEvent.click(within(outcome).getByRole('button', { name: 'Undo import' }));
        const dialog = await screen.findByRole('dialog');
        const confirm = within(dialog).getByRole('button', { name: 'Undo import' });
        expect(confirm).toBeDisabled();
        fireEvent.change(within(dialog).getByRole('textbox', { name: /Type PMP/ }), { target: { value: 'PMP' } });
        fireEvent.click(confirm);
        await waitFor(() => expect(writes(calls)).toMatchObject([{ path: '/pm/imports/imp1/undo', ifMatch: '"9"', body: { confirmation: 'PMP' } }]));
    });

    it('says what an undo deleted and kept', async () => {
        installFetch({ 'GET /pm/imports/imp1': { body: { ...COMPLETED, status: 'UNDONE', undo: { deleted: 1, kept: 2, projectDeleted: false }, undoConfirmation: null, viewer: NONE } } });
        renderPage(view);
        expect(await screen.findByText('1 item deleted by the undo, 2 items kept because somebody changed them')).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Undo import' })).toBeNull();
    });

    it('reads in Bulgarian', async () => {
        mockLocale = 'bg';
        installFetch({ 'GET /pm/imports/imp1': { body: dto() }, 'GET /pm/imports/imp1/people': { body: PEOPLE } });
        const { container } = renderPage(view);
        const check = await region('Какво ще направи импортирането');
        expect(within(check).getByText('Прочетени са 3 реда; 0 ключа се запазват, 2 елемента получават нови номера')).toBeInTheDocument();
        expect(within(check).getByRole('button', { name: 'Проверка на файла' })).toBeInTheDocument();
        expect(await region('Хора')).toBeInTheDocument();
        expect(await axe(container)).toHaveNoViolations();
    });
});
