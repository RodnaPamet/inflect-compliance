/**
 * The PM module's item templates in the browser (Islestone module A7c3;
 * Islestone's `tests/rendered/templates.test.tsx` item-template half, same
 * licensor), rendered:
 *
 *   1. The create dialog offers a project's live templates; choosing one
 *      fills the form, and the create sends the template and only what the
 *      person then changed, so the server applies the rest.
 *   2. No picker when the project has no template.
 *   3. The templates manager lists the project's templates, archived ones
 *      marked, and creates one as one POST with what the form names; an
 *      edit sends the description only when it was changed.
 */
import * as React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Editor } from '@tiptap/react';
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

// The description's editor (A12d2), its chunk loaded at once.
jest.mock('next/dynamic', () => (load: () => Promise<React.ComponentType>) => {
    const Lazy = React.lazy(async () => ({ default: await load() }));
    return function Dynamic(props: Record<string, unknown>) {
        return (
            <React.Suspense fallback={null}>
                <Lazy {...props} />
            </React.Suspense>
        );
    };
});

jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), back: jest.fn(), forward: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/pm/projects/WEB',
    useSearchParams: () => new URLSearchParams(),
}));

jest.mock('@/lib/tenant-context-provider', () => ({
    ...jest.requireActual('@/lib/tenant-context-provider'),
    useTenantContext: () => ({ tenantSlug: 'acme' }),
    useTenantHref: () => (path: string) => `/t/acme${path}`,
    useTenantApiUrl: () => (path: string) => `/api/t/acme${path}`,
}));

const mockReads: Record<string, unknown> = {};
jest.mock('@/lib/hooks/use-tenant-swr', () => ({
    useTenantSWR: (path: string | null) => {
        if (path === '/pm/members') return { data: [{ id: 'u-ana', name: 'Ana Petrova', email: 'ana@example.test', image: null }], error: undefined, isLoading: false, mutate: jest.fn() };
        return { data: path ? mockReads[path] : undefined, error: undefined, isLoading: false, mutate: jest.fn(async () => undefined) };
    },
}));

jest.mock('@/components/ui/tooltip', () => ({
    __esModule: true,
    Tooltip: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    TooltipProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    InfoTooltip: ({ content }: { content: string }) => <span>{content}</span>,
    DynamicTooltipWrapper: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

import { WorkConfigProvider } from '@/components/pm/work-items/data/use-work-config';
import { NewWorkItemModal } from '@/components/pm/work-items/NewWorkItemModal';
import { ItemTemplatesManager } from '@/components/pm/work-items/templates/ItemTemplatesManager';
import type { WorkItemAffordances, WorkItemTemplateData, WorkItemViewConfig } from '@/lib/pm/work-items/types';

const CONFIG: WorkItemViewConfig = {
    projects: [{ id: 'p-web', teamId: 't-core', name: 'Website', keyPrefix: 'WEB', archived: false }],
    teams: [{ id: 't-core', name: 'Core' }],
    states: [{ id: 's-todo', teamId: 't-core', name: 'Todo', category: 'UNSTARTED', isDefault: true }],
    types: [
        { id: 'ty-task', name: 'Task', icon: null, color: null },
        { id: 'ty-bug', name: 'Bug', icon: null, color: null },
    ],
    labels: [{ id: 'l-ui', teamId: null, name: 'UI', color: null }],
    customFields: [],
    cycles: [],
    milestones: [],
    fieldSetEntries: [],
};
const ALL: WorkItemAffordances = { create: true, edit: true, assign: true, comment: true, delete: true, manageCustomFields: true };

const doc = (text: string) => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] });
const BUG: WorkItemTemplateData = {
    id: 'tpl-bug',
    projectId: 'p-web',
    name: 'Bug report',
    title: 'A bug',
    description: doc('Steps to reproduce') as WorkItemTemplateData['description'],
    typeId: 'ty-bug',
    priority: 'HIGH',
    labelIds: ['l-ui'],
    assigneeId: 'u-ana',
    dueInDays: null,
    customFields: {},
    subItems: [{ title: 'Reproduce' }, { title: 'Fix' }],
    archived: false,
};
const OLD: WorkItemTemplateData = { ...BUG, id: 'tpl-old', name: 'Old', subItems: [], archived: true };
const LIVE = '/pm/projects/p-web/item-templates';
const EVERY = '/pm/projects/p-web/item-templates?includeArchived=true';

// jsdom lays nothing out, so a Range has no boxes; the editor asks for them to scroll to the caret.
beforeAll(() => {
    Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
    Range.prototype.getBoundingClientRect = () => new DOMRect();
});
/** The description's text box, once its editor has loaded. */
const descriptionBox = async (id: string) => {
    await waitFor(() => expect(document.getElementById(id)).toHaveAttribute('role', 'textbox'));
    return document.getElementById(id) as HTMLElement & { editor: Editor };
};

const fetchMock = jest.fn();
beforeEach(() => {
    fetchMock.mockReset();
    global.fetch = fetchMock as unknown as typeof fetch;
    for (const k of Object.keys(mockReads)) delete mockReads[k];
});

function renderWith(ui: React.ReactElement) {
    return render(
        <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
            <WorkConfigProvider config={CONFIG} affordances={ALL}>
                {ui}
            </WorkConfigProvider>
        </SWRConfig>,
    );
}

describe('the create dialog from a template', () => {
    it("fills the form from the template and sends the template with only what the person changed", async () => {
        mockReads[LIVE] = [BUG];
        fetchMock.mockResolvedValue({ ok: true, status: 201, text: async () => JSON.stringify({ id: 'w-9', key: 'WEB-9', title: 'A bug' }) });
        renderWith(<NewWorkItemModal open onOpenChange={jest.fn()} initial={{ projectId: 'p-web' }} />);
        await userEvent.click(document.getElementById('pm-work-item-template-input')!);
        await userEvent.click(await screen.findByRole('option', { name: 'Bug report' }));
        expect((document.getElementById('pm-work-item-title-input') as HTMLInputElement).value).toBe('A bug');
        expect((await descriptionBox('pm-work-item-description-input')).textContent).toBe('Steps to reproduce');
        expect(screen.getByText(/sub-items and field values are added/)).toBeInTheDocument();
        await act(async () => {
            fireEvent.click(document.getElementById('pm-work-item-create-submit')!);
        });
        await waitFor(() => expect(fetchMock).toHaveBeenCalled());
        const [url, init] = fetchMock.mock.calls[0]! as [string, RequestInit];
        expect(url).toBe('/api/t/acme/pm/work-items');
        // The template's title, type, priority, labels, assignee and description are the server's to apply.
        expect(JSON.parse(init.body as string)).toEqual({ projectId: 'p-web', stateId: 's-todo', templateId: 'tpl-bug' });
    });

    it('sends what the person changed after choosing the template, a cleared field as cleared', async () => {
        mockReads[LIVE] = [BUG];
        fetchMock.mockResolvedValue({ ok: true, status: 201, text: async () => JSON.stringify({ id: 'w-9', key: 'WEB-9', title: 'Mine' }) });
        renderWith(<NewWorkItemModal open onOpenChange={jest.fn()} initial={{ projectId: 'p-web' }} />);
        await userEvent.click(document.getElementById('pm-work-item-template-input')!);
        await userEvent.click(await screen.findByRole('option', { name: 'Bug report' }));
        fireEvent.change(document.getElementById('pm-work-item-title-input')!, { target: { value: 'Mine' } });
        const description = await descriptionBox('pm-work-item-description-input');
        act(() => void description.editor.commands.clearContent(true));
        await act(async () => {
            fireEvent.click(document.getElementById('pm-work-item-create-submit')!);
        });
        await waitFor(() => expect(fetchMock).toHaveBeenCalled());
        const body = JSON.parse((fetchMock.mock.calls[0]![1] as RequestInit).body as string);
        expect(body).toEqual({ projectId: 'p-web', stateId: 's-todo', templateId: 'tpl-bug', title: 'Mine', description: null });
    });

    it('offers no picker when the project has no template', () => {
        mockReads[LIVE] = [];
        renderWith(<NewWorkItemModal open onOpenChange={jest.fn()} initial={{ projectId: 'p-web' }} />);
        expect(document.getElementById('pm-work-item-template-input')).toBeNull();
    });
});

describe('the item templates manager', () => {
    it('lists the templates, archived ones marked, and creates one as one POST', async () => {
        mockReads[EVERY] = [BUG, OLD];
        fetchMock.mockResolvedValue({ ok: true, status: 201, text: async () => JSON.stringify({ ...BUG, id: 'tpl-new' }) });
        renderWith(<ItemTemplatesManager open onOpenChange={jest.fn()} projectId="p-web" teamId="t-core" projectName="Website" />);
        const list = screen.getByRole('region', { name: 'Templates' });
        expect(within(list).getByText('Bug report')).toBeInTheDocument();
        expect(within(list).getByText('Makes: A bug · sub-items: 2')).toBeInTheDocument();
        expect(within(list).getByRole('button', { name: 'Restore Old' })).toBeInTheDocument();
        fireEvent.change(document.getElementById('pm-tpl-name')!, { target: { value: 'Release' } });
        fireEvent.change(document.getElementById('pm-tpl-title')!, { target: { value: 'Release checklist' } });
        fireEvent.change(document.getElementById('pm-tpl-due')!, { target: { value: '3' } });
        fireEvent.change(document.getElementById('pm-tpl-subitems')!, { target: { value: 'Tag\n\nAnnounce' } });
        await act(async () => {
            fireEvent.click(document.getElementById('pm-tpl-save-btn')!);
        });
        await waitFor(() => expect(fetchMock).toHaveBeenCalled());
        const [url, init] = fetchMock.mock.calls[0]! as [string, RequestInit];
        expect(url).toBe('/api/t/acme/pm/projects/p-web/item-templates');
        expect(init.method).toBe('POST');
        expect(JSON.parse(init.body as string)).toEqual({
            name: 'Release',
            title: 'Release checklist',
            description: null,
            typeId: 'ty-task',
            priority: 'NONE',
            labelIds: [],
            assigneeId: null,
            dueInDays: 3,
            subItems: [{ title: 'Tag' }, { title: 'Announce' }],
        });
    });

    it('an edit sends the description only when it was changed, and refuses a due offset past the limit', async () => {
        mockReads[EVERY] = [BUG];
        fetchMock.mockResolvedValue({ ok: true, status: 200, text: async () => JSON.stringify(BUG) });
        renderWith(<ItemTemplatesManager open onOpenChange={jest.fn()} projectId="p-web" teamId="t-core" projectName="Website" />);
        fireEvent.click(screen.getByRole('button', { name: 'Edit Bug report' }));
        expect((await descriptionBox('pm-tpl-description')).textContent).toBe('Steps to reproduce');
        fireEvent.change(document.getElementById('pm-tpl-due')!, { target: { value: '9999' } });
        await act(async () => {
            fireEvent.click(document.getElementById('pm-tpl-save-btn')!);
        });
        expect(screen.getByRole('alert')).toHaveTextContent('Due in days is a whole number from 0 to 3650.');
        expect(fetchMock).not.toHaveBeenCalled();
        fireEvent.change(document.getElementById('pm-tpl-due')!, { target: { value: '5' } });
        await act(async () => {
            fireEvent.click(document.getElementById('pm-tpl-save-btn')!);
        });
        await waitFor(() => expect(fetchMock).toHaveBeenCalled());
        const [url, init] = fetchMock.mock.calls[0]! as [string, RequestInit];
        expect(url).toBe('/api/t/acme/pm/projects/p-web/item-templates/tpl-bug');
        expect(init.method).toBe('PATCH');
        const body = JSON.parse(init.body as string);
        expect(body).not.toHaveProperty('description');
        expect(body).toMatchObject({ name: 'Bug report', dueInDays: 5, typeId: 'ty-bug', labelIds: ['l-ui'], assigneeId: 'u-ana' });
    });
});
