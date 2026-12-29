/**
 * The PM module's settings pages (Islestone module A4a; decision 822),
 * rendered: the landing page's sections and counts; teams, a team's
 * workflow, work item types and labels, each offering exactly the writes the
 * server's `workConfigAffordances` hands it; refusals shown as the server
 * words them; deletes through the undo toast. Queries by role and label;
 * jest-axe on each page. The server pages' gate is held by
 * `tests/unit/admin-server-page-gate-render.test.ts`.
 */
import userEvent from '@testing-library/user-event';
import * as React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { axe } from 'jest-axe';
import { SWRConfig } from 'swr';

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

const mockRefresh = jest.fn();
jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: mockRefresh, back: jest.fn(), forward: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/admin/pm/teams',
    useSearchParams: () => new URLSearchParams(),
}));

jest.mock('@/lib/tenant-context-provider', () => ({
    ...jest.requireActual('@/lib/tenant-context-provider'),
    useTenantContext: () => ({ tenantSlug: 'acme' }),
    useTenantHref: () => (path: string) => `/t/acme${path}`,
    useTenantApiUrl: () => (path: string) => `/api/t/acme${path}`,
}));

jest.mock('@/components/ui/tooltip', () => ({
    __esModule: true,
    Tooltip: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    TooltipProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    InfoTooltip: ({ content }: { content: string }) => <span>{content}</span>,
    DynamicTooltipWrapper: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

// ─── sonner: the undo toast's factory captured, the plain toasts recorded ───
interface CustomCall {
    id: number;
    factory: (id: number) => React.ReactElement;
}
const mockCustomCalls: CustomCall[] = [];
const mockToasts: Array<{ kind: string; message: string }> = [];
jest.mock('sonner', () => {
    let next = 1;
    const record = (kind: string) => (message: string) => {
        mockToasts.push({ kind, message: String(message) });
        return next++;
    };
    const toast = Object.assign(record('message'), {
        success: record('success'),
        error: record('error'),
        info: record('info'),
        warning: record('warning'),
        custom: (factory: (id: number) => React.ReactElement) => {
            const id = next++;
            mockCustomCalls.push({ id, factory });
            return id;
        },
        dismiss: (id: string | number) => id,
    });
    return { toast, Toaster: () => null };
});

/** The reads: tenant-relative path → body (a function answers per call). */
const mockReads: Record<string, unknown> = {};
jest.mock('@/lib/api-client', () => ({
    ...jest.requireActual('@/lib/api-client'),
    apiGet: async (url: string) => {
        const path = url.replace(/^\/api\/t\/acme/, '');
        if (!(path in mockReads)) throw new Error(`unexpected read ${path}`);
        const body = mockReads[path];
        if (body instanceof Error) throw body;
        return typeof body === 'function' ? (body as () => unknown)() : body;
    },
}));

const mockSend = jest.fn();
jest.mock('@/lib/pm/data/api-client', () => ({
    ...jest.requireActual('@/lib/pm/data/api-client'),
    pmSend: (...args: unknown[]) => mockSend(...args),
}));

import { ApiClientError } from '@/lib/api-client';
import { __closeUndoWindowsForTest, __resetPendingUndoToastsForTest } from '@/components/ui/hooks/use-toast-with-undo';
import { LabelsSettings } from '@/components/pm/settings/LabelsSettings';
import { useGoalWrites } from '@/components/pm/goals/use-goals';
import { ProjectsSettings } from '@/components/pm/settings/ProjectsSettings';
import { ProjectTemplatesSettings } from '@/components/pm/settings/ProjectTemplatesSettings';
import type { ProjectTemplateSummary } from '@/lib/pm/work-items/templates';
import type { TemplateAffordances } from '@/lib/pm/work-items/types';
import { IncludeArchivedQuery } from '@/app-layer/schemas/pm/work-config.schemas';
import { managedFieldsPath } from '@/components/pm/work-items/data/use-custom-fields';
import { CustomFieldsManager } from '@/components/pm/work-items/fields/CustomFieldsManager';
import { ProjectDueDate } from '@/components/pm/projects/ProjectDueDate';
import { ProjectsList } from '@/components/pm/work-items/ProjectsList';
import { SettingsOverview } from '@/components/pm/settings/SettingsOverview';
import type { PmSettingsAffordances } from '@/components/pm/settings/settings-data';
import { TeamsSettings } from '@/components/pm/settings/TeamsSettings';
import { WorkflowStatesSettings } from '@/components/pm/settings/WorkflowStatesSettings';
import { WorkItemTypesSettings } from '@/components/pm/settings/WorkItemTypesSettings';

const ALL: PmSettingsAffordances = { manageWorkConfig: true, createProject: true, editProject: true, archiveProject: true, manageCustomFields: true };
const NONE: PmSettingsAffordances = { manageWorkConfig: false, createProject: false, editProject: false, archiveProject: false, manageCustomFields: false };
const NO_TEMPLATES: TemplateAffordances = { manageItemTemplates: false, useProjectTemplates: false, manageProjectTemplates: false };
const TEMPLATES: TemplateAffordances = { manageItemTemplates: true, useProjectTemplates: true, manageProjectTemplates: true };
const KIT: ProjectTemplateSummary = { id: 'pt-kit', name: 'Launch kit', archived: false, createdAt: '2026-12-01T00:00:00.000Z', counts: { customFields: 2, milestones: 1, itemTemplates: 3, items: 4, checklists: 2 } };
const OLD_KIT: ProjectTemplateSummary = { id: 'pt-old', name: 'Old kit', archived: true, createdAt: '2026-11-01T00:00:00.000Z' };

const TEAMS = [
    { id: 'team-1', name: 'Core' },
    { id: 'team-2', name: 'Growth' },
];
const STATES = [
    { id: 'st-backlog', teamId: 'team-1', name: 'Backlog', category: 'BACKLOG', sortKey: 'a0', isDefault: false, archivedAt: null },
    { id: 'st-todo', teamId: 'team-1', name: 'Todo', category: 'UNSTARTED', sortKey: 'a1', isDefault: true, archivedAt: null },
    { id: 'st-progress', teamId: 'team-1', name: 'In progress', category: 'STARTED', sortKey: 'a2', isDefault: false, archivedAt: null },
    { id: 'st-review', teamId: 'team-1', name: 'In review', category: 'STARTED', sortKey: 'a3', isDefault: false, archivedAt: null },
    { id: 'st-done', teamId: 'team-1', name: 'Done', category: 'DONE', sortKey: 'a4', isDefault: false, archivedAt: null },
    { id: 'st-cancelled', teamId: 'team-1', name: 'Cancelled', category: 'CANCELLED', sortKey: 'a5', isDefault: false, archivedAt: null },
];
const TYPES = [
    { id: 'ty-feature', name: 'Feature', archivedAt: null },
    { id: 'ty-old', name: 'Epic', archivedAt: '2026-11-01T00:00:00.000Z' },
];
const LABELS = [
    { id: 'lb-ui', teamId: null, name: 'UI' },
    { id: 'lb-api', teamId: 'team-1', name: 'API' },
];

const PROJECTS = [
    { id: 'p-1', teamId: 'team-1', name: 'Islands', keyPrefix: 'ISL', version: 1, archivedAt: null },
    { id: 'p-2', teamId: 'team-2', name: 'Old', keyPrefix: 'OLD', version: 3, archivedAt: '2026-11-01T00:00:00.000Z' },
];

/** The mirrored DataTable's empty action header cell is upstream's. */
const axeTable = (container: Element) => axe(container, { rules: { 'empty-table-header': { enabled: false } } });

/** Inside the shell's `<main>`, as the page renders (its headers are no banners there). */
function renderPage(ui: React.ReactElement) {
    return render(
        <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
            <main>{ui}</main>
        </SWRConfig>,
    );
}

function refusal(message: string, status = 409): ApiClientError {
    return new ApiClientError(`Request failed with status ${status}`, 'CONFLICT', status, undefined, undefined, message);
}

/** Close the undo toast's window: the DELETE is sent from inside it. */
async function closeUndoWindow() {
    await act(async () => {
        await jest.advanceTimersByTimeAsync(6000);
    });
}

function clickUndo() {
    const last = mockCustomCalls[mockCustomCalls.length - 1];
    if (!last) throw new Error('no undo toast');
    const { onUndo, pendingId } = (last.factory(last.id) as unknown as { props: { onUndo: (id: string) => void; pendingId: string } }).props;
    act(() => onUndo(pendingId));
}

beforeEach(() => {
    for (const k of Object.keys(mockReads)) delete mockReads[k];
    mockSend.mockReset();
    mockRefresh.mockReset();
    mockCustomCalls.length = 0;
    mockToasts.length = 0;
    __resetPendingUndoToastsForTest();
});
afterEach(() => {
    __resetPendingUndoToastsForTest();
    jest.useRealTimers();
});

describe('the landing page', () => {
    it('lists the sections with counts and links into the admin section, and no axe violations', async () => {
        Object.assign(mockReads, { '/pm/teams': TEAMS, '/pm/work-item-types?includeArchived=true': TYPES, '/pm/labels': LABELS, '/pm/projects?includeArchived=true': PROJECTS, '/pm/project-templates?includeArchived=true': [KIT, OLD_KIT] });
        const { container } = renderPage(<SettingsOverview affordances={ALL} />);
        expect(screen.getByRole('heading', { level: 1, name: 'Islestone settings' })).toBeInTheDocument();
        const nav = screen.getByRole('navigation', { name: 'Settings sections' });
        for (const name of ['Teams', 'Work item types', 'Labels', 'Projects', 'Project templates', 'Intake', 'Recipient lists', 'Working calendars', 'Calendar sync', 'Time tracking', 'Workload']) {
            expect(within(nav).getByRole('heading', { level: 2, name })).toBeInTheDocument();
        }
        expect(within(nav).getByRole('link', { name: 'Manage teams' })).toHaveAttribute('href', '/t/acme/admin/pm/teams');
        expect(within(nav).getByRole('link', { name: 'Manage work item types' })).toHaveAttribute('href', '/t/acme/admin/pm/work-item-types');
        expect(within(nav).getByRole('link', { name: 'Manage labels' })).toHaveAttribute('href', '/t/acme/admin/pm/labels');
        expect(within(nav).getByRole('link', { name: 'Manage projects' })).toHaveAttribute('href', '/t/acme/admin/pm/projects');
        expect(await screen.findByTestId('pm-settings-count-teams')).toHaveTextContent('2 in this workspace');
        // An archived type or project is not counted.
        expect(screen.getByTestId('pm-settings-count-workItemTypes')).toHaveTextContent('1 in this workspace');
        expect(screen.getByTestId('pm-settings-count-projects')).toHaveTextContent('1 in this workspace');
        expect(within(nav).getByRole('link', { name: 'Manage project templates' })).toHaveAttribute('href', '/t/acme/admin/pm/project-templates');
        expect(screen.getByTestId('pm-settings-count-projectTemplates')).toHaveTextContent('1 in this workspace');
        // Intake has no count here: which projects take requests is read on its own page.
        expect(within(nav).getByRole('link', { name: 'Manage intake' })).toHaveAttribute('href', '/t/acme/admin/pm/intake');
        expect(screen.queryByTestId('pm-settings-count-intake')).toBeNull();
        expect(within(nav).getByRole('link', { name: 'Manage recipient lists' })).toHaveAttribute('href', '/t/acme/admin/pm/recipient-lists');
        expect(within(nav).getByRole('link', { name: 'Manage working calendars' })).toHaveAttribute('href', '/t/acme/admin/pm/working-calendars');
        expect(within(nav).getByRole('link', { name: 'Manage calendar sync' })).toHaveAttribute('href', '/t/acme/admin/pm/calendar-sync');
        expect(within(nav).getByRole('link', { name: 'Manage chat' })).toHaveAttribute('href', '/t/acme/admin/pm/chat');
        expect(within(nav).getByRole('link', { name: 'Manage time tracking' })).toHaveAttribute('href', '/t/acme/admin/pm/time-tracking');
        expect(within(nav).getByRole('link', { name: 'Manage workload' })).toHaveAttribute('href', '/t/acme/admin/pm/workload');
        expect(within(nav).getByRole('link', { name: 'Manage files' })).toHaveAttribute('href', '/t/acme/admin/pm/files');
        expect(within(nav).getByRole('link', { name: 'Manage webhooks' })).toHaveAttribute('href', '/t/acme/admin/pm/webhooks');
        expect(within(nav).getByRole('link', { name: 'Manage imports' })).toHaveAttribute('href', '/t/acme/admin/pm/import');
        expect(within(nav).getByRole('link', { name: 'Open electrical design settings' })).toHaveAttribute('href', '/t/acme/admin/pm/electrical-design');
        expect(within(nav).getByRole('link', { name: 'Open the equipment library' })).toHaveAttribute('href', '/t/acme/admin/pm/electrical-equipment');
        expect(screen.queryByText(/You can read these settings/)).toBeNull();
        expect(await axe(container)).toHaveNoViolations();
    });

    it('tells a reader who may change nothing so', async () => {
        Object.assign(mockReads, { '/pm/teams': [], '/pm/work-item-types?includeArchived=true': [], '/pm/labels': [], '/pm/projects?includeArchived=true': [], '/pm/project-templates?includeArchived=true': [KIT] });
        renderPage(<SettingsOverview affordances={NONE} />);
        expect(screen.getByText(/You can read these settings/)).toBeInTheDocument();
        expect(await screen.findByTestId('pm-settings-count-teams')).toHaveTextContent('None yet');
        // The templates are read by whoever may create a project: they are not asked for, so not counted.
        expect(screen.queryByTestId('pm-settings-count-projectTemplates')).toBeNull();
    });
});

describe('Teams', () => {
    it('starts a dialog in its name field and gives the focus back to its button on Escape', async () => {
        // jsdom answers every media query with `false`, which reads as a phone.
        const real = window.matchMedia;
        window.matchMedia = ((query: string) => ({ ...real(query), matches: /min-width/.test(query) })) as typeof window.matchMedia;
        mockReads['/pm/teams'] = TEAMS;
        renderPage(<TeamsSettings affordances={ALL} />);
        await screen.findByRole('link', { name: 'Core' });
        const button = await screen.findByRole('button', { name: 'Team' });
        button.focus();
        fireEvent.click(button);
        await waitFor(() => expect(document.getElementById('pm-team-name-input')).toHaveFocus());
        fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
        await waitFor(() => expect(button).toHaveFocus());
        window.matchMedia = real;
    });

    it("lists the teams, each linking to its workflow, with no axe violations", async () => {
        mockReads['/pm/teams'] = TEAMS;
        const { container } = renderPage(<TeamsSettings affordances={ALL} />);
        expect(await screen.findByRole('link', { name: 'Core' })).toHaveAttribute('href', '/t/acme/admin/pm/teams/team-1');
        expect(screen.getByRole('link', { name: 'Edit the workflow of Growth' })).toHaveAttribute('href', '/t/acme/admin/pm/teams/team-2');
        expect(await axeTable(container)).toHaveNoViolations();
    });

    it('creates a team and reads the list again', async () => {
        let teams = TEAMS;
        mockReads['/pm/teams'] = () => teams;
        mockReads['/pm/work-item-types?includeArchived=true'] = [];
        mockSend.mockImplementation(async () => {
            teams = [...TEAMS, { id: 'team-3', name: 'Platform' }];
            return { id: 'team-3', name: 'Platform' };
        });
        renderPage(<TeamsSettings affordances={ALL} />);
        await screen.findByRole('link', { name: 'Core' });
        fireEvent.click(screen.getByRole('button', { name: 'Team' }));
        fireEvent.change(screen.getByLabelText(/Name/), { target: { value: '  Platform ' } });
        fireEvent.click(screen.getByRole('button', { name: 'Create team' }));
        await waitFor(() => expect(mockSend).toHaveBeenCalledWith('POST', '/api/t/acme/pm/teams', { name: 'Platform' }));
        expect(await screen.findByRole('link', { name: 'Platform' })).toBeInTheDocument();
        expect(mockToasts).toContainEqual({ kind: 'success', message: 'Team Platform created' });
    });

    it('shows a refused create in the dialog and keeps the name', async () => {
        mockReads['/pm/teams'] = TEAMS;
        mockSend.mockRejectedValue(refusal('A team named Core already exists.'));
        renderPage(<TeamsSettings affordances={ALL} />);
        await screen.findByRole('link', { name: 'Core' });
        fireEvent.click(screen.getByRole('button', { name: 'Team' }));
        fireEvent.change(screen.getByLabelText(/Name/), { target: { value: 'Core' } });
        fireEvent.click(screen.getByRole('button', { name: 'Create team' }));
        expect(await screen.findByText('A team named Core already exists.')).toBeInTheDocument();
        expect(screen.getByLabelText(/Name/)).toHaveValue('Core');
    });

    it('renames a team, leaving how it estimates alone', async () => {
        mockReads['/pm/teams'] = TEAMS;
        mockReads['/pm/work-item-types?includeArchived=true'] = [];
        mockSend.mockResolvedValue({});
        renderPage(<TeamsSettings affordances={ALL} />);
        fireEvent.click(await screen.findByRole('button', { name: 'Edit Core' }));
        fireEvent.change(screen.getByLabelText(/Name/), { target: { value: 'Core platform' } });
        fireEvent.click(screen.getByRole('button', { name: 'Save' }));
        await waitFor(() => expect(mockSend).toHaveBeenCalledWith('PATCH', '/api/t/acme/pm/teams/team-1', { name: 'Core platform' }));
    });

    it('hides a deleted team at once; Undo brings it back and nothing is sent', async () => {
        jest.useFakeTimers();
        mockReads['/pm/teams'] = TEAMS;
        renderPage(<TeamsSettings affordances={ALL} />);
        fireEvent.click(await screen.findByRole('button', { name: 'Delete Growth' }));
        await waitFor(() => expect(screen.queryByRole('link', { name: 'Growth' })).toBeNull());
        clickUndo();
        expect(await screen.findByRole('link', { name: 'Growth' })).toBeInTheDocument();
        await closeUndoWindow();
        expect(mockSend).not.toHaveBeenCalled();
    });

    it('sends the delete when the window closes; a refusal brings the team back with the reason', async () => {
        jest.useFakeTimers();
        mockReads['/pm/teams'] = TEAMS;
        mockSend.mockRejectedValue(refusal('The team still has projects.'));
        renderPage(<TeamsSettings affordances={ALL} />);
        fireEvent.click(await screen.findByRole('button', { name: 'Delete Growth' }));
        await waitFor(() => expect(screen.queryByRole('link', { name: 'Growth' })).toBeNull());
        await closeUndoWindow();
        expect(mockSend).toHaveBeenCalledWith('DELETE', '/api/t/acme/pm/teams/team-2', undefined);
        expect(await screen.findByRole('link', { name: 'Growth' })).toBeInTheDocument();
        expect(mockToasts).toContainEqual({ kind: 'error', message: 'The team still has projects.' });
    });

    it('offers no write to a reader the server says may not manage', async () => {
        mockReads['/pm/teams'] = TEAMS;
        renderPage(<TeamsSettings affordances={NONE} />);
        await screen.findByRole('link', { name: 'Core' });
        expect(screen.queryByRole('button', { name: 'Team' })).toBeNull();
        expect(screen.queryByRole('button', { name: /^Rename|^Delete/ })).toBeNull();
    });
});

describe("a team's workflow", () => {
    beforeEach(() => {
        mockReads['/pm/teams/team-1'] = { id: 'team-1', name: 'Core', workflowStates: STATES };
    });

    it('lists the states by category, the default marked, with no axe violations', async () => {
        const { container } = renderPage(<WorkflowStatesSettings teamId="team-1" affordances={ALL} />);
        expect(await screen.findByRole('heading', { level: 1, name: 'Core: workflow' })).toBeInTheDocument();
        const table = screen.getByTestId('pm-settings-states-table');
        const names = within(table).getAllByRole('row').slice(1).map((r) => within(r).getAllByRole('cell')[0]!.textContent);
        expect(names).toEqual(['Backlog', 'Todo(Default)', 'In progress', 'In review', 'Done', 'Cancelled']);
        // The default state is never archived or deleted.
        expect(screen.queryByRole('button', { name: 'Delete Todo' })).toBeNull();
        expect(await axeTable(container)).toHaveNoViolations();
    });

    it('creates a state with the category chosen once', async () => {
        mockSend.mockResolvedValue({});
        renderPage(<WorkflowStatesSettings teamId="team-1" affordances={ALL} />);
        fireEvent.click(await screen.findByRole('button', { name: 'State' }));
        expect(screen.getByText('The category cannot be changed later.')).toBeInTheDocument();
        fireEvent.change(screen.getByLabelText(/Name/), { target: { value: 'Blocked' } });
        fireEvent.click(screen.getByRole('button', { name: 'Create state' }));
        await waitFor(() =>
            expect(mockSend).toHaveBeenCalledWith('POST', '/api/t/acme/pm/teams/team-1/workflow-states', { name: 'Blocked', category: 'UNSTARTED' }),
        );
    });

    it('renames a state without offering its category', async () => {
        mockSend.mockResolvedValue({});
        renderPage(<WorkflowStatesSettings teamId="team-1" affordances={ALL} />);
        fireEvent.click(await screen.findByRole('button', { name: 'Rename In review' }));
        expect(screen.getByText('Category: Started. It cannot be changed.')).toBeInTheDocument();
        fireEvent.change(screen.getByLabelText(/Name/), { target: { value: 'Reviewing' } });
        fireEvent.click(screen.getByRole('button', { name: 'Save' }));
        await waitFor(() =>
            expect(mockSend).toHaveBeenCalledWith('PATCH', '/api/t/acme/pm/teams/team-1/workflow-states/st-review', { name: 'Reviewing' }),
        );
    });

    it('moves a state within its category only', async () => {
        mockSend.mockResolvedValue({});
        renderPage(<WorkflowStatesSettings teamId="team-1" affordances={ALL} />);
        // Alone in its category: nowhere to move.
        expect(await screen.findByRole('button', { name: 'Move up: Backlog' })).toBeDisabled();
        expect(screen.getByRole('button', { name: 'Move down: Backlog' })).toBeDisabled();
        expect(screen.getByRole('button', { name: 'Move up: In progress' })).toBeDisabled();
        fireEvent.click(screen.getByRole('button', { name: 'Move up: In review' }));
        await waitFor(() =>
            expect(mockSend).toHaveBeenCalledWith('PATCH', '/api/t/acme/pm/teams/team-1/workflow-states/st-review', { position: { beforeId: 'st-progress' } }),
        );
    });

    it("keeps renaming and deleting on a phone's row, and moves it from the menu", async () => {
        mockSend.mockResolvedValue({});
        renderPage(<WorkflowStatesSettings teamId="team-1" affordances={ALL} />);
        const row = (await screen.findByRole('button', { name: 'Move up: In review' })).closest<HTMLElement>('[data-testid="pm-row-actions"]')!;
        // What the menu holds is drawn from a tablet up; the rest is drawn everywhere.
        const onAPhone = within(row).getAllByRole('button').filter((b) => !b.closest('[data-page-action="overflow"]'));
        expect(onAPhone.map((b) => b.getAttribute('aria-label'))).toEqual(['Rename In review', 'Delete In review', 'More actions']);
        fireEvent.click(within(row).getByRole('button', { name: 'More actions' }));
        const menu = screen.getByTestId('page-actions-menu');
        expect(within(menu).getAllByRole('menuitem').map((i) => i.textContent)).toEqual(['Move up', 'Move down', 'Make default', 'Archive']);
        fireEvent.click(within(menu).getByText('Move up'));
        await waitFor(() =>
            expect(mockSend).toHaveBeenCalledWith('PATCH', '/api/t/acme/pm/teams/team-1/workflow-states/st-review', { position: { beforeId: 'st-progress' } }),
        );
    });

    it("makes a state the default, and shows the server's refusal of an archive", async () => {
        mockSend.mockResolvedValueOnce({}).mockRejectedValueOnce(refusal('A team keeps one live Done state.'));
        renderPage(<WorkflowStatesSettings teamId="team-1" affordances={ALL} />);
        fireEvent.click(await screen.findByRole('button', { name: 'Make default: Backlog' }));
        await waitFor(() =>
            expect(mockSend).toHaveBeenCalledWith('PATCH', '/api/t/acme/pm/teams/team-1/workflow-states/st-backlog', { isDefault: true }),
        );
        fireEvent.click(screen.getByRole('button', { name: 'Archive Done' }));
        await waitFor(() => expect(mockToasts).toContainEqual({ kind: 'error', message: 'A team keeps one live Done state.' }));
    });

    it('deletes a state through the undo toast, moving its items to the state chosen', async () => {
        jest.useFakeTimers();
        mockSend.mockResolvedValue({});
        renderPage(<WorkflowStatesSettings teamId="team-1" affordances={ALL} />);
        fireEvent.click(await screen.findByRole('button', { name: 'Delete In review' }));
        const dialog = screen.getByRole('dialog');
        expect(within(dialog).getByText('Any work items in In review move to the state you choose.')).toBeInTheDocument();
        fireEvent.click(within(dialog).getByRole('button', { name: 'Delete state' }));
        await waitFor(() => expect(screen.queryByRole('button', { name: 'Rename In review' })).toBeNull());
        expect(mockSend).not.toHaveBeenCalled();
        await closeUndoWindow();
        // The default target is another live state of the same category.
        expect(mockSend).toHaveBeenCalledWith('DELETE', '/api/t/acme/pm/teams/team-1/workflow-states/st-review?moveToStateId=st-progress', undefined);
    });

    it('lists the workflow read-only for a reader the server says may not manage', async () => {
        renderPage(<WorkflowStatesSettings teamId="team-1" affordances={NONE} />);
        await screen.findByRole('heading', { level: 1, name: 'Core: workflow' });
        expect(screen.queryByRole('button', { name: 'State' })).toBeNull();
        expect(screen.queryByRole('columnheader', { name: 'Actions' })).toBeNull();
    });

    it('says when the team does not exist', async () => {
        mockReads['/pm/teams/team-9'] = new ApiClientError('Not found', 'NOT_FOUND', 404);
        renderPage(<WorkflowStatesSettings teamId="team-9" affordances={ALL} />);
        expect((await screen.findAllByText('This team does not exist.')).length).toBeGreaterThan(0);
        expect(screen.queryByRole('button', { name: 'State' })).toBeNull();
    });
});

describe('Work item types', () => {
    it('lists the types with their status, creates and archives, with no axe violations', async () => {
        mockReads['/pm/work-item-types?includeArchived=true'] = TYPES;
        mockSend.mockResolvedValue({});
        const { container } = renderPage(<WorkItemTypesSettings affordances={ALL} />);
        const row = (await screen.findByText('Epic')).closest('tr')!;
        expect(within(row).getByText('Archived')).toBeInTheDocument();
        expect(within(row).getByRole('button', { name: 'Unarchive Epic' })).toBeInTheDocument();
        expect(await axeTable(container)).toHaveNoViolations();

        fireEvent.click(screen.getByRole('button', { name: 'Archive Feature' }));
        await waitFor(() => expect(mockSend).toHaveBeenCalledWith('PATCH', '/api/t/acme/pm/work-item-types/ty-feature', { archived: true }));

        fireEvent.click(screen.getByRole('button', { name: 'Type' }));
        fireEvent.change(screen.getByLabelText(/Name/), { target: { value: 'Spike' } });
        fireEvent.click(screen.getByRole('button', { name: 'Create type' }));
        await waitFor(() => expect(mockSend).toHaveBeenCalledWith('POST', '/api/t/acme/pm/work-item-types', { name: 'Spike' }));
    });

    it('offers no write to a reader the server says may not manage', async () => {
        mockReads['/pm/work-item-types?includeArchived=true'] = TYPES;
        renderPage(<WorkItemTypesSettings affordances={NONE} />);
        await screen.findByText('Feature');
        expect(screen.queryByRole('button', { name: 'Type' })).toBeNull();
        expect(screen.queryByRole('button', { name: /^Rename|^Archive/ })).toBeNull();
    });
});

describe('Labels', () => {
    it('lists each label with its scope, creates a team label, with no axe violations', async () => {
        Object.assign(mockReads, { '/pm/labels': LABELS, '/pm/teams': TEAMS });
        mockSend.mockResolvedValue({});
        const { container } = renderPage(<LabelsSettings affordances={ALL} />);
        const api = (await screen.findByText('API')).closest('tr')!;
        await waitFor(() => expect(within(api).getByText('Core')).toBeInTheDocument());
        expect(within(screen.getByText('UI').closest('tr')!).getByText('The whole workspace')).toBeInTheDocument();
        expect(await axeTable(container)).toHaveNoViolations();

        fireEvent.click(screen.getByRole('button', { name: 'Label' }));
        fireEvent.change(screen.getByLabelText(/Name/), { target: { value: 'Infra' } });
        fireEvent.click(screen.getByRole('button', { name: 'Create label' }));
        await waitFor(() => expect(mockSend).toHaveBeenCalledWith('POST', '/api/t/acme/pm/labels', { name: 'Infra' }));
    });

    it('deletes a label through the undo toast', async () => {
        jest.useFakeTimers();
        Object.assign(mockReads, { '/pm/labels': LABELS, '/pm/teams': TEAMS });
        mockSend.mockResolvedValue({});
        renderPage(<LabelsSettings affordances={ALL} />);
        fireEvent.click(await screen.findByRole('button', { name: 'Delete UI' }));
        await waitFor(() => expect(screen.queryByText('UI')).toBeNull());
        await closeUndoWindow();
        expect(mockSend).toHaveBeenCalledWith('DELETE', '/api/t/acme/pm/labels/lb-ui', undefined);
    });
});

describe('Projects', () => {
    beforeEach(() => {
        Object.assign(mockReads, { '/pm/projects?includeArchived=true': PROJECTS, '/pm/teams': TEAMS, '/pm/project-templates': [] });
    });

    it('lists every project, archived ones marked, each opening its work items, with no axe violations', async () => {
        const { container } = renderPage(<ProjectsSettings affordances={ALL} templates={NO_TEMPLATES} />);
        expect(await screen.findByRole('link', { name: 'Islands' })).toHaveAttribute('href', '/t/acme/pm/projects/ISL');
        const old = screen.getByRole('link', { name: 'Old' }).closest('tr')!;
        expect(within(old).getByText('Archived')).toBeInTheDocument();
        await waitFor(() => expect(within(old).getByText('Growth')).toBeInTheDocument());
        expect(within(old).getByRole('button', { name: 'Unarchive Old' })).toBeInTheDocument();
        expect(await axeTable(container)).toHaveNoViolations();
    });

    it('creates a project with its team and an upper-case key prefix', async () => {
        mockSend.mockResolvedValue({ id: 'p-3', teamId: 'team-2', name: 'Growth app', keyPrefix: 'GRO', version: 1, archivedAt: null });
        renderPage(<ProjectsSettings affordances={ALL} templates={NO_TEMPLATES} />);
        await screen.findByRole('link', { name: 'Islands' });
        fireEvent.click(screen.getByRole('button', { name: 'Project' }));
        const dialog = screen.getByRole('dialog');
        fireEvent.change(within(dialog).getByLabelText(/^Name/), { target: { value: 'Growth app' } });
        fireEvent.change(within(dialog).getByLabelText(/Key prefix/), { target: { value: 'gro' } });
        expect(within(dialog).getByLabelText(/Key prefix/)).toHaveValue('GRO');
        fireEvent.click(within(dialog).getByRole('button', { name: 'Create project' }));
        // The first team until the person picks one.
        await waitFor(() => expect(mockSend).toHaveBeenCalledWith('POST', '/api/t/acme/pm/projects', { teamId: 'team-1', name: 'Growth app', keyPrefix: 'GRO' }));
        expect(mockToasts).toContainEqual({ kind: 'success', message: 'Project Growth app created' });
    });

    it('makes a project private from its first moment, to the people chosen, and says nothing of it otherwise (8.4d)', async () => {
        mockReads['/pm/members'] = [{ id: 'u-ana', name: 'Ana', email: 'ana@example.com' }, { id: 'u-bob', name: 'Bob', email: 'bob@example.com' }];
        mockSend.mockResolvedValue({ id: 'p-3', teamId: 'team-1', name: 'Bid', keyPrefix: 'BID', version: 1, archivedAt: null });
        renderPage(<ProjectsSettings affordances={ALL} templates={NO_TEMPLATES} />);
        await screen.findByRole('link', { name: 'Islands' });
        fireEvent.click(screen.getByRole('button', { name: 'Project' }));
        const dialog = screen.getByRole('dialog');
        fireEvent.change(within(dialog).getByLabelText(/^Name/), { target: { value: 'Bid' } });
        fireEvent.change(within(dialog).getByLabelText(/Key prefix/), { target: { value: 'BID' } });
        expect(within(dialog).queryByRole('combobox', { name: 'People who will see it' })).toBeNull();
        await userEvent.click(within(dialog).getByRole('switch', { name: 'Private' }));
        await userEvent.click(within(dialog).getByRole('combobox', { name: 'People who will see it' }));
        await userEvent.click(await screen.findByRole('option', { name: 'Bob' }));
        await userEvent.keyboard('{Escape}');
        fireEvent.click(within(dialog).getByRole('button', { name: 'Create project' }));
        await waitFor(() => expect(mockSend).toHaveBeenCalledWith('POST', '/api/t/acme/pm/projects', { teamId: 'team-1', name: 'Bid', keyPrefix: 'BID', isPrivate: true, userIds: ['u-bob'] }));
    });

    it('shows a refused prefix in the dialog', async () => {
        mockSend.mockRejectedValue(refusal('The key prefix ISL was used before and is never reused.'));
        renderPage(<ProjectsSettings affordances={ALL} templates={NO_TEMPLATES} />);
        await screen.findByRole('link', { name: 'Islands' });
        fireEvent.click(screen.getByRole('button', { name: 'Project' }));
        const dialog = screen.getByRole('dialog');
        fireEvent.change(within(dialog).getByLabelText(/^Name/), { target: { value: 'Again' } });
        fireEvent.change(within(dialog).getByLabelText(/Key prefix/), { target: { value: 'ISL' } });
        fireEvent.click(within(dialog).getByRole('button', { name: 'Create project' }));
        expect(await within(dialog).findByText('The key prefix ISL was used before and is never reused.')).toBeInTheDocument();
    });

    it('with no team, sends the admin to Teams and refuses to submit', async () => {
        mockReads['/pm/teams'] = [];
        renderPage(<ProjectsSettings affordances={ALL} templates={NO_TEMPLATES} />);
        await screen.findByRole('link', { name: 'Islands' });
        fireEvent.click(screen.getByRole('button', { name: 'Project' }));
        const dialog = screen.getByRole('dialog');
        expect(await within(dialog).findByRole('link', { name: 'Create a team first' })).toHaveAttribute('href', '/t/acme/admin/pm/teams');
        expect(within(dialog).getByRole('button', { name: 'Create project' })).toBeDisabled();
    });

    it('archives only after the key prefix is typed, and unarchives at once', async () => {
        mockSend.mockResolvedValue({});
        renderPage(<ProjectsSettings affordances={ALL} templates={NO_TEMPLATES} />);
        fireEvent.click(await screen.findByRole('button', { name: 'Archive Islands' }));
        const dialog = screen.getByRole('dialog');
        const confirm = within(dialog).getByRole('button', { name: 'Archive project' });
        expect(confirm).toBeDisabled();
        fireEvent.change(within(dialog).getByLabelText(/Type ISL to confirm/), { target: { value: 'isl' } });
        expect(confirm).toBeDisabled();
        fireEvent.change(within(dialog).getByLabelText(/Type ISL to confirm/), { target: { value: 'ISL' } });
        fireEvent.click(confirm);
        await waitFor(() => expect(mockSend).toHaveBeenCalledWith('POST', '/api/t/acme/pm/projects/p-1/archive', { archived: true }));

        // The page behind an open dialog is out of reach, so this waits for the dialog to close.
        fireEvent.click(await screen.findByRole('button', { name: 'Unarchive Old' }));
        await waitFor(() => expect(mockSend).toHaveBeenCalledWith('POST', '/api/t/acme/pm/projects/p-2/archive', { archived: false }));
    });

    it('offers each project write only where the server does', async () => {
        renderPage(<ProjectsSettings affordances={{ ...NONE, editProject: true }} templates={NO_TEMPLATES} />);
        await screen.findByRole('link', { name: 'Islands' });
        expect(screen.getByRole('button', { name: 'Rename Islands' })).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Project' })).toBeNull();
        expect(screen.queryByRole('button', { name: /^Archive|^Unarchive/ })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Fields of Islands' })).toBeNull();
    });

    it("shows each project's due date, and changes one through the project route (A14c)", async () => {
        mockReads['/pm/projects?includeArchived=true'] = [{ ...PROJECTS[0], dueDate: '2027-03-14' }, PROJECTS[1]];
        mockSend.mockResolvedValue({});
        renderPage(<ProjectsSettings affordances={ALL} templates={NO_TEMPLATES} />);
        const row = (await screen.findByRole('link', { name: 'Islands' })).closest('tr')!;
        expect(within(row).getByText('14 Mar 2027')).toBeInTheDocument();
        // An archived project's date is read-only.
        expect(screen.queryByRole('button', { name: 'Change due date: Old' })).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Change due date: Islands' }));
        const dialog = screen.getByRole('dialog', { name: 'Due date of Islands' });
        expect(await axe(dialog)).toHaveNoViolations();
        fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
        await waitFor(() => expect(mockSend).toHaveBeenCalledWith('PATCH', '/api/t/acme/pm/projects/p-1', { dueDate: '2027-03-14' }));
        expect(mockToasts).toContainEqual({ kind: 'success', message: 'Due date of Islands saved' });
    });

    it('saves a project as a template, with its open items when asked (A7c3b)', async () => {
        mockSend.mockResolvedValue(KIT);
        renderPage(<ProjectsSettings affordances={ALL} templates={TEMPLATES} />);
        fireEvent.click(await screen.findByRole('button', { name: 'Save as template: Islands' }));
        const dialog = screen.getByRole('dialog');
        expect(within(dialog).getByLabelText(/^Template name/)).toHaveValue('Islands');
        fireEvent.change(within(dialog).getByLabelText(/^Template name/), { target: { value: 'Launch kit' } });
        fireEvent.click(within(dialog).getByRole('switch', { name: 'Include open work items' }));
        fireEvent.click(within(dialog).getByRole('button', { name: 'Save template' }));
        await waitFor(() => expect(mockSend).toHaveBeenCalledWith('POST', '/api/t/acme/pm/project-templates', { fromProjectId: 'p-1', name: 'Launch kit', includeItems: true }));
        expect(mockToasts).toContainEqual({ kind: 'success', message: 'Saved Launch kit as a project template.' });
    });

    it('offers "Save as template" only where the server does', async () => {
        renderPage(<ProjectsSettings affordances={ALL} templates={NO_TEMPLATES} />);
        await screen.findByRole('link', { name: 'Islands' });
        expect(screen.queryByRole('button', { name: 'Save as template: Islands' })).toBeNull();
    });

    it('creates a project from a template and tells what it left out (A7c3b)', async () => {
        mockReads['/pm/project-templates'] = [KIT];
        mockSend.mockResolvedValue({ id: 'p-3', teamId: 'team-1', name: 'Growth app', keyPrefix: 'GRO', version: 1, archivedAt: null, fromTemplate: { counts: {}, skipped: ['type:Spike', 'label:Ops'] } });
        renderPage(<ProjectsSettings affordances={ALL} templates={TEMPLATES} />);
        await screen.findByRole('link', { name: 'Islands' });
        fireEvent.click(screen.getByRole('button', { name: 'Project' }));
        const dialog = screen.getByRole('dialog');
        await waitFor(() => expect(document.getElementById('pm-project-template-input')).not.toBeNull());
        await userEvent.click(document.getElementById('pm-project-template-input')!);
        await userEvent.click(await screen.findByRole('option', { name: 'Launch kit' }));
        fireEvent.change(within(dialog).getByLabelText(/^Name/), { target: { value: 'Growth app' } });
        fireEvent.change(within(dialog).getByLabelText(/Key prefix/), { target: { value: 'GRO' } });
        fireEvent.click(within(dialog).getByRole('button', { name: 'Create project' }));
        await waitFor(() => expect(mockSend).toHaveBeenCalledWith('POST', '/api/t/acme/pm/projects', { teamId: 'team-1', name: 'Growth app', keyPrefix: 'GRO', templateId: 'pt-kit' }));
        expect(mockToasts).toContainEqual({ kind: 'warning', message: 'The template named things this workspace does not have, so they were left out: Spike, Ops' });
    });

    const INITIATIVES = { initiatives: [{ id: 'i-1', name: 'Self-serve checkout' }, { id: 'i-2', name: 'Faster onboarding' }] };

    it("shows each project's initiative to a reader of goals, and changes it through the project's own route (A16d)", async () => {
        mockReads['/pm/projects?includeArchived=true'] = [{ ...PROJECTS[0], initiativeId: 'i-1' }, { ...PROJECTS[1], initiativeId: 'i-gone' }];
        mockReads['/pm/initiatives'] = INITIATIVES;
        mockSend.mockResolvedValue({});
        renderPage(<ProjectsSettings affordances={ALL} templates={NO_TEMPLATES} goals={{ view: true, linkProject: true }} />);
        const row = (await screen.findByRole('link', { name: 'Islands' })).closest('tr')!;
        expect(await within(row).findByText('Self-serve checkout')).toBeInTheDocument();
        // One archived or deleted since is not listed by name.
        expect(within(screen.getByRole('link', { name: 'Old' }).closest('tr')!).getByText('An initiative no longer offered')).toBeInTheDocument();
        fireEvent.click(within(row).getByRole('button', { name: 'Change initiative: Islands' }));
        const dialog = screen.getByRole('dialog', { name: 'Initiative of Islands' });
        expect(await axe(dialog)).toHaveNoViolations();
        await userEvent.click(document.getElementById('pm-project-change-initiative-input')!);
        await userEvent.click(await screen.findByRole('option', { name: 'Faster onboarding' }));
        fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
        await waitFor(() => expect(mockSend).toHaveBeenCalledWith('PUT', '/api/t/acme/pm/projects/p-1/initiative', { initiativeId: 'i-2' }));
        expect(mockToasts).toContainEqual({ kind: 'success', message: 'Initiative of Islands saved' });
    });

    it('a move to another initiative stays: taking the project off the old one is not sent after it', async () => {
        mockReads['/pm/projects?includeArchived=true'] = [{ ...PROJECTS[0], initiativeId: 'i-1' }];
        mockReads['/pm/initiatives'] = INITIATIVES;
        mockSend.mockResolvedValue({});
        /** The initiative's own page, left a moment ago. */
        function TakenOff() {
            const { unlinkProject } = useGoalWrites();
            return <button onClick={() => unlinkProject({ id: 'p-1', name: 'Islands' }, 'i-1')}>Take off</button>;
        }
        renderPage(
            <>
                <TakenOff />
                <ProjectsSettings affordances={ALL} templates={NO_TEMPLATES} goals={{ view: true, linkProject: true }} />
            </>,
        );
        fireEvent.click(await screen.findByRole('button', { name: 'Change initiative: Islands' }));
        await userEvent.click(document.getElementById('pm-project-change-initiative-input')!);
        await userEvent.click(await screen.findByRole('option', { name: 'Faster onboarding' }));
        fireEvent.click(screen.getByRole('button', { name: 'Take off', hidden: true }));
        fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Save' }));
        await waitFor(() => expect(mockSend).toHaveBeenCalledTimes(1));
        await act(async () => __closeUndoWindowsForTest());
        expect(mockSend.mock.calls).toEqual([['PUT', '/api/t/acme/pm/projects/p-1/initiative', { initiativeId: 'i-2' }]]);
    });

    it('creates a project in an initiative, and shows and reads none without the goals keys (A16d)', async () => {
        mockReads['/pm/initiatives'] = INITIATIVES;
        mockSend.mockResolvedValue({ id: 'p-3', teamId: 'team-1', name: 'Growth app', keyPrefix: 'GRO', version: 1, archivedAt: null });
        const { unmount } = renderPage(<ProjectsSettings affordances={ALL} templates={NO_TEMPLATES} goals={{ view: true, linkProject: false }} />);
        await screen.findByRole('link', { name: 'Islands' });
        expect(screen.queryByRole('button', { name: /^Change the initiative/ })).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Project' }));
        const dialog = screen.getByRole('dialog');
        await waitFor(() => expect(document.getElementById('pm-project-initiative-input')).not.toBeNull());
        await userEvent.click(document.getElementById('pm-project-initiative-input')!);
        await userEvent.click(await screen.findByRole('option', { name: 'Self-serve checkout' }));
        fireEvent.change(within(dialog).getByLabelText(/^Name/), { target: { value: 'Growth app' } });
        fireEvent.change(within(dialog).getByLabelText(/Key prefix/), { target: { value: 'GRO' } });
        fireEvent.click(within(dialog).getByRole('button', { name: 'Create project' }));
        await waitFor(() => expect(mockSend).toHaveBeenCalledWith('POST', '/api/t/acme/pm/projects', { teamId: 'team-1', name: 'Growth app', keyPrefix: 'GRO', initiativeId: 'i-1' }));
        unmount();

        delete mockReads['/pm/initiatives'];
        renderPage(<ProjectsSettings affordances={ALL} templates={NO_TEMPLATES} />);
        await screen.findByRole('link', { name: 'Islands' });
        expect(screen.queryByRole('columnheader', { name: 'Initiative' })).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Project' }));
        expect(document.getElementById('pm-project-initiative-input')).toBeNull();
    });

    it("offers a live project's fields to a reader who may define them (A5c)", async () => {
        renderPage(<ProjectsSettings affordances={ALL} templates={NO_TEMPLATES} />);
        expect(await screen.findByRole('button', { name: 'Fields of Islands' })).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Fields of Old' })).toBeNull();
    });
});

describe("a project's field manager (A5c)", () => {
    const MANAGED = [
        {
            id: 'f-stage',
            projectId: 'p-1',
            name: 'Stage',
            type: 'SELECT',
            sortKey: 'a0',
            archived: false,
            options: [
                { id: 'o-build', name: 'Build', color: null, sortKey: 'a0', archived: false },
                { id: 'o-ship', name: 'Ship', color: null, sortKey: 'a1', archived: false },
            ],
        },
    ];
    beforeEach(() => {
        Object.assign(mockReads, { [managedFieldsPath('p-1')]: MANAGED, '/pm/projects/p-1/custom-fields': MANAGED });
    });

    it("asks for the list with a query the route's own schema takes", () => {
        const query = Object.fromEntries(new URL(managedFieldsPath('p-1'), 'http://localhost').searchParams);
        expect(IncludeArchivedQuery.parse(query)).toEqual({ includeArchived: true });
    });

    it('says that the list could not be loaded, not that the project has no fields', async () => {
        mockReads[managedFieldsPath('p-1')] = new Error('refused');
        renderPage(<CustomFieldsManager projectId="p-1" projectName="Islands" open onOpenChange={() => undefined} />);
        expect(await screen.findByRole('alert')).toHaveTextContent('This list could not be loaded.');
        expect(screen.queryByText('This project has no fields yet.')).toBeNull();
    });

    it('lists the fields, adds one, and removes an option only when the undo window closes, with no axe violations', async () => {
        jest.useFakeTimers({ doNotFake: ['queueMicrotask', 'nextTick'] });
        mockSend.mockResolvedValue({});
        const { container } = renderPage(<CustomFieldsManager projectId="p-1" projectName="Islands" open onOpenChange={() => undefined} />);
        const dialog = await screen.findByRole('dialog');
        expect(await within(dialog).findByRole('list', { name: 'Options of Stage' })).toBeInTheDocument();
        fireEvent.change(document.getElementById('pm-cf-new-name')!, { target: { value: 'Customer' } });
        fireEvent.click(within(dialog).getByRole('button', { name: 'Add field' }));
        await waitFor(() => expect(mockSend).toHaveBeenCalledWith('POST', '/api/t/acme/pm/projects/p-1/custom-fields', { name: 'Customer', type: 'TEXT' }));

        mockSend.mockClear();
        fireEvent.click(within(dialog).getByRole('button', { name: 'Remove Build' }));
        expect(mockSend).not.toHaveBeenCalled();
        await closeUndoWindow();
        expect(mockSend).toHaveBeenCalledWith('DELETE', '/api/t/acme/pm/projects/p-1/custom-fields/f-stage/options/o-build');
        jest.useRealTimers();
        expect(await axe(container)).toHaveNoViolations();
    });
});

describe('the Projects page (pm_projects.create)', () => {
    const VIEW_PROJECTS = [{ id: 'p-1', teamId: 'team-1', name: 'Islands', keyPrefix: 'ISL', archived: false }];

    it('offers the create only when the server says so, and reads the page again after one', async () => {
        mockReads['/pm/teams'] = TEAMS;
        mockSend.mockResolvedValue({ id: 'p-3', teamId: 'team-1', name: 'Docs', keyPrefix: 'DOC', version: 1, archivedAt: null });
        const { unmount } = renderPage(<ProjectsList title="Projects" projects={VIEW_PROJECTS} teams={TEAMS} />);
        expect(screen.queryByRole('button', { name: 'Project' })).toBeNull();
        unmount();

        renderPage(<ProjectsList title="Projects" projects={VIEW_PROJECTS} teams={TEAMS} createProject />);
        fireEvent.click(screen.getByRole('button', { name: 'Project' }));
        const dialog = screen.getByRole('dialog');
        fireEvent.change(within(dialog).getByLabelText(/^Name/), { target: { value: 'Docs' } });
        fireEvent.change(within(dialog).getByLabelText(/Key prefix/), { target: { value: 'DOC' } });
        await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Create project' })).toBeEnabled());
        fireEvent.click(within(dialog).getByRole('button', { name: 'Create project' }));
        await waitFor(() => expect(mockRefresh).toHaveBeenCalledTimes(1));
    });

    it('asks a creator who may not open settings to ask an admin for a team', async () => {
        mockReads['/pm/teams'] = [];
        renderPage(<ProjectsList title="Projects" projects={[]} teams={[]} createProject />);
        fireEvent.click(screen.getByRole('button', { name: 'Project' }));
        expect(await within(screen.getByRole('dialog')).findByText(/Ask an Islestone admin to create one/)).toBeInTheDocument();
        expect(within(screen.getByRole('dialog')).queryByRole('link', { name: 'Create a team first' })).toBeNull();
    });
});

describe("a project's due date (A14c)", () => {
    it('shows the date and sends a change through the project route', async () => {
        mockSend.mockResolvedValue({ id: 'p-1', dueDate: '2027-03-14' });
        renderPage(<ProjectDueDate projectId="p-1" projectName="Islands" dueDate="2027-03-14" canEdit />);
        expect(screen.getByText('Due 14 Mar 2027')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Change due date' }));
        const dialog = await screen.findByRole('dialog', { name: 'Due date of Islands' });
        expect(await axe(dialog)).toHaveNoViolations();
        fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
        await waitFor(() => expect(mockSend).toHaveBeenCalledWith('PATCH', '/api/t/acme/pm/projects/p-1', { dueDate: '2027-03-14' }));
        await waitFor(() => expect(mockRefresh).toHaveBeenCalled());
    });

    it("keeps the dialog open with the server's reason on a refusal", async () => {
        mockSend.mockRejectedValue(refusal('This project is archived.'));
        renderPage(<ProjectDueDate projectId="p-1" projectName="Islands" dueDate="2027-03-14" canEdit />);
        fireEvent.click(screen.getByRole('button', { name: 'Change due date' }));
        const dialog = await screen.findByRole('dialog', { name: 'Due date of Islands' });
        fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
        expect(await within(dialog).findByText('This project is archived.')).toBeInTheDocument();
        expect(mockRefresh).not.toHaveBeenCalled();
    });

    it('says when there is none, and offers no change unless the server does', () => {
        renderPage(<ProjectDueDate projectId="p-1" projectName="Islands" dueDate={null} canEdit={false} />);
        expect(screen.getByText('No due date')).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Change due date' })).toBeNull();
    });

    it('is a column of the Projects list', () => {
        renderPage(<ProjectsList title="Projects" projects={[{ id: 'p-1', teamId: 'team-1', name: 'Islands', keyPrefix: 'ISL', archived: false, dueDate: '2027-03-14' }]} teams={TEAMS} />);
        expect(screen.getByRole('columnheader', { name: 'Due date' })).toBeInTheDocument();
        expect(within(screen.getByRole('link', { name: 'Islands' }).closest('tr')!).getByText('14 Mar 2027')).toBeInTheDocument();
    });
});

describe('Project templates (A7c3b)', () => {
    beforeEach(() => {
        mockReads['/pm/project-templates?includeArchived=true'] = [KIT, OLD_KIT];
    });

    it('lists the templates with what each holds, archived ones marked, with no axe violations', async () => {
        const { container } = renderPage(<ProjectTemplatesSettings templates={TEMPLATES} />);
        const row = (await screen.findByText('Launch kit')).closest('tr')!;
        expect(within(row).getByText('Fields: 2 · milestones: 1 · item templates: 3 · work items: 4 · checklists: 2')).toBeInTheDocument();
        const old = screen.getByText('Old kit').closest('tr')!;
        expect(within(old).getByText('Cannot be read')).toBeInTheDocument();
        expect(within(old).getByText('Archived')).toBeInTheDocument();
        expect(await axeTable(container)).toHaveNoViolations();
    });

    it('renames a template', async () => {
        mockSend.mockResolvedValue({});
        renderPage(<ProjectTemplatesSettings templates={TEMPLATES} />);
        fireEvent.click(await screen.findByRole('button', { name: 'Rename Launch kit' }));
        const dialog = screen.getByRole('dialog');
        fireEvent.change(within(dialog).getByLabelText(/^Template name/), { target: { value: 'Kit' } });
        fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
        await waitFor(() => expect(mockSend).toHaveBeenCalledWith('PATCH', '/api/t/acme/pm/project-templates/pt-kit', { name: 'Kit' }));
    });

    it('archives and restores at once, and deletes through the undo toast', async () => {
        jest.useFakeTimers();
        mockSend.mockResolvedValue({});
        renderPage(<ProjectTemplatesSettings templates={TEMPLATES} />);
        fireEvent.click(await screen.findByRole('button', { name: 'Unarchive Old kit' }));
        await waitFor(() => expect(mockSend).toHaveBeenCalledWith('PATCH', '/api/t/acme/pm/project-templates/pt-old', { archived: false }));
        fireEvent.click(screen.getByRole('button', { name: 'Delete Launch kit' }));
        await waitFor(() => expect(screen.queryByText('Launch kit')).toBeNull());
        await closeUndoWindow();
        expect(mockSend).toHaveBeenCalledWith('DELETE', '/api/t/acme/pm/project-templates/pt-kit', undefined);
    });

    it('offers no change to a reader the server does not offer it', async () => {
        renderPage(<ProjectTemplatesSettings templates={{ ...NO_TEMPLATES, useProjectTemplates: true }} />);
        await screen.findByText('Launch kit');
        expect(screen.queryByRole('button', { name: /^Rename |^Delete |^Archive / })).toBeNull();
    });

    it('asks for nothing where the person may not create a project, and says who sees them', async () => {
        delete mockReads['/pm/project-templates?includeArchived=true'];
        renderPage(<ProjectTemplatesSettings templates={NO_TEMPLATES} />);
        expect(screen.getByRole('heading', { level: 1, name: 'Project templates' })).toBeInTheDocument();
        expect(screen.getByText('Whoever may create projects in Islestone sees the project templates.')).toBeInTheDocument();
        expect(screen.queryByText('This list could not be loaded.')).toBeNull();
        expect(screen.queryByRole('table')).toBeNull();
    });
});
