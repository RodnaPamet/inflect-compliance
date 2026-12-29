/**
 * The PM module's settings → Intake (Islestone module A8b), rendered: each
 * project's intake switch, notify list and forms, offering exactly the writes
 * the server's `intakeAffordances` hands it; the form builder's create and
 * edit (the edit sends the form's version in `If-Match`), its refusal kept in
 * the dialog, its preview; the project's email address (on, copied, replaced
 * after a confirmation) and the blocked senders (A9c); and the renderer
 * refusing a missing answer before anything is sent. Queries by role and label; jest-axe on the page. The
 * server page's gate is held by `tests/unit/admin-server-page-gate-render.test.ts`.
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
import { IntakeFormRenderer } from '@/components/pm/intake/IntakeFormRenderer';
import { IntakeSettings } from '@/components/pm/settings/IntakeSettings';
import type { IntakeFormDefinition } from '@/lib/pm/intake/form-definition';
import { __resetPendingUndoToastsForTest } from '@/components/ui/hooks/use-toast-with-undo';
import type { IntakeAffordances, IntakeBlockedSenderView, IntakeFormData, ProjectIntakeSettings } from '@/lib/pm/intake/types';
import type { RecipientListData } from '@/lib/pm/recipient-lists/types';

const MANAGE: IntakeAffordances = { view: true, triage: true, createItems: true, manage: true };
const READ_ONLY: IntakeAffordances = { view: true, triage: false, createItems: false, manage: false };

const PROJECTS: ProjectIntakeSettings[] = [
    { projectId: 'p-1', projectName: 'Islands', keyPrefix: 'ISL', enabled: true, notifyUserIds: ['u-ana'], recipientListId: null, pendingCount: 2, emailEnabled: false, emailAddress: null },
    { projectId: 'p-2', projectName: 'Harbour', keyPrefix: 'HAR', enabled: false, notifyUserIds: [], recipientListId: null, pendingCount: 0, emailEnabled: false, emailAddress: null },
];
const DEFINITION: IntakeFormDefinition = {
    requester: { name: 'OFF', email: 'OFF' },
    intro: 'Tell us what broke.',
    confirmation: '',
    fields: [{ id: 'f1', kind: 'SHORT_TEXT', label: 'Browser', required: true, customFieldId: null }],
};
const FORM: IntakeFormData = {
    id: 'form-1',
    projectId: 'p-1',
    name: 'Bug report',
    access: 'MEMBERS',
    publicId: null,
    published: true,
    archived: false,
    definitionVersion: 1,
    version: 4,
    updatedAt: '2026-12-01T00:00:00.000Z',
    definition: DEFINITION,
};
const DRAFT: IntakeFormData = { ...FORM, id: 'form-2', name: 'Ideas', published: false, version: 1, definition: { ...DEFINITION, fields: [] } };

function renderPage(ui: React.ReactElement) {
    return render(
        <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
            <main>{ui}</main>
        </SWRConfig>,
    );
}

function readsFor(forms: IntakeFormData[] = [FORM, DRAFT]) {
    Object.assign(mockReads, {
        '/pm/intake/projects': PROJECTS,
        '/pm/intake/forms?includeArchived=1': forms,
        '/pm/members': [{ id: 'u-ana', name: 'Ana', email: 'ana@example.com' }],
        '/pm/projects/p-1/custom-fields': [{ id: 'cf-env', name: 'Environment', type: 'TEXT' }],
        '/pm/intake/blocked-senders': [],
        '/pm/recipient-lists?usable=1': [LIST('l-ws', 'Leads', null), LIST('l-own', 'Desk', 'p-1'), LIST('l-other', 'Harbour desk', 'p-2')],
    });
}
const LIST = (id: string, name: string, projectId: string | null): RecipientListData => ({ id, projectId, name, description: null, archived: false, memberUserIds: [], createdAt: '2027-01-04T09:00:00.000Z', updatedAt: '2027-01-04T09:00:00.000Z' });

/** Close the undo toast's window: the DELETE is sent from inside it. */
async function closeUndoWindow() {
    await act(async () => {
        await jest.advanceTimersByTimeAsync(6000);
    });
}

beforeEach(() => {
    for (const k of Object.keys(mockReads)) delete mockReads[k];
    mockSend.mockReset();
    mockToasts.length = 0;
    __resetPendingUndoToastsForTest();
});

afterEach(() => {
    jest.useRealTimers();
});

describe('settings → Intake', () => {
    it("lists each project's intake and forms, with no axe violations", async () => {
        readsFor();
        const { container } = renderPage(<IntakeSettings affordances={MANAGE} />);
        const islands = await screen.findByRole('region', { name: 'Islands (ISL)' });
        expect(within(islands).getByRole('switch', { name: 'Islands takes requests' })).toBeChecked();
        expect(within(islands).getByRole('link', { name: 'Open intake (2 new)' })).toHaveAttribute('href', '/t/acme/pm/projects/ISL/intake');
        // A published members' form links to its page; a draft does not.
        expect(await within(islands).findByRole('link', { name: 'Bug report' })).toHaveAttribute('href', '/t/acme/pm/forms/form-1');
        expect(within(islands).getByText('Ideas')).toBeInTheDocument();
        expect(within(islands).queryByRole('link', { name: 'Ideas' })).toBeNull();
        // A project that takes no requests shows only its switch.
        const harbour = screen.getByRole('region', { name: 'Harbour (HAR)' });
        expect(within(harbour).getByRole('switch', { name: 'Harbour takes requests' })).not.toBeChecked();
        expect(within(harbour).queryByRole('button', { name: 'New form for Harbour' })).toBeNull();
        expect(await axe(container)).toHaveNoViolations();
    });

    it("turns a project's intake on with one PUT", async () => {
        readsFor();
        mockSend.mockResolvedValue({});
        renderPage(<IntakeSettings affordances={MANAGE} />);
        await userEvent.click(await screen.findByRole('switch', { name: 'Harbour takes requests' }));
        await waitFor(() => expect(mockSend).toHaveBeenCalledWith('PUT', '/api/t/acme/pm/projects/p-2/intake', { enabled: true }, {}));
        expect(mockToasts).toContainEqual({ kind: 'success', message: 'Saved the intake of Harbour.' });
    });

    it("names one recipient list beside the notify list: the workspace's or the project's, never another project's (A12g2)", async () => {
        readsFor();
        mockSend.mockResolvedValue({});
        renderPage(<IntakeSettings affordances={MANAGE} />);
        const picker = await screen.findByRole('combobox', { name: 'Recipient list for Islands' });
        expect(picker).toHaveTextContent('No recipient list');
        await userEvent.click(picker);
        expect(await screen.findByRole('option', { name: 'Leads (workspace)' })).toBeInTheDocument();
        expect(screen.queryByRole('option', { name: 'Harbour desk' })).toBeNull();
        await userEvent.click(screen.getByRole('option', { name: 'Desk' }));
        await waitFor(() => expect(mockSend).toHaveBeenCalledWith('PUT', '/api/t/acme/pm/projects/p-1/intake', { enabled: true, recipientListId: 'l-own' }, {}));
    });

    it('keeps whoever is on the notify list and may not be chosen any more, marked, when somebody is added (8.1d)', async () => {
        readsFor();
        mockReads['/pm/intake/projects'] = PROJECTS.map((p) => (p.projectId === 'p-1' ? { ...p, notifyUserIds: ['u-ana', 'u-late', 'u-gone'] } : p));
        const offeredHere = [{ id: 'u-ana', name: 'Ana', email: 'ana@example.com' }, { id: 'u-bob', name: 'Bob', email: 'bob@example.com' }];
        mockReads['/pm/members?projectId=p-1'] = offeredHere;
        mockReads['/pm/members'] = [
            ...offeredHere,
            { id: 'u-late', name: 'Late', email: 'late@example.com', away: 'NO_SEAT' },
            { id: 'u-gone', name: 'Gone', email: '', away: 'DEACTIVATED' },
        ];
        mockSend.mockResolvedValue({});
        renderPage(<IntakeSettings affordances={MANAGE} />);
        const islands = await screen.findByRole('region', { name: 'Islands (ISL)' });
        await userEvent.click(await within(islands).findByRole('combobox', { name: 'Notify list of Islands' }));
        const offered = (await screen.findAllByRole('option')).map((o) => o.textContent);
        expect(offered).toEqual(expect.arrayContaining(['Late (no seat)', 'Gone (deactivated)']));
        await userEvent.click(screen.getByRole('option', { name: 'Bob' }));
        await waitFor(() => expect(mockSend).toHaveBeenCalled());
        expect([...(mockSend.mock.calls[0] as [string, string, { notifyUserIds: string[] }])[2].notifyUserIds].sort()).toEqual(['u-ana', 'u-bob', 'u-gone', 'u-late']);
    });

    it('publishes, unpublishes and archives a form on its version', async () => {
        readsFor();
        mockSend.mockResolvedValue({});
        renderPage(<IntakeSettings affordances={MANAGE} />);
        await userEvent.click(await screen.findByRole('button', { name: 'Unpublish Bug report' }));
        expect(mockSend).toHaveBeenCalledWith('PATCH', '/api/t/acme/pm/intake/forms/form-1', { published: false }, { ifMatch: 4 });
        await userEvent.click(screen.getByRole('button', { name: 'Publish Ideas' }));
        expect(mockSend).toHaveBeenCalledWith('PATCH', '/api/t/acme/pm/intake/forms/form-2', { published: true }, { ifMatch: 1 });
        await userEvent.click(screen.getByRole('button', { name: 'Archive Ideas' }));
        expect(mockSend).toHaveBeenCalledWith('PATCH', '/api/t/acme/pm/intake/forms/form-2', { archived: true }, { ifMatch: 1 });
    });

    it('creates a form with its fields through the builder', async () => {
        readsFor([]);
        mockSend.mockResolvedValue({});
        renderPage(<IntakeSettings affordances={MANAGE} />);
        await userEvent.click(await screen.findByRole('button', { name: 'New form for Islands' }));
        const dialog = await screen.findByRole('dialog', { name: 'New form' });
        await userEvent.type(within(dialog).getByLabelText(/^Name/), 'Access request');
        await userEvent.click(within(dialog).getByRole('button', { name: 'Add a field' }));
        await userEvent.type(within(dialog).getByLabelText(/^Label/), 'Team');
        await userEvent.click(within(dialog).getByRole('checkbox', { name: 'Required' }));
        await userEvent.click(within(dialog).getByRole('button', { name: 'Create form' }));
        await waitFor(() =>
            expect(mockSend).toHaveBeenCalledWith(
                'POST',
                '/api/t/acme/pm/intake/forms',
                {
                    projectId: 'p-1',
                    name: 'Access request',
                    published: true,
                    definition: {
                        requester: { name: 'OFF', email: 'OFF' },
                        intro: '',
                        confirmation: '',
                        fields: [{ id: 'f1', kind: 'SHORT_TEXT', label: 'Team', required: true, customFieldId: null }],
                    },
                },
                {},
            ),
        );
    });

    it("edits a form on its version and keeps the person's work when the server refuses", async () => {
        readsFor();
        mockSend.mockRejectedValue(new ApiClientError('Request failed with status 409', 'CONFLICT', 409, undefined, undefined, 'Another form of this project is called that.'));
        renderPage(<IntakeSettings affordances={MANAGE} />);
        await userEvent.click(await screen.findByRole('button', { name: 'Edit Bug report' }));
        const dialog = await screen.findByRole('dialog', { name: 'Edit Bug report' });
        const name = within(dialog).getByLabelText(/^Name/);
        await userEvent.clear(name);
        await userEvent.type(name, 'Ideas');
        await userEvent.click(within(dialog).getByRole('button', { name: 'Save form' }));
        expect(await within(dialog).findByText('Another form of this project is called that.')).toBeInTheDocument();
        expect(name).toHaveValue('Ideas');
        expect(mockSend).toHaveBeenCalledWith('PATCH', '/api/t/acme/pm/intake/forms/form-1', expect.objectContaining({ name: 'Ideas', published: true }), { ifMatch: 4 });
    });

    it('previews a form as its page renders it', async () => {
        readsFor();
        renderPage(<IntakeSettings affordances={MANAGE} />);
        await userEvent.click(await screen.findByRole('button', { name: 'Edit Bug report' }));
        const dialog = await screen.findByRole('dialog', { name: 'Edit Bug report' });
        await userEvent.click(within(dialog).getByRole('button', { name: 'Preview' }));
        const preview = within(dialog).getByRole('region', { name: 'Preview of the form' });
        expect(within(preview).getByText('Tell us what broke.')).toBeInTheDocument();
        expect(within(preview).getByLabelText(/^Browser/)).toBeInTheDocument();
        // A preview sends nothing.
        expect(within(preview).queryByRole('button', { name: 'Send request' })).toBeNull();
    });

    it('offers public access only while public forms are open, and saves the requester rules', async () => {
        readsFor([]);
        mockSend.mockResolvedValue({});
        const { unmount } = renderPage(<IntakeSettings affordances={MANAGE} />);
        await userEvent.click(await screen.findByRole('button', { name: 'New form for Islands' }));
        expect(within(await screen.findByRole('dialog', { name: 'New form' })).queryByRole('combobox', { name: 'Who can send requests' })).toBeNull();
        unmount();

        renderPage(<IntakeSettings affordances={MANAGE} publicForms />);
        await userEvent.click(await screen.findByRole('button', { name: 'New form for Islands' }));
        const dialog = await screen.findByRole('dialog', { name: 'New form' });
        await userEvent.type(within(dialog).getByLabelText(/^Name/), 'Outside');
        expect(within(dialog).queryByRole('combobox', { name: 'Ask for their name' })).toBeNull();
        await userEvent.click(within(dialog).getByRole('combobox', { name: 'Who can send requests' }));
        await userEvent.click(await screen.findByRole('option', { name: 'Anyone with the link' }));
        await userEvent.click(within(dialog).getByRole('combobox', { name: 'Ask for their email address' }));
        await userEvent.click(await screen.findByRole('option', { name: 'Required' }));
        // The preview is the public page's own form.
        await userEvent.click(within(dialog).getByRole('button', { name: 'Preview' }));
        const preview = within(dialog).getByRole('region', { name: 'Preview of the form' });
        expect(within(preview).getByLabelText(/^Your email address/)).toBeInTheDocument();
        expect(within(preview).queryByLabelText('Leave this field empty')).toBeNull();
        await userEvent.click(within(dialog).getByRole('button', { name: 'Create form' }));
        await waitFor(() =>
            expect(mockSend).toHaveBeenCalledWith(
                'POST',
                '/api/t/acme/pm/intake/forms',
                expect.objectContaining({ name: 'Outside', access: 'PUBLIC', definition: expect.objectContaining({ requester: { name: 'OFF', email: 'REQUIRED' } }) }),
                {},
            ),
        );
    });

    it("offers a published public form's link while public forms are open, and lets it go back to members when they close", async () => {
        const PUBLIC: IntakeFormData = { ...FORM, id: 'form-3', name: 'Outside', access: 'PUBLIC', publicId: 'AbCdEfGhIjKlMnOpQrStUv' };
        readsFor([FORM, PUBLIC, { ...PUBLIC, id: 'form-4', name: 'Hidden', published: false }]);
        mockSend.mockResolvedValue({});
        const writeText = jest.fn().mockResolvedValue(undefined);
        const user = userEvent.setup();
        Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
        const { unmount } = renderPage(<IntakeSettings affordances={MANAGE} publicForms />);
        await user.click(await screen.findByRole('button', { name: 'Copy the link to Outside' }));
        expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/pm-forms/AbCdEfGhIjKlMnOpQrStUv`);
        expect(screen.queryByRole('button', { name: 'Copy the link to Bug report' })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Copy the link to Hidden' })).toBeNull();
        // The members' page of a public form does not exist, so its name is no link.
        expect(screen.queryByRole('link', { name: 'Outside' })).toBeNull();
        unmount();

        renderPage(<IntakeSettings affordances={MANAGE} />);
        await user.click(await screen.findByRole('button', { name: 'Edit Outside' }));
        expect(screen.queryByRole('button', { name: 'Copy the link to Outside' })).toBeNull();
        const dialog = await screen.findByRole('dialog', { name: 'Edit Outside' });
        await user.click(within(dialog).getByRole('combobox', { name: 'Who can send requests' }));
        await user.click(await screen.findByRole('option', { name: 'Members of this workspace' }));
        await user.click(within(dialog).getByRole('button', { name: 'Save form' }));
        await waitFor(() => expect(mockSend).toHaveBeenCalledWith('PATCH', '/api/t/acme/pm/intake/forms/form-3', expect.objectContaining({ access: 'MEMBERS' }), { ifMatch: 4 }));
    });

    it("turns a project's email address on only while inbound email is open, and off at any time", async () => {
        readsFor();
        mockSend.mockResolvedValue({});
        const { unmount } = renderPage(<IntakeSettings affordances={MANAGE} />);
        expect(await screen.findByRole('switch', { name: 'Take requests by email for Islands' })).toBeDisabled();
        expect(screen.getByText('Inbound email is switched off on this deployment, so an address cannot be turned on.')).toBeInTheDocument();
        unmount();

        const open = renderPage(<IntakeSettings affordances={MANAGE} inboundEmail />);
        await userEvent.click(await screen.findByRole('switch', { name: 'Take requests by email for Islands' }));
        await waitFor(() => expect(mockSend).toHaveBeenCalledWith('PUT', '/api/t/acme/pm/projects/p-1/intake', { enabled: true, emailEnabled: true }, {}));
        open.unmount();

        // On, with the deployment closed since: it can still be turned off, and the page says it takes nothing.
        mockReads['/pm/intake/projects'] = [{ ...PROJECTS[0], emailEnabled: true, emailAddress: 'abcdefghjkmn@in.example.com' }];
        renderPage(<IntakeSettings affordances={MANAGE} />);
        const on = await screen.findByRole('switch', { name: 'Take requests by email for Islands' });
        expect(on).toBeChecked();
        expect(screen.getByText('Inbound email is switched off on this deployment, so this address takes nothing for now.')).toBeInTheDocument();
        await userEvent.click(on);
        await waitFor(() => expect(mockSend).toHaveBeenCalledWith('PUT', '/api/t/acme/pm/projects/p-1/intake', { enabled: true, emailEnabled: false }, {}));
    });

    it('copies the address, and replaces it only after a confirmation', async () => {
        readsFor();
        mockReads['/pm/intake/projects'] = [{ ...PROJECTS[0], emailEnabled: true, emailAddress: 'abcdefghjkmn@in.example.com' }];
        mockSend.mockResolvedValue({});
        const writeText = jest.fn().mockResolvedValue(undefined);
        const user = userEvent.setup();
        Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
        const { container } = renderPage(<IntakeSettings affordances={MANAGE} inboundEmail />);
        await user.click(await screen.findByRole('button', { name: 'Copy the email address of Islands' }));
        expect(writeText).toHaveBeenCalledWith('abcdefghjkmn@in.example.com');

        await user.click(screen.getByRole('button', { name: 'Generate a new address: Islands' }));
        const confirm = screen.getByRole('group', { name: 'Confirm a new address' });
        expect(within(confirm).getByText(/stops working at once/)).toBeInTheDocument();
        expect(await axe(container)).toHaveNoViolations();
        await user.click(within(confirm).getByRole('button', { name: 'Keep it' }));
        expect(mockSend).not.toHaveBeenCalled();
        await user.click(screen.getByRole('button', { name: 'Generate a new address: Islands' }));
        await user.click(screen.getByRole('button', { name: 'Replace the address' }));
        await waitFor(() => expect(mockSend).toHaveBeenCalledWith('POST', '/api/t/acme/pm/projects/p-1/intake/email-address', undefined, {}));
        expect(mockToasts).toContainEqual({ kind: 'success', message: 'Islands has a new email address.' });
    });

    describe('blocked senders', () => {
        const EVERYWHERE: IntakeBlockedSenderView = { id: 'b-1', projectId: null, createdByUserId: 'u-ana', createdAt: '2026-12-20T09:00:00.000Z' };
        const ON_ISLANDS: IntakeBlockedSenderView = { id: 'b-2', projectId: 'p-1', createdByUserId: 'u-gone', createdAt: '2026-12-21T09:00:00.000Z' };
        const section = () => screen.findByRole('region', { name: 'Blocked senders' });

        it('lists each block by where, when and by whom, never by its address, and blocks one on a project', async () => {
            readsFor();
            mockReads['/pm/intake/blocked-senders'] = [EVERYWHERE, ON_ISLANDS];
            mockSend.mockResolvedValue({});
            const { container } = renderPage(<IntakeSettings affordances={MANAGE} inboundEmail />);
            const blocked = await section();
            const rows = within(await within(blocked).findByRole('list', { name: 'Every block' })).getAllByRole('listitem');
            expect(rows).toHaveLength(2);
            await waitFor(() => expect(rows[0]).toHaveTextContent(/The whole workspace.*by Ana/));
            expect(rows[1]).toHaveTextContent(/Islands \(ISL\).*by a former member/);
            expect(await axe(container)).toHaveNoViolations();

            expect(within(blocked).getByRole('button', { name: 'Block' })).toBeDisabled();
            await userEvent.type(within(blocked).getByLabelText(/^Email address/), ' spam@example.com ');
            await userEvent.click(within(blocked).getByRole('combobox', { name: 'Block on' }));
            await userEvent.click(await screen.findByRole('option', { name: 'Harbour (HAR)' }));
            await userEvent.click(within(blocked).getByRole('button', { name: 'Block' }));
            await waitFor(() => expect(mockSend).toHaveBeenCalledWith('POST', '/api/t/acme/pm/intake/blocked-senders', { email: 'spam@example.com', projectId: 'p-2' }, {}));
            expect(within(blocked).getByLabelText(/^Email address/)).toHaveValue('');
        });

        it("finds an address's blocks by a POST, so the address is in no URL", async () => {
            readsFor();
            mockSend.mockResolvedValueOnce([]).mockResolvedValueOnce([ON_ISLANDS]);
            renderPage(<IntakeSettings affordances={MANAGE} inboundEmail />);
            const blocked = await section();
            expect(await within(blocked).findByText('No blocked senders yet')).toBeInTheDocument();
            await userEvent.type(within(blocked).getByLabelText(/^Email address/), 'ada@example.com');
            await userEvent.click(within(blocked).getByRole('button', { name: 'Find' }));
            expect(await within(blocked).findByText('ada@example.com is not blocked.')).toBeInTheDocument();
            await userEvent.click(within(blocked).getByRole('button', { name: 'Find' }));
            const found = await within(blocked).findByRole('list', { name: 'Blocks of the address you typed' });
            expect(within(found).getByText('Islands (ISL)')).toBeInTheDocument();
            expect(mockSend.mock.calls.map((c) => [c[0], c[1], c[2]])).toEqual(Array(2).fill(['POST', '/api/t/acme/pm/intake/blocked-senders/find', { email: 'ada@example.com' }]));
        });

        it('unblocks when the undo window closes, not before', async () => {
            readsFor();
            mockReads['/pm/intake/blocked-senders'] = [EVERYWHERE];
            mockSend.mockResolvedValue(undefined);
            jest.useFakeTimers();
            const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
            renderPage(<IntakeSettings affordances={MANAGE} inboundEmail />);
            const blocked = await section();
            await user.click(await within(blocked).findByRole('button', { name: 'Unblock: The whole workspace' }));
            await waitFor(() => expect(within(blocked).queryByRole('button', { name: 'Unblock: The whole workspace' })).toBeNull());
            expect(mockSend).not.toHaveBeenCalled();
            await closeUndoWindow();
            await waitFor(() => expect(mockSend).toHaveBeenCalledWith('DELETE', '/api/t/acme/pm/intake/blocked-senders/b-1', undefined));
        });

        it('keeps a block that is made again while its removal can still be undone', async () => {
            readsFor();
            mockReads['/pm/intake/blocked-senders'] = [EVERYWHERE];
            // The server has the row and answers with it.
            mockSend.mockResolvedValue(EVERYWHERE);
            jest.useFakeTimers();
            const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
            renderPage(<IntakeSettings affordances={MANAGE} inboundEmail />);
            const blocked = await section();
            await user.click(await within(blocked).findByRole('button', { name: 'Unblock: The whole workspace' }));
            fireEvent.change(within(blocked).getByLabelText(/^Email address/), { target: { value: 'spam@example.com' } });
            await user.click(within(blocked).getByRole('button', { name: 'Block' }));
            expect(await within(blocked).findByRole('button', { name: 'Unblock: The whole workspace' })).toBeInTheDocument();
            await closeUndoWindow();
            expect(mockSend.mock.calls.map((c) => c[0])).toEqual(['POST']);
        });
    });

    it('offers no write to a reader the server says may not manage', async () => {
        readsFor();
        renderPage(<IntakeSettings affordances={READ_ONLY} />);
        expect(screen.getByText('You can see these settings but not change them.')).toBeInTheDocument();
        // The projects are read under pm_intake.manage, so nothing is asked for.
        expect(screen.queryByRole('region', { name: 'Islands (ISL)' })).toBeNull();
        expect(screen.queryByRole('button', { name: /New form/ })).toBeNull();
    });
});

describe('the intake form', () => {
    it('refuses a missing answer at its own field and sends what the schema admits', async () => {
        const onSubmit = jest.fn().mockResolvedValue(null);
        renderPage(<IntakeFormRenderer definition={DEFINITION} formKey="form-1" onSubmit={onSubmit} />);
        const form = screen.getByRole('form', { name: 'Request form' });
        await userEvent.click(within(form).getByRole('button', { name: 'Send request' }));
        expect(onSubmit).not.toHaveBeenCalled();
        await userEvent.type(within(form).getByLabelText(/^Title/), 'Crash on save');
        await userEvent.type(within(form).getByLabelText(/^Browser/), 'Firefox');
        await userEvent.click(within(form).getByRole('button', { name: 'Send request' }));
        await waitFor(() => expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ title: 'Crash on save', answers: { f1: 'Firefox' } }), { website: '' }));
    });

    it("shows the server's refusal and keeps the answers", async () => {
        const onSubmit = jest.fn().mockResolvedValue('This form no longer takes requests.');
        renderPage(<IntakeFormRenderer definition={{ ...DEFINITION, fields: [] }} formKey="form-1" onSubmit={onSubmit} />);
        const form = screen.getByRole('form', { name: 'Request form' });
        await userEvent.type(within(form).getByLabelText(/^Title/), 'Crash on save');
        await userEvent.click(within(form).getByRole('button', { name: 'Send request' }));
        expect(await within(form).findByRole('alert')).toHaveTextContent('This form no longer takes requests.');
        expect(within(form).getByLabelText(/^Title/)).toHaveValue('Crash on save');
    });
});
