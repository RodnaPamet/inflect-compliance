/**
 * The PM module's Intake page (Islestone module A8d), rendered: the requests
 * of a view with the first one selected and shown (its text, its answers, its
 * decision); the triage actions the server offers, each sending the version
 * read; the accept, decline and snooze dialogs' bodies; an emailed request's
 * sender check, follow-ups and files not kept, and "Block this sender" for a
 * person who may manage intake (A9c); and no action for a reader the server
 * says may not triage. Queries by role and label; jest-axe
 * on the page.
 */
import userEvent from '@testing-library/user-event';
import * as React from 'react';
import { render, screen, waitFor, within } from '@testing-library/react';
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
/** The query of the address, which the page reads its request from. */
let mockQuery = '';
const mockReaders = new Set<() => void>();
const mockReplace = jest.fn((href: string) => {
    mockQuery = href.split('?')[1] ?? '';
    mockReaders.forEach((read) => read());
});
jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: jest.fn(), replace: mockReplace, refresh: mockRefresh, back: jest.fn(), forward: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/admin/pm/teams',
    useSearchParams: () => {
        const { useMemo, useSyncExternalStore } = jest.requireActual('react') as typeof React;
        const query = useSyncExternalStore((read) => (mockReaders.add(read), () => mockReaders.delete(read)), () => mockQuery);
        return useMemo(() => new URLSearchParams(query), [query]);
    },
}));
let mockPhone = false;
jest.mock('@inflect/ui/components/ui/hooks/use-is-below-md', () => ({ useIsBelowMd: () => mockPhone }));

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

import { IntakeView } from '@/components/pm/intake/IntakeView';
import { WorkConfigProvider } from '@/components/pm/work-items/data/use-work-config';
import { toYMD } from '@/components/ui/date-picker/date-utils';
import { ApiClientError } from '@/lib/api-client';
import type { IntakeAffordances, IntakeRequestDetail, IntakeRequestRow } from '@/lib/pm/intake/types';
import type { WorkItemAffordances, WorkItemViewConfig } from '@/lib/pm/work-items/types';

const CONFIG: WorkItemViewConfig = {
    projects: [
        { id: 'p-1', teamId: 't-core', name: 'Islands', keyPrefix: 'ISL', archived: false },
        { id: 'p-2', teamId: 't-core', name: 'Harbour', keyPrefix: 'HAR', archived: false, isPrivate: true },
    ],
    teams: [{ id: 't-core', name: 'Core' }],
    states: [
        { id: 's-backlog', teamId: 't-core', name: 'Backlog', category: 'BACKLOG', isDefault: false },
        { id: 's-todo', teamId: 't-core', name: 'Todo', category: 'UNSTARTED', isDefault: true },
    ],
    types: [{ id: 'ty-task', name: 'Task', icon: null, color: null }],
    labels: [],
    customFields: [],
    cycles: [],
    milestones: [],
    fieldSetEntries: [],
};
const ITEMS: WorkItemAffordances = { create: true, edit: true, assign: true, comment: true, delete: true, manageCustomFields: true };
const TRIAGE: IntakeAffordances = { view: true, triage: true, createItems: true, manage: false };
const READ: IntakeAffordances = { view: true, triage: false, createItems: false, manage: false };

const row = (id: string, title: string, extra: Partial<IntakeRequestRow> = {}): IntakeRequestRow => ({
    id,
    projectId: 'p-1',
    channel: 'INTERNAL_FORM',
    formId: 'form-1',
    formName: 'Bug report',
    status: 'PENDING',
    title,
    requesterUserId: 'u-ana',
    snoozedUntil: null,
    decidedAt: null,
    declineReason: null,
    workItemId: null,
    mergedIntoWorkItemId: null,
    mergedIntoRequestId: null,
    version: 3,
    createdAt: '2026-12-18T09:00:00.000Z',
    ...extra,
});
const detail = (r: IntakeRequestRow, extra: Partial<IntakeRequestDetail> = {}): IntakeRequestDetail => ({
    ...r,
    body: 'It crashes when I save.',
    answers: [{ fieldId: 'f1', label: 'Browser', kind: 'SHORT_TEXT', value: 'Firefox' }],
    snoozedByUserId: null,
    decidedByUserId: null,
    declineExplanation: null,
    internalRemark: null,
    workItemKey: null,
    mergedIntoWorkItemKey: null,
    mergedRequestCount: 0,
    requesterName: null,
    requesterEmail: null,
    requesterUpdates: 'NONE',
    senderCheck: null,
    attachmentsDropped: 0,
    followUps: [],
    senderBlockable: false,
    ...extra,
});
const CRASH = row('r-1', 'Crash on save');
const DARK = row('r-2', 'A dark mode');

function renderPage(ui: React.ReactElement) {
    return render(
        <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
            <WorkConfigProvider config={CONFIG} affordances={ITEMS}>
                <main>{ui}</main>
            </WorkConfigProvider>
        </SWRConfig>,
    );
}

function reads(first: IntakeRequestDetail = detail(CRASH)) {
    Object.assign(mockReads, {
        '/pm/intake/requests?view=new&limit=100': { items: [CRASH, DARK], pageInfo: { hasNextPage: false } },
        '/pm/intake/requests/r-1': first,
        '/pm/members': [{ id: 'u-ana', name: 'Ana', email: 'ana@example.com' }],
    });
}

beforeEach(() => {
    for (const k of Object.keys(mockReads)) delete mockReads[k];
    mockSend.mockReset();
    mockToasts.length = 0;
    mockQuery = '';
    mockPhone = false;
});

describe('Intake', () => {
    it('lists the new requests and shows the first, with no axe violations', async () => {
        reads();
        const { container } = renderPage(<IntakeView title="Intake" affordances={TRIAGE} />);
        const list = await screen.findByTestId('pm-intake-list');
        expect(within(list).getByRole('button', { name: /Crash on save/ })).toHaveAttribute('aria-current', 'true');
        expect(within(list).getByRole('button', { name: /A dark mode/ })).toBeInTheDocument();
        const shown = await screen.findByRole('article', { name: 'Crash on save' });
        expect(within(shown).getByText('It crashes when I save.')).toBeInTheDocument();
        expect(within(shown).getByText('Firefox')).toBeInTheDocument();
        expect(await within(shown).findByText('Ana')).toBeInTheDocument();
        expect(within(shown).getByText('Islands (ISL)')).toBeInTheDocument();
        expect(screen.getByRole('link', { name: 'Forms' })).toHaveAttribute('href', '/t/acme/pm/forms');
        expect(await axe(container)).toHaveNoViolations();
    });

    it.each([
        ['on a phone goes to the request that was chosen, which stands below the list', true],
        ['beside the list moves nothing: the request is in sight', false],
    ])('%s', async (_name, phone) => {
        mockPhone = phone;
        reads();
        mockReads['/pm/intake/requests/r-2'] = detail(DARK);
        const scrolled: string[] = [];
        const scroll = jest.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(function (this: Element) {
            scrolled.push(this.textContent ?? '');
        });
        renderPage(<IntakeView title="Intake" affordances={TRIAGE} />);
        const title = (name: string) => screen.findByRole('heading', { name });
        await title('Crash on save');
        // Opened by itself, the first one takes nobody anywhere.
        expect(scrolled).toEqual([]);
        await userEvent.click(within(screen.getByTestId('pm-intake-list')).getByRole('button', { name: /A dark mode/ }));
        const dark = await title('A dark mode');
        if (phone) await waitFor(() => expect(dark).toHaveFocus());
        else expect(dark).not.toHaveFocus();
        // The one that is shown already is gone to again.
        await userEvent.click(within(screen.getByTestId('pm-intake-list')).getByRole('button', { name: /A dark mode/ }));
        expect(scrolled).toEqual(phone ? ['A dark mode', 'A dark mode'] : []);
        if (phone) expect(dark).toHaveFocus();
        scroll.mockRestore();
    });

    it('names a public request\'s requester as they gave themselves, with their address and whether they get updates', async () => {
        const PUBLIC: Partial<IntakeRequestRow> = { channel: 'PUBLIC_FORM', requesterUserId: null };
        reads(detail(row('r-1', 'Crash on save', PUBLIC), { requesterName: 'Ada Lovelace', requesterEmail: 'ada@example.com', requesterUpdates: 'ASKED' }));
        const { unmount } = renderPage(<IntakeView title="Intake" affordances={TRIAGE} />);
        let shown = await screen.findByRole('article', { name: 'Crash on save' });
        expect(within(shown).getByText('Ada Lovelace')).toBeInTheDocument();
        expect(within(shown).getByText('ada@example.com')).toBeInTheDocument();
        expect(within(shown).getByText('Asked for; the address is not confirmed yet')).toBeInTheDocument();
        unmount();

        // Somebody who gave neither is said to be from outside, not unknown.
        reads(detail(row('r-1', 'Crash on save', PUBLIC)));
        renderPage(<IntakeView title="Intake" affordances={TRIAGE} />);
        shown = await screen.findByRole('article', { name: 'Crash on save' });
        expect(within(shown).getByText('Someone outside the workspace')).toBeInTheDocument();
        expect(within(shown).getByText('Not asked for')).toBeInTheDocument();
        expect(within(shown).queryByText('Email address')).toBeNull();
    });

    it('accepts a request on its version, into the default open status', async () => {
        reads();
        mockSend.mockResolvedValue(detail(CRASH, { status: 'ACCEPTED', workItemId: 'w-1', workItemKey: 'ISL-7' }));
        renderPage(<IntakeView title="Intake" affordances={TRIAGE} />);
        const triage = await screen.findByRole('group', { name: 'Triage' });
        await userEvent.click(within(triage).getByRole('button', { name: 'Accept' }));
        const dialog = await screen.findByRole('dialog', { name: 'Accept the request' });
        await userEvent.click(within(dialog).getByRole('button', { name: 'Accept' }));
        await waitFor(() =>
            expect(mockSend).toHaveBeenCalledWith('POST', '/api/t/acme/pm/intake/requests/r-1/accept', { typeId: 'ty-task', priority: 'NONE', stateId: 's-todo' }, { ifMatch: 3 }),
        );
        expect(mockToasts).toContainEqual({ kind: 'success', message: 'Request accepted.' });
    });

    it('names a private project so in the list to move to, and asks before a move changes who sees the request (8.4d)', async () => {
        reads();
        const sight = { reason: 'MOVE_CHANGES_WHO_SEES', losing: { count: 1, names: ['Ana'] }, gaining: 0, held: {} };
        mockSend.mockRejectedValueOnce(new ApiClientError('This move changes who can see it. Confirm it to go on.', 'CONFLICT', 409, sight));
        mockSend.mockResolvedValue(detail(row('r-1', 'Crash on save')));
        renderPage(<IntakeView title="Intake" affordances={TRIAGE} />);
        await userEvent.click(within(await screen.findByRole('group', { name: 'Triage' })).getByRole('button', { name: 'Move' }));
        const dialog = await screen.findByRole('dialog', { name: 'Move the request' });
        await userEvent.click(within(dialog).getByRole('combobox', { name: 'Project' }));
        await userEvent.click(await screen.findByRole('option', { name: 'Harbour (HAR, private)' }));
        await userEvent.click(within(dialog).getByRole('button', { name: 'Move' }));
        expect(await within(dialog).findByTestId('pm-move-sight')).toHaveTextContent(/will no longer see it.*: Ana$/);
        await userEvent.click(within(dialog).getByRole('button', { name: 'Move anyway' }));
        await waitFor(() => expect(mockSend.mock.calls.map((c) => c[2])).toEqual([{ projectId: 'p-2' }, { projectId: 'p-2', confirmWhoSees: true }]));
    });

    it('declines a request with its explanation and remark', async () => {
        reads();
        mockSend.mockResolvedValue(detail(CRASH, { status: 'DECLINED', declineReason: 'NOT_PLANNED' }));
        renderPage(<IntakeView title="Intake" affordances={TRIAGE} />);
        await userEvent.click(within(await screen.findByRole('group', { name: 'Triage' })).getByRole('button', { name: 'Decline' }));
        const dialog = await screen.findByRole('dialog', { name: 'Decline the request' });
        await userEvent.type(within(dialog).getByLabelText(/^Explanation for the requester/), 'Not this quarter.');
        await userEvent.type(within(dialog).getByLabelText(/^Internal remark/), 'Revisit in Q3.');
        await userEvent.click(within(dialog).getByRole('button', { name: 'Decline' }));
        await waitFor(() =>
            expect(mockSend).toHaveBeenCalledWith(
                'POST',
                '/api/t/acme/pm/intake/requests/r-1/decline',
                { reason: 'NOT_PLANNED', explanation: 'Not this quarter.', remark: 'Revisit in Q3.' },
                { ifMatch: 3 },
            ),
        );
    });

    it("shows an emailed request's sender, its check, its follow-ups and the files not kept, with no axe violations", async () => {
        const EMAIL: Partial<IntakeRequestRow> = { channel: 'EMAIL', requesterUserId: null, formId: null, formName: null };
        reads(
            detail(row('r-1', 'Crash on save', EMAIL), {
                answers: [],
                requesterName: 'Ada Lovelace',
                requesterEmail: 'ada@example.com',
                requesterUpdates: 'CONFIRMED',
                senderCheck: 'VERIFIED',
                attachmentsDropped: 2,
                followUps: [{ id: 'fu-1', body: 'It happens on every page.', attachmentsDropped: 0, createdAt: '2026-12-18T10:30:00.000Z' }],
                senderBlockable: true,
            }),
        );
        const { container, unmount } = renderPage(<IntakeView title="Intake" affordances={TRIAGE} />);
        const shown = await screen.findByRole('article', { name: 'Crash on save' });
        expect(within(shown).getByText('Email')).toBeInTheDocument();
        expect(within(shown).getByText('ada@example.com')).toBeInTheDocument();
        expect(within(shown).getByText('Verified: the sender’s domain vouched for it')).toBeInTheDocument();
        expect(within(shown).getByText(/attachments were not kept/)).toBeInTheDocument();
        const followUps = within(shown).getByRole('region', { name: /follow-up/ });
        expect(within(followUps).getByText('It happens on every page.')).toBeInTheDocument();
        expect(await axe(container)).toHaveNoViolations();
        unmount();

        // An email whose sender could not be read is from outside, not unknown.
        reads(detail(row('r-1', 'Crash on save', EMAIL), { answers: [], senderCheck: 'NONE' }));
        renderPage(<IntakeView title="Intake" affordances={TRIAGE} />);
        const other = await screen.findByRole('article', { name: 'Crash on save' });
        expect(within(other).getByText('Someone outside the workspace')).toBeInTheDocument();
        expect(within(other).getByText('Not checked: the sender could not be verified')).toBeInTheDocument();
        expect(within(other).queryByRole('region', { name: /follow-up/ })).toBeNull();
    });

    it('offers to block the sender with a spam decline only, to a person who may manage intake, when there is an address', async () => {
        const EMAILED = detail(row('r-1', 'Crash on save', { channel: 'EMAIL', requesterUserId: null }), { senderCheck: 'NONE', senderBlockable: true });
        const openDecline = async (request: IntakeRequestDetail, affordances: IntakeAffordances) => {
            reads(request);
            const page = renderPage(<IntakeView title="Intake" affordances={affordances} />);
            await userEvent.click(within(await screen.findByRole('group', { name: 'Triage' })).getByRole('button', { name: 'Decline' }));
            return { page, dialog: await screen.findByRole('dialog', { name: 'Decline the request' }) };
        };
        const chooseSpam = async (dialog: HTMLElement) => {
            await userEvent.click(within(dialog).getByRole('combobox', { name: 'Reason' }));
            await userEvent.click(await screen.findByRole('option', { name: 'Spam' }));
        };
        const MANAGE: IntakeAffordances = { ...TRIAGE, manage: true };

        // Neither to a person who may only triage, nor for a colleague's request, which has no address.
        for (const [request, affordances] of [[EMAILED, TRIAGE], [detail(CRASH), MANAGE]] as const) {
            const { page, dialog } = await openDecline(request, affordances);
            await chooseSpam(dialog);
            expect(within(dialog).queryByRole('checkbox', { name: 'Block this sender' })).toBeNull();
            page.unmount();
        }

        mockSend.mockResolvedValue(detail(CRASH, { status: 'DECLINED', declineReason: 'SPAM' }));
        const { dialog } = await openDecline(EMAILED, MANAGE);
        expect(within(dialog).queryByRole('checkbox', { name: 'Block this sender' })).toBeNull();
        await chooseSpam(dialog);
        const block = within(dialog).getByRole('checkbox', { name: 'Block this sender' });
        expect(block).not.toBeChecked();
        await userEvent.click(block);
        await userEvent.click(within(dialog).getByRole('button', { name: 'Decline' }));
        await waitFor(() =>
            expect(mockSend).toHaveBeenCalledWith(
                'POST',
                '/api/t/acme/pm/intake/requests/r-1/decline',
                { reason: 'SPAM', explanation: null, remark: null, blockSender: true },
                { ifMatch: 3 },
            ),
        );
    });

    it('snoozes a request until tomorrow by default', async () => {
        reads();
        mockSend.mockResolvedValue(detail(CRASH, { status: 'SNOOZED' }));
        renderPage(<IntakeView title="Intake" affordances={TRIAGE} />);
        await userEvent.click(within(await screen.findByRole('group', { name: 'Triage' })).getByRole('button', { name: 'Snooze' }));
        const dialog = await screen.findByRole('dialog', { name: 'Snooze the request' });
        await userEvent.click(within(dialog).getByRole('button', { name: 'Snooze' }));
        const tomorrow = new Date();
        tomorrow.setDate(tomorrow.getDate() + 1);
        await waitFor(() => expect(mockSend).toHaveBeenCalledWith('POST', '/api/t/acme/pm/intake/requests/r-1/snooze', { until: toYMD(tomorrow) }, { ifMatch: 3 }));
    });

    it('shows a declined request with its reason and offers to reopen it', async () => {
        reads(detail(row('r-1', 'Crash on save', { status: 'DECLINED', declineReason: 'OUT_OF_SCOPE', version: 5 }), { declineExplanation: 'Not ours.' }));
        mockSend.mockResolvedValue(detail(CRASH));
        renderPage(<IntakeView title="Intake" affordances={TRIAGE} />);
        const shown = await screen.findByRole('article', { name: 'Crash on save' });
        expect(within(shown).getByText('Declined: Out of scope.')).toBeInTheDocument();
        expect(within(shown).getByText('Not ours.')).toBeInTheDocument();
        expect(within(shown).queryByRole('button', { name: 'Accept' })).toBeNull();
        await userEvent.click(within(shown).getByRole('button', { name: 'Reopen' }));
        expect(mockSend).toHaveBeenCalledWith('POST', '/api/t/acme/pm/intake/requests/r-1/reopen', undefined, { ifMatch: 5 });
    });

    it('offers no triage to a reader the server says may not triage', async () => {
        reads();
        renderPage(<IntakeView title="Intake" affordances={READ} />);
        await screen.findByRole('article', { name: 'Crash on save' });
        expect(screen.queryByRole('group', { name: 'Triage' })).toBeNull();
    });
});
