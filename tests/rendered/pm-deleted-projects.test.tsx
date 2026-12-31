/**
 * Deleting a PM project on a page and bringing it back, what holds a team, and a
 * project page's link to its requests (Islestone module f5), in both languages,
 * with axe:
 *
 *   1. a project, live or archived, is deleted only once its key is typed, by
 *      somebody the server lets, and the dialog says what goes and for how long it
 *      can come back;
 *   2. "Deleted" lists what can be restored, by whom and until when it was deleted,
 *      and restores it; a refusal is said and the list read again;
 *   3. a refused delete of a team names the projects that hold it, and says whether
 *      there is something to do or only a day to wait for;
 *   4. the link says how many requests are new once they are counted, and nothing
 *      of a number when there are none or they cannot be counted.
 */
import * as React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { axe } from 'jest-axe';
import { SWRConfig } from 'swr';

let mockLocale: 'en' | 'bg' = 'en';
jest.mock('next-intl', () => jest.requireActual('../helpers/pm-intl-mock').pmIntlMock(() => mockLocale));
jest.mock('@/lib/tenant-context-provider', () => ({
    ...jest.requireActual('@/lib/tenant-context-provider'),
    useTenantContext: () => ({ tenantSlug: 'acme' }),
    useTenantHref: () => (path: string) => `/t/acme${path}`,
    useTenantApiUrl: () => (path: string) => `/api/t/acme${path}`,
}));
jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), back: jest.fn(), forward: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/admin/pm/projects',
    useSearchParams: () => new URLSearchParams(),
}));
jest.mock('@/components/ui/tooltip', () => ({
    __esModule: true,
    Tooltip: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    TooltipProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    InfoTooltip: ({ content }: { content: string }) => <span>{content}</span>,
    DynamicTooltipWrapper: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
const mockToasts: Array<readonly [kind: string, message: string]> = [];
jest.mock('sonner', () => {
    const record = (kind: string) => (message: string) => mockToasts.push([kind, String(message)]);
    return { toast: Object.assign(record('message'), { success: record('success'), error: record('error'), info: record('info'), warning: record('warning'), custom: () => 1, dismiss: (id: unknown) => id }), Toaster: () => null };
});
/** What each read answers; an error is thrown. */
const mockReads: Record<string, unknown> = {};
const mockAsked: string[] = [];
jest.mock('@/lib/api-client', () => ({
    ...jest.requireActual('@/lib/api-client'),
    apiGet: async (url: string) => {
        const path = url.replace(/^\/api\/t\/acme/, '');
        mockAsked.push(path);
        if (!(path in mockReads)) throw new Error(`unexpected read ${path}`);
        if (mockReads[path] instanceof Error) throw mockReads[path];
        return mockReads[path];
    },
}));
const mockSend = jest.fn();
jest.mock('@/lib/pm/data/api-client', () => ({ ...jest.requireActual('@/lib/pm/data/api-client'), pmSend: (...args: unknown[]) => mockSend(...args) }));

import { ProjectIntakeLink } from '@/components/pm/intake/ProjectIntakeLink';
import { ProjectsSettings } from '@/components/pm/settings/ProjectsSettings';
import type { PmSettingsAffordances } from '@/components/pm/settings/settings-data';
import { TeamsSettings } from '@/components/pm/settings/TeamsSettings';
import { __resetPendingUndoToastsForTest } from '@/components/ui/hooks/use-toast-with-undo';
import { ApiClientError } from '@/lib/api-client';
import type { DeletedProjects, TeamHasProjectsDetails } from '@/lib/pm/work-items/deleted-projects';
import { formatDate, formatDateTime } from '@inflect/ui/lib/format-date';

const ALL: PmSettingsAffordances = { manageWorkConfig: true, createProject: true, editProject: true, archiveProject: true, manageCustomFields: true };
const NO_TEMPLATES = { manageItemTemplates: false, useProjectTemplates: false, manageProjectTemplates: false };
const LIVE = { id: 'p-1', teamId: 'team-1', name: 'Islands', keyPrefix: 'ISL', version: 1, archivedAt: null };
const SHELVED = { id: 'p-2', teamId: 'team-1', name: 'Old', keyPrefix: 'OLD', version: 3, archivedAt: '2026-11-01T00:00:00.000Z' };
const GONE: DeletedProjects = {
    projects: [
        { id: 'p-8', name: 'Harbour', keyPrefix: 'HAR', isPrivate: false, deletedAt: '2026-12-20T10:00:00.000Z', deletedBy: 'Mira Petrova', restorableUntil: '2027-01-19T10:00:00.000Z' },
        { id: 'p-9', name: 'Quay', keyPrefix: 'QUA', isPrivate: false, deletedAt: '2026-12-10T10:00:00.000Z', deletedBy: null, restorableUntil: '2027-01-09T10:00:00.000Z' },
    ],
    truncated: false,
};
const DELETED = '/pm/projects/deleted';
const PROJECTS = '/pm/projects?includeArchived=true';
const refused = (sentence: string, details?: unknown) => new ApiClientError('Request failed with status 409', 'CONFLICT', 409, details, undefined, sentence);

/** The mirrored DataTable's empty action header cell is upstream's. */
const accessible = async (container: Element) => expect(await axe(container, { rules: { 'empty-table-header': { enabled: false } } })).toHaveNoViolations();
const show = (node: React.ReactNode) =>
    render(
        <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, shouldRetryOnError: false }}>
            <main>{node}</main>
        </SWRConfig>,
    );
const settings = (over: Partial<PmSettingsAffordances> = {}) => show(<ProjectsSettings affordances={{ ...ALL, ...over }} templates={NO_TEMPLATES} />);

beforeEach(() => {
    mockLocale = 'en';
    for (const path of Object.keys(mockReads)) delete mockReads[path];
    Object.assign(mockReads, { '/pm/teams': [{ id: 'team-1', name: 'Core' }], [PROJECTS]: [LIVE, SHELVED], [DELETED]: GONE });
    mockAsked.length = 0;
    mockToasts.length = 0;
    mockSend.mockReset().mockResolvedValue({});
    __resetPendingUndoToastsForTest();
});
afterEach(() => {
    __resetPendingUndoToastsForTest();
    jest.useRealTimers();
});

const WORDS = {
    en: { del: 'Delete Islands', title: 'Delete Islands?', type: /^Type ISL to confirm/, confirm: 'Delete project', days: /for 30 days.*erased for good.*never used again/, toast: 'Project Islands deleted. It can be restored for 30 days.', open: 'Deleted', heading: 'Deleted projects', former: 'Former member', restore: 'Restore Harbour', restored: 'Project Harbour restored', back: 'Back to projects' },
    bg: { del: 'Изтриване на Islands', title: 'Изтриване на Islands?', type: /^Въведете ISL, за да потвърдите/, confirm: 'Изтриване на проекта', days: /до 30 дни.*изтрива окончателно.*не се използва повторно/, toast: 'Проектът Islands е изтрит. Може да бъде възстановен до 30 дни.', open: 'Изтрити', heading: 'Изтрити проекти', former: 'Бивш член', restore: 'Възстановяване на Harbour', restored: 'Проектът Harbour е възстановен', back: 'Обратно към проектите' },
} as const;

describe.each(['en', 'bg'] as const)('in %s', (locale) => {
    const words = WORDS[locale];
    beforeEach(() => {
        mockLocale = locale;
    });

    it('a project is deleted once its key is typed, and the dialog says what goes and for how long it can come back', async () => {
        settings();
        fireEvent.click(await screen.findByRole('button', { name: words.del }));
        const dialog = screen.getByRole('dialog', { name: words.title });
        expect(dialog).toHaveTextContent(words.days);
        expect(dialog).not.toHaveTextContent(/\{(days|name|prefix)\}/);
        await accessible(dialog);
        const confirm = within(dialog).getByRole('button', { name: words.confirm });
        expect(confirm).toBeDisabled();
        fireEvent.change(within(dialog).getByLabelText(words.type), { target: { value: 'IS' } });
        expect(confirm).toBeDisabled();
        fireEvent.change(within(dialog).getByLabelText(words.type), { target: { value: 'ISL' } });
        expect(mockSend).not.toHaveBeenCalled();
        const before = mockAsked.filter((path) => path === PROJECTS).length;
        fireEvent.click(confirm);
        await waitFor(() => expect(mockToasts).toEqual([['success', words.toast]]));
        expect(mockSend.mock.calls).toEqual([['DELETE', '/api/t/acme/pm/projects/p-1', undefined]]);
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
        expect(mockAsked.filter((path) => path === PROJECTS).length).toBe(before + 1);
    });

    it('"Deleted" says who deleted each and until when it can come back, and restores one', async () => {
        const { container } = settings();
        fireEvent.click(await screen.findByRole('button', { name: words.open }));
        expect(await screen.findByRole('heading', { level: 1, name: words.heading })).toBeInTheDocument();
        const row = (await screen.findByText('Harbour')).closest('tr')!;
        for (const said of ['HAR', 'Mira Petrova', formatDate('2026-12-20T10:00:00.000Z'), formatDateTime('2027-01-19T10:00:00.000Z')]) expect(row).toHaveTextContent(said);
        expect(screen.getByText('Quay').closest('tr')).toHaveTextContent(words.former);
        expect(container).not.toHaveTextContent(/\{(days|name)\}/);
        await accessible(container);

        mockSend.mockImplementation(async () => {
            mockReads[DELETED] = { ...GONE, projects: GONE.projects.slice(1) };
        });
        fireEvent.click(screen.getByRole('button', { name: words.restore }));
        await waitFor(() => expect(mockToasts).toEqual([['success', words.restored]]));
        expect(mockSend.mock.calls).toEqual([['POST', '/api/t/acme/pm/projects/p-8/restore', undefined]]);
        await waitFor(() => expect(screen.queryByText('Harbour')).toBeNull());
        fireEvent.click(screen.getByRole('button', { name: words.back }));
        expect(await screen.findByRole('button', { name: words.del })).toBeInTheDocument();
    });
});

describe('deleting and restoring', () => {
    it('an archived project can be deleted too, and a refusal stays in the dialog', async () => {
        mockSend.mockRejectedValue(refused('Another change was being made. Try again.'));
        settings();
        fireEvent.click(await screen.findByRole('button', { name: 'Delete Old' }));
        const dialog = screen.getByRole('dialog');
        fireEvent.change(within(dialog).getByLabelText(/Type OLD to confirm/), { target: { value: 'OLD' } });
        fireEvent.click(within(dialog).getByRole('button', { name: 'Delete project' }));
        expect(await within(dialog).findByRole('alert')).toHaveTextContent('Another change was being made. Try again.');
        expect(mockToasts).toEqual([]);
    });

    it('neither is offered where the server lets nobody delete, and the deleted ones are not read', async () => {
        settings({ archiveProject: false });
        await screen.findByRole('button', { name: 'Rename Islands' });
        expect(screen.queryByRole('button', { name: /^Delete/ })).toBeNull();
        expect(screen.getByRole('button', { name: 'Project' })).toBeInTheDocument();
        expect(mockAsked).not.toContain(DELETED);
    });

    it('a restore that is refused says why and reads the list again', async () => {
        mockSend.mockImplementation(async () => {
            mockReads[DELETED] = { projects: [], truncated: false };
            throw refused('Deleted project not found');
        });
        settings();
        fireEvent.click(await screen.findByRole('button', { name: 'Deleted' }));
        fireEvent.click(await screen.findByRole('button', { name: 'Restore Harbour' }));
        await waitFor(() => expect(mockToasts).toEqual([['error', 'Deleted project not found']]));
        expect(await screen.findByText('No deleted projects')).toBeInTheDocument();
    });
});

describe('what holds a team', () => {
    const until = '2027-01-19T10:00:00.000Z';
    const of = (status: 'ACTIVE' | 'ARCHIVED' | 'DELETED', name: string) => ({ id: name, name, keyPrefix: 'K', status, restorableUntil: status === 'DELETED' ? until : null });
    const held = (over: Partial<TeamHasProjectsDetails>): TeamHasProjectsDetails => ({ reason: 'TEAM_HAS_PROJECTS', projects: [], more: 0, unseen: 0, ...over });

    async function refusalFor(details: unknown, name: string): Promise<string> {
        jest.useFakeTimers();
        mockSend.mockRejectedValue(refused('The sentence of the server.', details));
        show(<TeamsSettings affordances={ALL} />);
        fireEvent.click(await screen.findByRole('button', { name }));
        await act(async () => {
            await jest.advanceTimersByTimeAsync(6000);
        });
        // The team is back in its list.
        expect(await screen.findByRole('link', { name: 'Core' })).toBeInTheDocument();
        expect(mockToasts.map(([kind]) => kind)).toEqual(['error']);
        return mockToasts[0]![1];
    }

    it('is named: live, archived and deleted projects, how many more, and the private ones without their names', async () => {
        const details = held({ projects: [of('ACTIVE', 'Islands'), of('ARCHIVED', 'Old'), of('DELETED', 'Harbour')], more: 4, unseen: 1 });
        expect(await refusalFor(details, 'Delete Core')).toBe(
            `Core still has projects, and a project cannot be moved to another team. Delete them first: a deleted project keeps its team for 30 days, while it can be restored. Its projects: Islands, Old (archived), Harbour (deleted, can be restored until ${formatDate(until)}), 4 more, 1 private project you cannot see.`,
        );
    });

    it('when only deleted projects hold it, says that it has to wait for them', async () => {
        expect(await refusalFor(held({ projects: [of('DELETED', 'Harbour')] }), 'Delete Core')).toBe(
            `Core cannot be deleted yet: a deleted project keeps its team for 30 days, while it can be restored. Its projects: Harbour (deleted, can be restored until ${formatDate(until)}).`,
        );
    });

    it('is said in Bulgarian, with the plural of the private ones', async () => {
        mockLocale = 'bg';
        expect(await refusalFor(held({ projects: [of('ARCHIVED', 'Old')], more: 2, unseen: 3 }), 'Изтриване на Core')).toBe(
            'Екипът Core още има проекти, а проект не може да се премести в друг екип. Първо ги изтрийте: изтритият проект пази екипа си 30 дни, докато може да бъде възстановен. Проектите му: Old (архивиран), още 2, 3 частни проекта, които не виждате.',
        );
    });

    it("any other refusal is the server's own sentence", async () => {
        expect(await refusalFor({ reason: 'SOMETHING_ELSE' }, 'Delete Core')).toBe('The sentence of the server.');
    });
});

describe("a project page's link to its requests", () => {
    const COUNT = '/pm/intake/requests/count?projectId=p-1';
    const link = () => show(<ProjectIntakeLink projectId="p-1" keyPrefix="ISL" />);

    it.each([
        ['en', 1, 'Intake 1 new request'],
        ['en', 12, 'Intake 12 new requests'],
        ['bg', 1, 'Заявки 1 нова заявка'],
        ['bg', 12, 'Заявки 12 нови заявки'],
    ] as const)('in %s, with %i new, is called "%s"', async (locale, total, name) => {
        mockLocale = locale;
        mockReads[COUNT] = { total, byProject: { 'p-1': total } };
        const { container } = link();
        const found = await screen.findByRole('link', { name });
        expect(found).toHaveAttribute('href', '/t/acme/pm/projects/ISL/intake');
        await accessible(container);
    });

    it.each([
        ['there are none', { total: 0, byProject: {} }],
        ['they cannot be counted', new Error('no answer')],
    ])('says no number when %s', async (_why, answer) => {
        mockReads[COUNT] = answer;
        link();
        await waitFor(() => expect(mockAsked).toEqual([COUNT]));
        expect(screen.getByRole('link', { name: 'Intake' })).toHaveTextContent(/^Intake\s*$/);
    });
});
