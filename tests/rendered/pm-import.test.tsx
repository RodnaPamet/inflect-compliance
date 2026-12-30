/**
 * The PM module's settings, Import (Islestone module A39b; Islestone's
 * `tests/rendered/import-settings.test.tsx`, sub-phase 5.5a, same licensor; its
 * owner decisions 731 to 733 and 738), in English and Bulgarian: the imports
 * and the CSV button only for a person who may run one, nothing read while the
 * deployment keeps imports closed; a chosen file sent as the request's body; an
 * import's page offering exactly the acts its `viewer` names, each on the
 * import's version, with one primary; the mapping and the people saved as
 * edited; "What the import will do" from the dry run; and "Undo import" behind
 * the project's key prefix, typed. For Jira (A39e, sub-phase 5.5b): the connected
 * sites with never more of a token than its last four characters, a project
 * chosen from one, its mapping, reading Jira again, importing again, and an
 * item's imported history. For Linear (A40b): the same of a workspace and its team,
 * in Linear's own words, beside Jira's or alone.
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
import { ImportedChanges } from '@/components/pm/work-items/detail/imported-changes';
import { __resetPendingUndoToastsForTest } from '@/components/ui/hooks/use-toast-with-undo';
import { getPermissionsForRole } from '@/lib/permissions';
import type { ImportSourceDto, JiraImportView, LinearImportView, WorkImportDto, WorkImportListItem, WorkImportViewer } from '@/lib/pm/import/types';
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
        linear: null,
        viewer: { ...NONE, setMapping: true, setPeople: true, dryRun: true, import: true, cancel: true },
        ...over,
    };
}
const ITEM: WorkImportListItem = { id: 'imp1', sourceKind: 'CSV', status: 'COMPLETED', fileName: 'pumps.csv', jira: null, linear: null, createdAt: '2026-12-17T09:00:00.000Z', completedAt: '2026-12-17T09:05:00.000Z', startedBy: { id: 'u-ada', name: 'Ada' }, created: 2, refused: 1 };
const COMPLETED = dto({
    status: 'COMPLETED',
    version: 9,
    completedAt: '2026-12-17T09:05:00.000Z',
    undoUntil: '2027-01-16',
    outcome: { counts: { WORK_ITEM: { CREATED: 2, REFUSED: 1 } }, refused: { TITLE_MISSING: 1 }, peopleGone: 1 },
    project: { id: 'p1', keyPrefix: 'PMP', name: 'Pumps', isPrivate: false },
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
    'GET /pm/import-sources': { body: { sources: [] } },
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
// A removal is sent when its undo window closes, five seconds later: not into the next test.
afterEach(() => __resetPendingUndoToastsForTest());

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
        const calls = installFetch({ 'GET /pm/imports/imp1': { body: dto() }, 'POST /pm/imports/imp1/import': { body: dto({ status: 'IMPORTING', version: 5, viewer: { ...NONE, stop: true }, progress: { done: 1, total: 3 }, outcome: { counts: {}, refused: {}, peopleGone: 0 } }) }, 'GET /pm/imports': { body: { imports: [] } } });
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
        // Nothing is counted before it stops, so nothing is said of it.
        expect(screen.queryByRole('heading', { name: 'What the import did' })).toBeNull();
    });

    it('names the columns it leaves by their headers, the fullest thirty, and counts the rest', async () => {
        const leftFields = [{ name: 'Projects', column: 14, count: 3 }, { name: null, column: 15, count: 1 }, ...Array.from({ length: 33 }, (_, i) => ({ name: `Extra ${i}`, column: 16 + i, count: 1 }))];
        installFetch({ 'GET /pm/imports/imp1': { body: dto({ dryRun: { ...dto().dryRun!, refused: {}, notImported: { estimates: 1, hidden: 0 }, leftFields } }) } });
        const { container } = renderPage(view);
        const check = await region('What the import will do');
        const list = within(check).getByRole('list', { name: 'What it will not import' });
        const lines = within(list).getAllByRole('listitem').map((li) => li.textContent);
        expect(lines.slice(0, 4)).toEqual(['The estimate of 1 item, in a unit their team does not estimate in', 'Column Projects, filled in on 3 rows', 'Column 15, filled in on 1 row', 'Column Extra 0, filled in on 1 row']);
        expect(lines).toHaveLength(32);
        expect(lines[31]).toBe('And 5 more');
        expect(await axe(container)).toHaveNoViolations();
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

    it('says what the mapping still needs, and goes to the first of it', async () => {
        const user = userEvent.setup();
        const calls = installFetch({ 'GET /pm/imports/imp1': { body: dto({ dryRun: null, mapping: null, status: 'MAPPING', suggested: [] }) } });
        renderPage(view);
        const mapping = await region('Mapping');
        const save = within(mapping).getByRole('button', { name: 'Save mapping' });
        await user.click(save);
        expect(await screen.findByText('The mapping still needs: Team, Project name, Key prefix, a column that becomes the title, Type for other rows.')).toBeInTheDocument();
        expect(within(mapping).getByRole('combobox', { name: 'Team' })).toHaveFocus();
        await user.type(within(mapping).getByRole('textbox', { name: /^Project name/ }), 'Roof');
        await user.type(within(mapping).getByRole('textbox', { name: /^Key prefix/ }), '1');
        await user.click(save);
        expect(await screen.findByText(/still needs: Team, a key prefix of 2 to 10 capital letters and digits, a letter first, a column/)).toBeInTheDocument();
        expect(writes(calls)).toEqual([]);
    });

    it("offers an existing project's own fields as columns, and sends no mapping that is not complete", async () => {
        const user = userEvent.setup();
        const calls = installFetch({ 'GET /pm/imports/imp1': { body: dto({ dryRun: null, mapping: null, status: 'MAPPING' }) } });
        renderPage(view);
        const mapping = await region('Mapping');
        await user.click(within(mapping).getByRole('radio', { name: 'An existing project' }));
        await user.click(within(mapping).getByRole('button', { name: 'Save mapping' }));
        expect(await screen.findByText(/^The mapping still needs: Project/)).toBeInTheDocument();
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

    it('keeps a match with somebody who has no seat, marked, and offers them for nobody else (8.1d)', async () => {
        const matched = { people: [{ ...PEOPLE.people[0], matchedUserId: 'u-late', basis: 'CHOSEN', decided: true }, PEOPLE.people[1]] };
        const members = [{ id: 'u-ada', name: 'Ada', email: 'ada@acme.example' }, { id: 'u-late', name: 'Late', email: 'late@acme.example', away: 'NO_SEAT' }];
        const calls = installFetch({ 'GET /pm/imports/imp1': { body: dto() }, 'GET /pm/imports/imp1/people': { body: matched }, 'GET /pm/members': { body: members }, 'PUT /pm/imports/imp1/people': { body: dto({ version: 5 }) }, 'GET /pm/imports': { body: { imports: [] } } });
        renderPage(view);
        const people = await region('People');
        await waitFor(() => expect(within(people).getByRole('combobox', { name: 'Member for ada@acme.example' })).toHaveTextContent('Late (no seat)'));
        fireEvent.click(within(people).getByRole('button', { name: 'Save people' }));
        await waitFor(() => expect(writes(calls)).toHaveLength(1));
        expect(writes(calls)[0]).toMatchObject({ body: { people: [{ sourceUserId: 's-ada', userId: 'u-late' }, { sourceUserId: 's-bo', userId: null }] } });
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

    it('says that the project it makes will be private again, and marks the private one it made (8.4d)', async () => {
        installFetch({ 'GET /pm/imports/imp1': { body: dto({ dryRun: { ...dto().dryRun!, privateTo: 3 } }) } });
        const { unmount } = renderPage(view);
        expect(within(await region('What the import will do')).getByText('The project this makes is private, as the earlier one was. In it: 3 people.')).toBeInTheDocument();
        unmount();
        installFetch({ 'GET /pm/imports/imp1': { body: { ...COMPLETED, project: { ...COMPLETED.project!, isPrivate: true } } } });
        renderPage(view);
        expect(await screen.findByTestId('pm-private-mark')).toHaveTextContent('Private');
        expect(screen.queryByText(/as the earlier one was/)).toBeNull();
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
        expect(within(outcome).getByText('1 person had left or cannot see the project, and was written as nobody.')).toBeInTheDocument();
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
        expect(await screen.findByText('1 item deleted by the undo, 2 items kept because somebody worked on them')).toBeInTheDocument();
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

const SOURCE: ImportSourceDto = {
    id: 'src1',
    kind: 'JIRA',
    site: 'alpine.atlassian.net',
    label: 'Alpine',
    credentialHint: 'x9Z1',
    refused: false,
    lastUsedAt: null,
    createdAt: '2026-12-17T09:00:00.000Z',
    connectedBy: { id: 'u-ada', name: 'Ada' },
};
const JIRA: JiraImportView = {
    sourceId: 'src1',
    sourceRemoved: false,
    site: 'alpine.atlassian.net',
    jql: 'labels = pumps',
    staging: { issues: 3, done: true },
    mapping: null,
    catalogue: {
        project: { id: '10000', key: 'ALP', name: 'Alpine line' },
        statuses: [
            { id: '1', name: 'To Do', category: 'new' },
            { id: '3', name: 'Done', category: 'done' },
        ],
        types: [{ id: '10001', name: 'Task', subtask: false }],
        priorities: ['Highest'],
        linkTypes: [{ id: '10010', name: 'Blocks', inward: 'is blocked by', outward: 'blocks' }],
        versions: [],
        fields: { sprint: null, storyPoints: null, startDate: null },
    },
};
const jiraDto = (over: Partial<WorkImportDto> = {}, jira: Partial<JiraImportView> = {}) => dto({ sourceKind: 'JIRA', file: null, sample: [], columnValues: {}, suggested: [], mapping: null, jira: { ...JIRA, ...jira }, ...over });
const NO_IMPORTS: Record<string, Answer> = { 'GET /pm/imports': { body: { imports: [] } } };

describe('settings, Import, the connected Jira sites', () => {
    it('lists each with its token by its last four characters, and connects one with the site, the email and the token', async () => {
        const calls = installFetch({ ...NO_IMPORTS, 'GET /pm/import-sources': { body: { sources: [SOURCE] } }, 'POST /pm/import-sources': { status: 201, body: { ...SOURCE, id: 'src2', site: 'beta.atlassian.net', label: 'beta.atlassian.net' } } });
        const { container } = renderPage(<ImportSettings canImport open jiraOpen />);
        const sites = await region('Connected Jira sites');
        expect(within(sites).getByText('alpine.atlassian.net · token ending x9Z1 · connected by Ada · last used never')).toBeInTheDocument();
        expect(await axe(container)).toHaveNoViolations();
        fireEvent.click(within(sites).getByRole('button', { name: 'Connect Jira' }));
        const dialog = await screen.findByRole('dialog');
        const connect = within(dialog).getByRole('button', { name: 'Connect' });
        expect(connect).toBeDisabled();
        fireEvent.change(within(dialog).getByLabelText(/^Site/), { target: { value: 'beta.atlassian.net' } });
        fireEvent.change(within(dialog).getByLabelText(/^Account email/), { target: { value: 'me@example.test' } });
        const token = within(dialog).getByLabelText(/^API token/);
        expect(token).toHaveAttribute('type', 'password');
        fireEvent.change(token, { target: { value: 'secret-token-1234' } }); // pragma: allowlist secret
        fireEvent.click(connect);
        expect(await screen.findByText('Connected beta.atlassian.net.')).toBeInTheDocument();
        expect(writes(calls)).toMatchObject([{ method: 'POST', path: '/pm/import-sources', body: { kind: 'JIRA', site: 'beta.atlassian.net', email: 'me@example.test', token: 'secret-token-1234' } }]); // pragma: allowlist secret
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    });

    it('keeps the dialog open with the reason when Jira refuses the token', async () => {
        installFetch({ ...NO_IMPORTS, 'GET /pm/import-sources': { body: { sources: [{ ...SOURCE, refused: true }] } }, 'POST /pm/import-sources': { status: 400, body: { error: { code: 'BAD_REQUEST', message: 'Jira refused the token.' } } } });
        renderPage(<ImportSettings canImport open jiraOpen />);
        const sites = await region('Connected Jira sites');
        expect(within(sites).getByRole('alert')).toHaveTextContent("Jira refused this site's token.");
        expect(within(sites).queryByRole('button', { name: 'Import from Jira' })).toBeNull();
        fireEvent.click(within(sites).getByRole('button', { name: 'Connect again' }));
        const dialog = await screen.findByRole('dialog', { name: 'Connect alpine.atlassian.net again' });
        fireEvent.change(within(dialog).getByLabelText(/^Account email/), { target: { value: 'me@example.test' } });
        fireEvent.change(within(dialog).getByLabelText(/^API token/), { target: { value: 'secret-token-1234' } }); // pragma: allowlist secret
        fireEvent.click(within(dialog).getByRole('button', { name: 'Connect' }));
        expect(await within(dialog).findByText('Jira refused the token.')).toBeInTheDocument();
    });

    it("starts an import of one of the site's projects, and opens it", async () => {
        const user = userEvent.setup();
        const calls = installFetch({
            ...NO_IMPORTS,
            'GET /pm/import-sources': { body: { sources: [SOURCE] } },
            'GET /pm/import-sources/src1/catalogue': { body: { projects: [{ id: '10000', key: 'ALP', name: 'Alpine line' }] } },
            'POST /pm/imports': { status: 201, body: jiraDto({ id: 'imp9', status: 'MAPPING' }) },
        });
        renderPage(<ImportSettings canImport open jiraOpen />);
        await user.click(within(await region('Connected Jira sites')).getByRole('button', { name: 'Import from Jira' }));
        const dialog = await screen.findByRole('dialog', { name: 'Import from Alpine' });
        expect(within(dialog).getByRole('button', { name: 'Continue' })).toBeDisabled();
        await user.click(within(dialog).getByRole('combobox', { name: /^Jira project/ }));
        await user.click(await screen.findByRole('option', { name: 'ALP · Alpine line' }));
        fireEvent.change(within(dialog).getByLabelText(/^JQL filter/), { target: { value: ' labels = pumps ' } });
        await user.click(within(dialog).getByRole('button', { name: 'Continue' }));
        await waitFor(() => expect(mockPush).toHaveBeenCalledWith('/t/acme/admin/pm/import/imp9'));
        expect(writes(calls)).toMatchObject([{ path: '/pm/imports', body: { sourceId: 'src1', projectKey: 'ALP', jql: 'labels = pumps' } }]);
    });

    it("shows only the removal while Jira's own switch is closed, and nothing once no site is connected", async () => {
        installFetch({ ...NO_IMPORTS, 'GET /pm/import-sources': { body: { sources: [SOURCE] } } });
        const { unmount } = renderPage(<ImportSettings canImport open />);
        const sites = await region('Connected Jira sites');
        expect(within(sites).getAllByRole('button').map((b) => b.getAttribute('aria-label') ?? b.textContent)).toEqual(['Remove Alpine']);
        fireEvent.click(within(sites).getByRole('button', { name: 'Remove Alpine' }));
        expect(await screen.findByText(/^Removed Alpine\./)).toBeInTheDocument();
        await waitFor(() => expect(screen.queryByRole('region', { name: 'Connected Jira sites' })).toBeNull());
        unmount();
        const calls = installFetch(NO_IMPORTS);
        renderPage(<ImportSettings canImport open />);
        await waitFor(() => expect(calls.some((c) => c.path === '/pm/import-sources')).toBe(true));
        expect(await screen.findByText('No imports yet.')).toBeInTheDocument();
        expect(screen.queryByRole('region', { name: 'Connected Jira sites' })).toBeNull();
    });
});

describe('one Jira import', () => {
    const DRY_RUN = { ...dto().dryRun!, counts: { WORK_ITEM: { CREATED: 3 }, RELATION: { CREATED: 1, REFUSED: 1 } }, refused: { WOULD_CYCLE: 1 }, keys: { kept: 3, renumbered: 0 }, changes: 4, attachmentBytes: 2048, notImported: { worklogs: 2, votes: 1, comments: 0, links: 1, reporters: 3, watchers: 0, affectedVersions: 1, estimates: 2 }, leftFields: [{ name: 'Severity', column: null, count: 2 }] };

    it('shows the project and what the check found, in its own words, and reads Jira again on its version', async () => {
        const calls = installFetch({ ...NO_IMPORTS, 'GET /pm/imports/imp1': { body: jiraDto({ dryRun: DRY_RUN }) }, 'POST /pm/imports/imp1/dry-run': { status: 202, body: jiraDto({ status: 'CHECKING', version: 5, dryRun: null, viewer: NONE }, { staging: { issues: 1, done: false } }) } });
        const { container } = renderPage(view);
        expect(await screen.findByRole('heading', { level: 1, name: 'ALP from alpine.atlassian.net' })).toBeInTheDocument();
        const project = await region('The Jira project');
        expect(within(project).getByText('alpine.atlassian.net · ALP · Alpine line')).toBeInTheDocument();
        expect(within(project).getByText('Filtered by: labels = pumps')).toBeInTheDocument();
        await region('Mapping');
        const check = await region('What the import will do');
        expect(within(check).getByText('3 issues read; 3 keys kept, 0 items numbered anew')).toBeInTheDocument();
        expect(within(check).getAllByRole('listitem').map((li) => li.textContent)).toEqual([
            'A blocks link that would close a loop: 1',
            "4 changes from the issues' history kept as imported changes",
            '2.0 KB of attachments to fetch',
            '2 worklogs',
            '1 vote',
            '1 link of a type that is not imported',
            'The reporter of 3 issues',
            'The affected versions of 1 issue',
            'The estimate of 2 items, in a unit their team does not estimate in',
            'Custom field Severity, filled in on 2 issues',
        ]);
        expect(within(check).getByText(/^Never read, so not counted: boards/)).toBeInTheDocument();
        expect(within(check).getAllByRole('button').map((b) => b.textContent)).toEqual(['Import', 'Check the import', 'Read Jira again', 'Cancel import']);
        expect(await axe(container)).toHaveNoViolations();
        fireEvent.click(within(check).getByRole('button', { name: 'Read Jira again' }));
        expect(await screen.findByText('Reading Jira: 1 issue so far…')).toBeInTheDocument();
        expect(writes(calls)).toMatchObject([{ path: '/pm/imports/imp1/dry-run', ifMatch: '"4"', body: { fresh: true } }]);
    });

    it('names what it never reads before the check has run, too', async () => {
        installFetch({ ...NO_IMPORTS, 'GET /pm/imports/imp1': { body: jiraDto({ dryRun: null, status: 'MAPPING' }) } });
        renderPage(view);
        const check = await region('What the import will do');
        expect(within(check).getByText('What it will not import')).toBeInTheDocument();
        expect(within(check).getByText(/web links, branches and pull requests, resolutions, remaining estimates/)).toBeInTheDocument();
        expect(within(check).queryByRole('list')).toBeNull();
    });

    it('fills in suggestions where nothing is chosen, and saves the mapping as edited', async () => {
        const user = userEvent.setup();
        const calls = installFetch({
            ...NO_IMPORTS,
            'GET /pm/teams/team1': { body: { id: 'team1', name: 'Field', workflowStates: [{ id: 'st-new', name: 'Planned', category: 'UNSTARTED', archivedAt: null }, { id: 'st-done', name: 'Done', category: 'DONE', archivedAt: null }] } },
            'GET /pm/imports/imp1': { body: jiraDto({ dryRun: null, status: 'MAPPING' }) },
            'PUT /pm/imports/imp1/mapping': { body: jiraDto({ dryRun: null, version: 5 }) },
        });
        renderPage(view);
        const mapping = await region('Mapping');
        expect(within(mapping).getByRole('textbox', { name: /Project name/ })).toHaveValue('Alpine line');
        expect(within(mapping).getByRole('textbox', { name: /Key prefix/ })).toHaveValue('ALP');
        await user.click(within(mapping).getByRole('combobox', { name: /^Team/ }));
        await user.click(await screen.findByRole('option', { name: 'Field' }));
        await user.click(within(mapping).getByRole('combobox', { name: 'Type for other issues' }));
        await user.click(await screen.findByRole('option', { name: 'Task' }));
        await user.click(await within(mapping).findByRole('combobox', { name: 'What To Do (To do) becomes' }));
        await user.click(await screen.findByRole('option', { name: 'Done' }));
        await user.click(within(mapping).getByRole('combobox', { name: 'What Blocks (blocks) becomes' }));
        await user.click(await screen.findByRole('option', { name: 'Relates' }));
        await user.click(within(mapping).getByRole('button', { name: 'Fill in suggestions' }));
        await user.click(within(mapping).getByRole('button', { name: 'Save mapping' }));
        await waitFor(() => expect(writes(calls)).toHaveLength(1));
        expect(writes(calls)[0]).toMatchObject({
            method: 'PUT',
            path: '/pm/imports/imp1/mapping',
            ifMatch: '"4"',
            body: {
                version: 1,
                kind: 'jira',
                target: { kind: 'new', teamId: 'team1', name: 'Alpine line', keyPrefix: 'ALP' },
                // The choices made stay; only the status nobody chose for is suggested.
                statuses: { '1': 'st-done', '3': 'st-done' },
                types: { '10001': 'type1' },
                defaultTypeId: 'type1',
                priorities: { highest: 'URGENT' },
                links: { '10010': 'RELATES' },
            },
        });
        expect(await screen.findByText('Mapping saved. Check the import again to see what it will do.')).toBeInTheDocument();
    });

    it('imports again from the same site and project, naming the earlier import, and not once the site was removed', async () => {
        const done = (jira: Partial<JiraImportView>) => jiraDto({ ...COMPLETED, sourceKind: 'JIRA', file: null, mapping: null, jira: { ...JIRA, ...jira } });
        const calls = installFetch({ ...NO_IMPORTS, 'GET /pm/imports/imp1': { body: done({}) }, 'POST /pm/imports': { status: 201, body: jiraDto({ id: 'imp2', status: 'MAPPING' }) } });
        const { unmount } = renderPage(view);
        fireEvent.click(await within(await region('What the import did')).findByRole('button', { name: 'Import again' }));
        await waitFor(() => expect(mockPush).toHaveBeenCalledWith('/t/acme/admin/pm/import/imp2'));
        expect(writes(calls)).toMatchObject([{ path: '/pm/imports', body: { sourceId: 'src1', projectKey: 'ALP', jql: 'labels = pumps', previousImportId: 'imp1' } }]);
        unmount();
        installFetch({ 'GET /pm/imports/imp1': { body: done({ sourceId: null, sourceRemoved: true }) } });
        renderPage(view);
        expect(await screen.findByText('The site was removed: this import can no longer read it.')).toBeInTheDocument();
        expect(within(await region('What the import did')).queryByRole('button', { name: 'Import again' })).toBeNull();
    });

    it('reads in Bulgarian, its sites too', async () => {
        mockLocale = 'bg';
        installFetch({ ...NO_IMPORTS, 'GET /pm/imports/imp1': { body: jiraDto({ dryRun: DRY_RUN }) }, 'GET /pm/import-sources': { body: { sources: [SOURCE] } } });
        const { container, unmount } = renderPage(view);
        expect(await screen.findByRole('heading', { level: 1, name: 'ALP от alpine.atlassian.net' })).toBeInTheDocument();
        expect(await screen.findByText('Прочетени са 3 задачи; 3 ключа се запазват, 0 елемента получават нови номера')).toBeInTheDocument();
        await region('Съпоставяне');
        expect(await axe(container)).toHaveNoViolations();
        unmount();
        renderPage(<ImportSettings canImport open jiraOpen />);
        expect(within(await region('Свързани сайтове в Jira')).getByText('alpine.atlassian.net · токен, завършващ на x9Z1 · свързан от Ada · последно използван: никога')).toBeInTheDocument();
    });
});

const WORKSPACE: ImportSourceDto = { ...SOURCE, id: 'src3', kind: 'LINEAR', site: 'linear.app/alpine', label: 'Alpine Linear', credentialHint: 'k7Q2' };
const LINEAR: LinearImportView = {
    sourceId: 'src3',
    sourceRemoved: false,
    site: 'linear.app/alpine',
    staging: { issues: 3, done: true },
    mapping: null,
    catalogue: {
        team: { id: 'team-alp', key: 'ALP', name: 'Alpine line' },
        statuses: [
            { id: 's1', name: 'Todo', type: 'unstarted' },
            { id: 's2', name: 'Done', type: 'completed' },
            { id: 's3', name: 'Parked', type: 'paused' },
        ],
        timeZone: 'Europe/Sofia',
        initiatives: 1,
    },
};
const linearDto = (over: Partial<WorkImportDto> = {}, linear: Partial<LinearImportView> = {}) => dto({ sourceKind: 'LINEAR', file: null, sample: [], columnValues: {}, suggested: [], mapping: null, linear: { ...LINEAR, ...linear }, ...over });

describe('settings, Import, the connected Linear workspaces', () => {
    it('lists them apart from the Jira sites, and connects one with its API key alone', async () => {
        const calls = installFetch({ ...NO_IMPORTS, 'GET /pm/import-sources': { body: { sources: [SOURCE, WORKSPACE] } }, 'POST /pm/import-sources': { status: 201, body: { ...WORKSPACE, id: 'src4', site: 'linear.app/beta' } } });
        const { container } = renderPage(<ImportSettings canImport open jiraOpen linearOpen />);
        const spaces = await region('Connected Linear workspaces');
        expect(within(spaces).getAllByRole('listitem')).toHaveLength(1);
        expect(within(spaces).getByText('linear.app/alpine · key ending k7Q2 · connected by Ada · last used never')).toBeInTheDocument();
        expect(within(await region('Connected Jira sites')).getAllByRole('listitem')).toHaveLength(1);
        expect(await axe(container)).toHaveNoViolations();
        fireEvent.click(within(spaces).getByRole('button', { name: 'Connect Linear' }));
        const dialog = await screen.findByRole('dialog', { name: 'Connect a Linear workspace' });
        expect(within(dialog).queryByLabelText(/^Account email/)).toBeNull();
        const key = within(dialog).getByLabelText(/^API key/);
        expect(key).toHaveAttribute('type', 'password');
        fireEvent.change(key, { target: { value: 'linear-key-1234' } }); // pragma: allowlist secret
        fireEvent.click(within(dialog).getByRole('button', { name: 'Connect' }));
        expect(await screen.findByText('Connected linear.app/beta.')).toBeInTheDocument();
        expect(writes(calls).map((c) => c.body)).toEqual([{ kind: 'LINEAR', token: 'linear-key-1234' }]); // pragma: allowlist secret
    });

    it("starts an import of one of the workspace's teams, named by its id, and opens it", async () => {
        const user = userEvent.setup();
        const calls = installFetch({
            ...NO_IMPORTS,
            'GET /pm/import-sources': { body: { sources: [WORKSPACE] } },
            'GET /pm/import-sources/src3/catalogue': { body: { projects: [{ id: 'team-alp', key: 'ALP', name: 'Alpine line' }] } },
            'POST /pm/imports': { status: 201, body: linearDto({ id: 'imp9', status: 'MAPPING' }) },
        });
        renderPage(<ImportSettings canImport open linearOpen />);
        await user.click(within(await region('Connected Linear workspaces')).getByRole('button', { name: 'Import from Linear' }));
        const dialog = await screen.findByRole('dialog', { name: 'Import from Alpine Linear' });
        expect(within(dialog).queryByLabelText(/^JQL filter/)).toBeNull();
        await user.click(within(dialog).getByRole('combobox', { name: /^Linear team/ }));
        await user.click(await screen.findByRole('option', { name: 'ALP · Alpine line' }));
        await user.click(within(dialog).getByRole('button', { name: 'Continue' }));
        await waitFor(() => expect(mockPush).toHaveBeenCalledWith('/t/acme/admin/pm/import/imp9'));
        expect(writes(calls).map((c) => c.body)).toEqual([{ sourceId: 'src3', teamId: 'team-alp' }]);
    });

    it("shows only the removal while Linear's own switch is closed", async () => {
        installFetch({ ...NO_IMPORTS, 'GET /pm/import-sources': { body: { sources: [WORKSPACE] } } });
        renderPage(<ImportSettings canImport open jiraOpen />);
        const spaces = await region('Connected Linear workspaces');
        expect(within(spaces).getByText(/^Imports from Linear are not switched on/)).toBeInTheDocument();
        expect(within(spaces).getAllByRole('button').map((b) => b.getAttribute('aria-label') ?? b.textContent)).toEqual(['Remove Alpine Linear']);
    });
});

describe('one Linear import', () => {
    const DRY_RUN = { ...dto().dryRun!, counts: { WORK_ITEM: { CREATED: 3 } }, refused: {}, notes: { CYCLE_ENDED: 1 }, keys: { kept: 3, renumbered: 0 }, changes: 4, notImported: { initiatives: 1, trashed: 2, reactions: 3, external: 1, comments: 0, links: 1 } };

    it('shows the team and what the check found, in its own words, and reads Linear again', async () => {
        const calls = installFetch({ ...NO_IMPORTS, 'GET /pm/imports/imp1': { body: linearDto({ dryRun: DRY_RUN }) }, 'POST /pm/imports/imp1/dry-run': { status: 202, body: linearDto({ status: 'CHECKING', version: 5, dryRun: null, viewer: NONE }, { staging: { issues: 1, done: false } }) } });
        const { container } = renderPage(view);
        expect(await screen.findByRole('heading', { level: 1, name: 'ALP from linear.app/alpine' })).toBeInTheDocument();
        expect(within(await region('The Linear team')).getByText('linear.app/alpine · ALP · Alpine line')).toBeInTheDocument();
        await region('Mapping');
        const check = await region('What the import will do');
        expect(within(check).getAllByRole('listitem').map((li) => li.textContent)).toEqual([
            'A Linear cycle to be imported has ended since the check: 1',
            "4 changes from the issues' history kept as imported changes",
            '1 initiative',
            '2 issues in the trash',
            '3 reactions',
            '1 link to other services',
            '1 link of a type that is not imported',
        ]);
        expect(within(check).getByText(/^Never read, so not counted: who created an issue/)).toBeInTheDocument();
        expect(await axe(container)).toHaveNoViolations();
        fireEvent.click(within(check).getByRole('button', { name: 'Read Linear again' }));
        expect(await screen.findByText('Reading Linear: 1 issue so far…')).toBeInTheDocument();
        expect(writes(calls)).toMatchObject([{ path: '/pm/imports/imp1/dry-run', ifMatch: '"4"', body: { fresh: true } }]);
    });

    it('maps its statuses and relations, a type Linear adds later as Linear writes it, and saves them', async () => {
        const user = userEvent.setup();
        const calls = installFetch({
            ...NO_IMPORTS,
            'GET /pm/teams/team1': { body: { id: 'team1', name: 'Field', workflowStates: [{ id: 'st-new', name: 'Planned', category: 'UNSTARTED', archivedAt: null }, { id: 'st-done', name: 'Done', category: 'DONE', archivedAt: null }] } },
            'GET /pm/imports/imp1': { body: linearDto({ dryRun: null, status: 'MAPPING' }) },
            'PUT /pm/imports/imp1/mapping': { body: linearDto({ dryRun: null, version: 5 }) },
        });
        renderPage(view);
        const mapping = await region('Mapping');
        await user.click(await within(mapping).findByRole('combobox', { name: /^Team/ }));
        await user.click(await screen.findByRole('option', { name: 'Field' }));
        await user.click(within(mapping).getByRole('combobox', { name: 'Type for the issues' }));
        await user.click(await screen.findByRole('option', { name: 'Task' }));
        expect(await within(mapping).findByRole('combobox', { name: 'What Parked (paused) becomes' })).toBeInTheDocument();
        await user.click(within(mapping).getByRole('combobox', { name: 'What Todo (To do) becomes' }));
        await user.click(await screen.findByRole('option', { name: 'Done' }));
        await user.click(within(mapping).getByRole('combobox', { name: /^What Similar/ }));
        await user.click(await screen.findByRole('option', { name: 'Relates' }));
        await user.click(within(mapping).getByRole('button', { name: 'Fill in suggestions' }));
        await user.click(within(mapping).getByRole('button', { name: 'Save mapping' }));
        await waitFor(() => expect(writes(calls)).toHaveLength(1));
        expect(writes(calls)[0]).toMatchObject({
            path: '/pm/imports/imp1/mapping',
            body: {
                kind: 'linear',
                target: { kind: 'new', teamId: 'team1', name: 'Alpine line', keyPrefix: 'ALP' },
                statuses: { s1: 'st-done', s2: 'st-done', s3: 'st-new' },
                defaultTypeId: 'type1',
                links: { blocks: 'BLOCKS', related: 'RELATES', duplicate: 'RELATES', similar: 'RELATES' },
            },
        });
    });

    it("imports the same team again, names a refused key in Linear's words, and reads in Bulgarian", async () => {
        const calls = installFetch({ ...NO_IMPORTS, 'GET /pm/imports/imp1': { body: linearDto({ ...COMPLETED, sourceKind: 'LINEAR', file: null, mapping: null, linear: LINEAR }) }, 'POST /pm/imports': { status: 201, body: linearDto({ id: 'imp2' }) } });
        const { unmount } = renderPage(view);
        fireEvent.click(await within(await region('What the import did')).findByRole('button', { name: 'Import again' }));
        await waitFor(() => expect(writes(calls).map((c) => c.body)).toEqual([{ sourceId: 'src3', teamId: 'team-alp', previousImportId: 'imp1' }]));
        unmount();
        mockLocale = 'bg';
        installFetch({ ...NO_IMPORTS, 'GET /pm/imports/imp1': { body: linearDto({ status: 'FAILED', failureCode: 'SOURCE_REFUSED', dryRun: null }) }, 'GET /pm/import-sources': { body: { sources: [WORKSPACE] } } });
        const second = renderPage(view);
        expect(await screen.findByText('Импортирането спря: Linear отказа API ключа')).toBeInTheDocument();
        await region('Съпоставяне');
        second.unmount();
        renderPage(<ImportSettings canImport open linearOpen />);
        expect(within(await region('Свързани работни пространства в Linear')).getByText('linear.app/alpine · ключ, завършващ на k7Q2 · свързано от Ada · последно използване: никога')).toBeInTheDocument();
    });
});

describe("an item's imported history", () => {
    const change = (id: string, field: string) => ({ id, occurredAt: '2026-11-02T10:00:00.000Z', who: 'Ana', field, from: 'Open', to: null, sourceKind: 'JIRA' as const });

    it('names the key it came with and a page of changes, and reads the next when asked', async () => {
        const calls: Call[] = installFetch({ 'GET /pm/work-items/wi1/imported-changes': () => ({ body: calls.at(-1)!.path.includes('?after=') ? { changes: [change('c2', 'Priority')], next: null, source: null } : { changes: [change('c1', 'Status')], next: 'n1', source: { sourceKind: 'JIRA', sourceKey: 'ALP-7' } } }) });
        const { container } = renderPage(<ImportedChanges workItemId="wi1" />);
        const history = await region('From the import');
        expect(within(history).getByText('Imported from Jira as ALP-7')).toBeInTheDocument();
        expect(within(history).getByText(/^In Jira: Status from Open to nothing/)).toBeInTheDocument();
        expect(await axe(container)).toHaveNoViolations();
        fireEvent.click(within(history).getByRole('button', { name: 'Show more changes' }));
        expect(await within(history).findByText(/^In Jira: Priority/)).toBeInTheDocument();
        expect(calls.map((c) => c.path)).toContain('/pm/work-items/wi1/imported-changes?after=n1');
        expect(within(history).queryByRole('button', { name: 'Show more changes' })).toBeNull();
    });

    it('says only that a field changed when its source kept no values, as Linear does of a description', async () => {
        installFetch({ 'GET /pm/work-items/wi1/imported-changes': { body: { changes: [{ ...change('c3', 'description'), from: null, sourceKind: 'LINEAR' as const }], next: null, source: { sourceKind: 'LINEAR', sourceKey: 'ALP-7' } } } });
        renderPage(<ImportedChanges workItemId="wi1" />);
        expect(within(await region('From the import')).getByText(/^In Linear: description changed/)).toBeInTheDocument();
    });

    it('shows nothing for an item no import made', async () => {
        const calls = installFetch({ 'GET /pm/work-items/wi2/imported-changes': { body: { changes: [], next: null, source: null } } });
        renderPage(<ImportedChanges workItemId="wi2" />);
        await waitFor(() => expect(calls).toHaveLength(1));
        expect(screen.queryByRole('region', { name: 'From the import' })).toBeNull();
    });
});
