/**
 * The PM module's field sets in the browser (Islestone module A10b;
 * Islestone's `tests/rendered/field-sets.test.tsx`, same licensor), rendered:
 *
 *   1. The create dialog reads the server's rules, leaves out a hidden field,
 *      marks a required one (its custom fields and start date offered too)
 *      and stops a create that leaves one empty, naming it, before anything
 *      is sent; a value held for a field the type hides is not sent; a
 *      template's own field value counts as filled.
 *   2. The detail leaves out a hidden field with no value, keeps one that
 *      holds a value, marks a required one and names what an open item lacks.
 *   3. A field-set refusal is worded from its details.
 *   4. Settings → a type's fields offers the change only to who may make it,
 *      and the answer only Shown or Hidden.
 *   5. The field manager sets a custom field's rule per type.
 *   6. The intake accept offers what the chosen type requires.
 */
import * as React from 'react';
import { act, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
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

jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), back: jest.fn(), forward: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/pm/projects/WEB',
    useSearchParams: () => new URLSearchParams(),
}));

jest.mock('@/lib/tenant-context-provider', () => ({
    ...jest.requireActual('@/lib/tenant-context-provider'),
    useTenantContext: () => ({ tenantSlug: 'acme', userId: 'u-ana' }),
    useCurrentUserId: () => 'u-ana',
    useTenantHref: () => (path: string) => `/t/acme${path}`,
    useTenantApiUrl: () => (path: string) => `/api/t/acme${path}`,
}));

const mockReads: Record<string, unknown> = {};
const mockMutate = jest.fn(async () => undefined);
jest.mock('@/lib/hooks/use-tenant-swr', () => ({
    useTenantSWR: (path: string | null) => {
        if (path === '/pm/members') return { data: [{ id: 'u-ana', name: 'Ana Petrova', email: 'ana@example.test', image: null }], error: undefined, isLoading: false, mutate: jest.fn() };
        return { data: path ? mockReads[path] : undefined, error: undefined, isLoading: false, mutate: mockMutate };
    },
}));

jest.mock('@/components/ui/tooltip', () => ({
    __esModule: true,
    Tooltip: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    TooltipProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    InfoTooltip: ({ content }: { content: string }) => <span>{content}</span>,
    DynamicTooltipWrapper: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

// Who else has the item open (A28c) is `pm-here-now.test.tsx`; its room's token would be one more request here.
jest.mock('@/components/pm/presence/lazy-here-now', () => ({ LazyItemHereNow: () => null }));

import { IntakeDialog } from '@/components/pm/intake/IntakeDialogs';
import { WorkItemTypeFieldsSettings } from '@/components/pm/settings/WorkItemTypeFieldsSettings';
import { useRefusalText } from '@/components/pm/work-items/data/use-field-sets';
import { WorkConfigProvider } from '@/components/pm/work-items/data/use-work-config';
import { CustomFieldsManager } from '@/components/pm/work-items/fields/CustomFieldsManager';
import { NewWorkItemModal } from '@/components/pm/work-items/NewWorkItemModal';
import { WorkItemDetail } from '@/components/pm/work-items/WorkItemDetail';
import { ApiClientError } from '@/lib/pm/data/api-client';
import type { IntakeRequestDetail } from '@/lib/pm/intake/types';
import type { FieldSetEntry } from '@/lib/pm/work-items/field-sets';
import type { WorkItemAffordances, WorkItemViewConfig } from '@/lib/pm/work-items/types';

const rule = (field: string, requirement: FieldSetEntry['requirement'], typeId = 'ty-task'): FieldSetEntry => ({ typeId, projectId: null, builtInField: field, customFieldId: null, requirement });
const customRule = (customFieldId: string, requirement: FieldSetEntry['requirement']): FieldSetEntry => ({ typeId: 'ty-task', projectId: 'p-web', builtInField: null, customFieldId, requirement });

const CONFIG: WorkItemViewConfig = {
    projects: [{ id: 'p-web', teamId: 't-core', name: 'Website', keyPrefix: 'WEB', archived: false }],
    teams: [{ id: 't-core', name: 'Core' }],
    states: [
        { id: 's-todo', teamId: 't-core', name: 'Todo', category: 'UNSTARTED', isDefault: true },
        { id: 's-done', teamId: 't-core', name: 'Done', category: 'DONE', isDefault: true },
    ],
    types: [
        { id: 'ty-task', name: 'Task', icon: null, color: null },
        { id: 'ty-bug', name: 'Bug', icon: null, color: null },
    ],
    labels: [],
    customFields: [],
    cycles: [],
    milestones: [],
    fieldSetEntries: [rule('dueDate', 'REQUIRED'), rule('priority', 'HIDDEN')],
};
const ALL: WorkItemAffordances = { create: true, edit: true, assign: true, comment: true, delete: true, manageCustomFields: true };
const FIELD = { id: 'f-zone', projectId: 'p-web', name: 'Zone', type: 'TEXT', sortKey: 'a', archived: false, options: [] };
const FIELDS_PATH = '/pm/projects/p-web/custom-fields';
const RULES_PATH = '/pm/projects/p-web/type-fields';

const fetchMock = jest.fn();
beforeEach(() => {
    fetchMock.mockReset();
    mockMutate.mockClear();
    global.fetch = fetchMock as unknown as typeof fetch;
    for (const k of Object.keys(mockReads)) delete mockReads[k];
});

function renderWith(ui: React.ReactElement, config: WorkItemViewConfig = CONFIG) {
    return render(
        <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
            <WorkConfigProvider config={config} affordances={ALL}>
                {ui}
            </WorkConfigProvider>
        </SWRConfig>,
    );
}
const el = (id: string) => document.getElementById(id);
const submitCreate = () =>
    act(async () => {
        fireEvent.click(el('pm-work-item-create-submit')!);
    });
const sentBody = () => JSON.parse((fetchMock.mock.calls[0]![1] as RequestInit).body as string) as Record<string, unknown>;

describe('the create dialog', () => {
    it('leaves out a hidden field, marks a required one, and stops a create that leaves it empty', async () => {
        renderWith(<NewWorkItemModal open onOpenChange={jest.fn()} initial={{ projectId: 'p-web' }} />);
        expect(el('pm-work-item-priority-input')).toBeNull();
        expect(el('pm-work-item-due-input')).not.toBeNull();
        fireEvent.change(el('pm-work-item-title-input')!, { target: { value: 'Needs a date' } });
        await submitCreate();
        expect(el('pm-work-item-create-error')).toHaveTextContent('Fill the required fields first: Due date.');
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it("offers the type's required custom field and sends its value, and no value for a hidden field", async () => {
        mockReads[FIELDS_PATH] = [FIELD];
        mockReads[RULES_PATH] = [customRule('f-zone', 'REQUIRED')];
        fetchMock.mockResolvedValue({ ok: true, status: 201, text: async () => JSON.stringify({ id: 'w-9', key: 'WEB-9', title: 'x', labelIds: [] }) });
        renderWith(<NewWorkItemModal open onOpenChange={jest.fn()} initial={{ projectId: 'p-web' }} />, { ...CONFIG, fieldSetEntries: [rule('priority', 'HIDDEN')] });
        fireEvent.change(el('pm-work-item-title-input')!, { target: { value: 'Zoned' } });
        await submitCreate();
        expect(el('pm-work-item-create-error')).toHaveTextContent('Fill the required fields first: Zone.');
        fireEvent.change(el('pm-work-item-cf-f-zone-input')!, { target: { value: 'North' } });
        fireEvent.blur(el('pm-work-item-cf-f-zone-input')!);
        await submitCreate();
        await waitFor(() => expect(fetchMock).toHaveBeenCalled());
        const body = sentBody();
        expect(body).toMatchObject({ title: 'Zoned', customFields: { 'f-zone': 'North' } });
        expect(body).not.toHaveProperty('priority');
    });

    it("counts a template's own value for a required field as filled", async () => {
        mockReads[FIELDS_PATH] = [FIELD];
        mockReads[RULES_PATH] = [customRule('f-zone', 'REQUIRED')];
        mockReads['/pm/projects/p-web/item-templates'] = [
            { id: 'tpl', projectId: 'p-web', name: 'Zoned', title: 'From it', description: null, typeId: 'ty-task', priority: 'NONE', labelIds: [], assigneeId: null, dueInDays: null, customFields: { 'f-zone': 'South' }, subItems: [], archived: false },
        ];
        fetchMock.mockResolvedValue({ ok: true, status: 201, text: async () => JSON.stringify({ id: 'w-9', key: 'WEB-9', title: 'x', labelIds: [] }) });
        renderWith(<NewWorkItemModal open onOpenChange={jest.fn()} initial={{ projectId: 'p-web' }} />, { ...CONFIG, fieldSetEntries: [] });
        await userEvent.click(el('pm-work-item-template-input')!);
        await userEvent.click(await screen.findByRole('option', { name: 'Zoned' }));
        expect((el('pm-work-item-cf-f-zone-input') as HTMLInputElement).value).toBe('South');
        await submitCreate();
        await waitFor(() => expect(fetchMock).toHaveBeenCalled());
        expect(sentBody()).toEqual({ projectId: 'p-web', stateId: 's-todo', templateId: 'tpl' });
    });
});

describe('the detail', () => {
    const item = {
        id: 'w-1', key: 'WEB-1', number: 1, title: 'An item', projectId: 'p-web', teamId: 't-core', typeId: 'ty-task', stateId: 's-todo', stateCategory: 'UNSTARTED',
        priority: 'NONE', assigneeId: null, createdByUserId: 'u-ana', parentId: null, cycleId: null, milestoneId: null, waitingOnUserId: null, recurrenceId: null, occurrenceOn: null, repeats: false,
        sortKey: 'a', startDate: null, dueDate: null, version: 1, labelIds: [], customFields: {}, createdAt: '2026-01-01', updatedAt: '2026-01-01',
        description: null, project: { id: 'p-web', name: 'Website', keyPrefix: 'WEB', archivedAt: null }, state: { id: 's-todo', name: 'Todo', category: 'UNSTARTED' },
        type: { id: 'ty-task', name: 'Task' }, parent: null, labels: [], counts: { subItems: 0, comments: 0, watchers: 0 },
    };

    it('leaves out an empty hidden field, marks a required one and names what the open item lacks', () => {
        mockReads['/pm/work-items/w-1'] = item;
        renderWith(<WorkItemDetail workItemId="w-1" variant="sheet" />);
        expect(el('pm-priority-w-1')).toBeNull();
        expect(screen.getByText('(required)', { exact: false })).toBeInTheDocument();
        expect(screen.getByText('Required fields not filled yet: Due date.')).toBeInTheDocument();
    });

    it('keeps a hidden field that holds a value, and asks nothing of a closed item', () => {
        mockReads['/pm/work-items/w-1'] = { ...item, priority: 'HIGH', stateId: 's-done', stateCategory: 'DONE', state: { id: 's-done', name: 'Done', category: 'DONE' } };
        renderWith(<WorkItemDetail workItemId="w-1" variant="sheet" />);
        expect(el('pm-priority-w-1')).not.toBeNull();
        expect(screen.queryByText(/Required fields not filled yet/)).toBeNull();
    });
});

describe('a refusal', () => {
    const refused = (details: Record<string, unknown>) => new ApiClientError('server words', 'BAD_REQUEST', 400, details, undefined, 'server words');

    it('of the field set is worded from its fields; any other keeps the server\'s sentence', () => {
        const { result } = renderHook(() => useRefusalText());
        const text = (d: Record<string, unknown>) => result.current(refused(d), 'fallback');
        expect(text({ reason: 'FIELD_SET_UNMET', fields: ['dueDate', 'cf:f-zone'], fieldNames: ['Due date', 'Zone'] })).toBe('This work item needs these fields: Due date, Zone.');
        expect(text({ reason: 'FIELD_SET_UNMET', fields: ['dueDate'], fieldNames: ['Due date'], item: 'WEB-4' })).toBe('WEB-4 needs these fields: Due date.');
        expect(text({ reason: 'FIELD_HIDDEN', fields: ['priority'], fieldNames: ['Priority'] })).toBe('These fields are hidden for this type: Priority.');
        expect(text({ reason: 'ITEM_CLOSED' })).toBe('server words');
        expect(result.current(new Error('x'), 'fallback')).toBe('fallback');
    });
});

describe("settings → a type's fields", () => {
    const affordances = (manage: boolean) => ({ manageWorkConfig: manage, createProject: manage, editProject: manage, archiveProject: manage, manageCustomFields: manage });
    beforeEach(() => {
        mockReads['/pm/work-item-types/ty-task/fields'] = {
            typeId: 'ty-task',
            fields: [
                { field: 'dueDate', requirement: 'REQUIRED', allowed: ['REQUIRED', 'OPTIONAL', 'HIDDEN'] },
                { field: 'answer', requirement: 'HIDDEN', allowed: ['OPTIONAL', 'HIDDEN'] },
            ],
        };
        mockReads['/pm/work-item-types?includeArchived=true'] = [{ id: 'ty-task', name: 'Task', archivedAt: null }];
    });

    it('offers a requirement per field to an admin, and the answer only Shown or Hidden', async () => {
        fetchMock.mockResolvedValue({ ok: true, status: 200, text: async () => JSON.stringify(mockReads['/pm/work-item-types/ty-task/fields']) });
        renderWith(<WorkItemTypeFieldsSettings typeId="ty-task" affordances={affordances(true)} />);
        expect(screen.getByRole('heading', { name: 'Task fields' })).toBeInTheDocument();
        await userEvent.click(el('pm-type-field-answer')!);
        expect(screen.queryByRole('option', { name: 'Required' })).toBeNull();
        await userEvent.click(await screen.findByRole('option', { name: 'Shown' }));
        await waitFor(() => expect(fetchMock).toHaveBeenCalled());
        const [url, init] = fetchMock.mock.calls[0]! as [string, RequestInit];
        expect(url).toBe('/api/t/acme/pm/work-item-types/ty-task/fields');
        expect(init.method).toBe('PUT');
        expect(sentBody()).toEqual({ field: 'answer', requirement: 'OPTIONAL' });
    });

    it('shows the requirements as text to anyone else', () => {
        renderWith(<WorkItemTypeFieldsSettings typeId="ty-task" affordances={affordances(false)} />);
        expect(screen.getByText('Required')).toBeInTheDocument();
        expect(el('pm-type-field-dueDate')).toBeNull();
    });
});

describe('the field manager', () => {
    it("sets a field's rule for one type", async () => {
        mockReads[`${FIELDS_PATH}?includeArchived=true`] = [FIELD];
        mockReads[RULES_PATH] = [];
        mockReads['/pm/work-item-types?includeArchived=true'] = [
            { id: 'ty-task', name: 'Task', archivedAt: null },
            { id: 'ty-old', name: 'Old', archivedAt: '2026-01-01' },
        ];
        fetchMock.mockResolvedValue({ ok: true, status: 200, text: async () => '[]' });
        renderWith(<CustomFieldsManager open onOpenChange={jest.fn()} projectId="p-web" projectName="Website" />);
        await userEvent.click(screen.getByRole('button', { name: 'Zone per type' }));
        expect(el('pm-cf-rule-f-zone-ty-old')).toBeNull();
        await userEvent.click(el('pm-cf-rule-f-zone-ty-task')!);
        await userEvent.click(await screen.findByRole('option', { name: 'Hidden' }));
        await waitFor(() => expect(fetchMock).toHaveBeenCalled());
        expect((fetchMock.mock.calls[0]! as [string])[0]).toBe('/api/t/acme/pm/projects/p-web/type-fields');
        expect(sentBody()).toEqual({ typeId: 'ty-task', customFieldId: 'f-zone', requirement: 'HIDDEN' });
    });
});

describe('the intake accept', () => {
    it('offers what the chosen type requires, leaves out what it hides, and words the refusal', async () => {
        const request = { id: 'r-1', projectId: 'p-web', title: 'Crash on save', version: 3 } as unknown as IntakeRequestDetail;
        fetchMock.mockResolvedValue({
            ok: false,
            status: 400,
            url: 'http://localhost/api/t/acme/pm/intake/requests/r-1/accept',
            json: async () => ({ error: { code: 'BAD_REQUEST', message: 'server words', details: { reason: 'FIELD_SET_UNMET', fields: ['dueDate'], fieldNames: ['Due date'] } } }),
        });
        renderWith(<IntakeDialog kind="accept" request={request} open onOpenChange={jest.fn()} onDone={jest.fn()} openRequests={[]} mayBlockSender={false} />);
        const dialog = await screen.findByRole('dialog', { name: 'Accept the request' });
        expect(el('pm-intake-accept-priority')).toBeNull();
        expect(el('pm-intake-accept-due')).not.toBeNull();
        expect(el('pm-intake-accept-waiting-on')).toBeNull();
        await userEvent.click(within(dialog).getByRole('button', { name: 'Accept' }));
        expect(await within(dialog).findByText('This work item needs these fields: Due date.')).toBeInTheDocument();
        expect(sentBody()).toEqual({ typeId: 'ty-task', stateId: 's-todo' });
    });
});
