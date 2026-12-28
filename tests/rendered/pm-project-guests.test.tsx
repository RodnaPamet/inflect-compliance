/**
 * Letting a guest into a project, changing what they may do and showing them out
 * (Islestone module 8.4g), rendered in English and Bulgarian: the project's page about its
 * people, the four dialogs, and the workspace's settings of guests. jest-axe on each.
 */
import userEvent from '@testing-library/user-event';
import * as React from 'react';
import { render, screen, waitFor, within } from '@testing-library/react';
import { axe } from 'jest-axe';
import { SWRConfig } from 'swr';

let mockLocale: 'en' | 'bg' = 'en';
jest.mock('next-intl', () => jest.requireActual('../helpers/pm-intl-mock').pmIntlMock(() => mockLocale));
jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), back: jest.fn(), forward: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/pm/projects/ROOF/people',
    useSearchParams: () => new URLSearchParams(),
}));
const mockToast = Object.assign(jest.fn(), { success: jest.fn(), error: jest.fn() });
jest.mock('@/components/ui/hooks', () => ({ ...jest.requireActual('@/components/ui/hooks'), useToast: () => mockToast }));

import { ProjectGuests } from '@/components/pm/projects/guests/ProjectGuests';
import { GuestsSettings } from '@/components/pm/settings/GuestsSettings';
import { getPermissionsForRole } from '@/lib/permissions';
import type { GuestEnds, GuestSettingsData, ProjectGuestsData } from '@/lib/pm/guests/types';
import { TenantProvider } from '@/lib/tenant-context-provider';

const ROOF = { id: 'p-1', name: 'Roof' };
const GITA = { userId: 'u-gita', name: 'Gita', email: 'gita@example.com', level: 'READ' as const, firm: null, since: '2027-01-11T09:00:00.000Z', addedBy: 'Ana', isAway: false };
const NAMELESS = { userId: 'u-none', name: null, email: 'none@example.com', level: 'CONTRIBUTE' as const, firm: null, since: '2027-01-12T09:00:00.000Z', addedBy: null, isAway: true };
const WAITS = { inviteId: 'i-1', email: 'waits@example.com', level: 'COMMENT' as const, firm: null, expiresAt: '2027-02-01T09:00:00.000Z', opens: true };
const DEAD = { ...WAITS, inviteId: 'i-2', email: 'dead@example.com', opens: false };
const guests = (more: Partial<ProjectGuestsData> = {}): ProjectGuestsData => ({ projectId: 'p-1', on: true, guests: [GITA, NAMELESS], waiting: [WAITS, DEAD], canManage: true, levels: ['READ', 'COMMENT', 'CONTRIBUTE'], ...more });
const SETTINGS: GuestSettingsData = { guestsOn: true, levels: ['READ', 'COMMENT'], version: 3, mayChange: true, used: 2, max: 20 };

type Answer = { status: number; body: unknown };
type Call = { method: string; path: string; body: unknown; ifMatch: string | null };
function installFetch(answers: Record<string, Answer>): Call[] {
    const calls: Call[] = [];
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = String(input).replace(/^.*\/api\/t\/acme\/pm/, '');
        const method = init?.method ?? 'GET';
        calls.push({ method, path, body: init?.body ? JSON.parse(String(init.body)) : undefined, ifMatch: new Headers(init?.headers).get('if-match') });
        const { status, body } = answers[`${method} ${path}`] ?? { status: 500, body: { error: { message: `unexpected ${method} ${path}` } } };
        const text = JSON.stringify(body);
        return { ok: status < 400, status, url: path, headers: new Headers({ 'content-type': 'application/json' }), json: async () => JSON.parse(text), text: async () => text } as Response;
    }) as unknown as typeof fetch;
    return calls;
}
const ok = (body: unknown): Answer => ({ status: 200, body });
const refused = (status: number, message: string): Answer => ({ status, body: { error: { code: 'X', message } } });
const writes = (calls: Call[]) => calls.filter((c) => c.method !== 'GET').map((c) => [c.method, c.path, c.body]);
const LIST = '/projects/p-1/guests';

function show(ui: React.ReactElement) {
    return render(
        <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, shouldRetryOnError: false }}>
            <TenantProvider
                value={{
                    userId: 'u-ana', tenantId: 't-1', tenantSlug: 'acme', tenantName: 'Acme', role: 'ADMIN', membershipRole: 'ADMIN',
                    permissions: { canRead: true, canWrite: true, canAdmin: true, canAudit: false, canExport: true },
                    appPermissions: getPermissionsForRole('ADMIN'), modules: { processCanvas: false, pm: true },
                }}
            >
                <main>
                    <h1>Page</h1>
                    {ui}
                </main>
            </TenantProvider>
        </SWRConfig>,
    );
}
const page = (data: ProjectGuestsData, open = true) => show(<ProjectGuests project={ROOF} initial={data} open={open} />);
const press = (name: string | RegExp) => userEvent.click(screen.getByRole('button', { name }));
const names = () => screen.queryAllByRole('button').map((b) => b.getAttribute('aria-label') ?? b.textContent);

beforeEach(() => {
    mockLocale = 'en';
    mockToast.success.mockClear();
    mockToast.error.mockClear();
});

describe("the guests on the page of a project's people", () => {
    it('says who they are, what they may do, who waits, and what may be done about each', async () => {
        const data = guests();
        installFetch({ [`GET ${LIST}`]: ok(data) });
        const { container } = page(data);
        const [gita, nameless] = within(screen.getByRole('list', { name: 'Guests of this project' })).getAllByRole('listitem');
        expect(gita).toHaveTextContent(/GitaCan readgita@example\.comIn the project since .+, let in by Ana/);
        expect(nameless).toHaveTextContent(/none@example\.comCan contributeDeactivatedIn the project since .+Sees nothing\. To let them in again/);
        const [waits, dead] = within(screen.getByRole('list', { name: 'Invitations nobody has accepted yet' })).getAllByRole('listitem');
        expect(waits).not.toHaveTextContent('opens nothing now');
        expect(dead).toHaveTextContent('This invitation opens nothing now');
        expect(names()).toEqual([
            'Invite a guest', 'Change the project role of Gita', 'End access for Gita', 'Change the project role of none@example.com', 'End access for none@example.com',
            'Revoke the invitation to waits@example.com', 'Revoke the invitation to dead@example.com',
        ]);
        expect(await axe(container)).toHaveNoViolations();
    });

    it('offers nothing to whoever may change nothing, and is not there where there is nobody', async () => {
        const seen = guests({ canManage: false, waiting: [], levels: [], guests: [{ ...GITA, email: null }, { ...NAMELESS, email: null }] });
        installFetch({ [`GET ${LIST}`]: ok(seen) });
        const { container, unmount } = page(seen);
        expect(names()).toEqual([]);
        expect(screen.getByText('A guest without a name')).toBeInTheDocument();
        expect(container.textContent).not.toContain('@');
        unmount();
        const nobody = guests({ canManage: false, waiting: [], levels: [], guests: [] });
        installFetch({ [`GET ${LIST}`]: ok(nobody) });
        page(nobody);
        expect(screen.queryByTestId('pm-project-guests')).toBeNull();
    });

    it('while guests are off nobody is invited or given a level, and access can still be ended', async () => {
        const off = guests({ on: false, levels: [] });
        installFetch({ [`GET ${LIST}`]: ok(off) });
        page(off);
        expect(screen.getByText(/Those listed here see nothing until an Owner turns them on/)).toBeInTheDocument();
        expect(names()).toEqual(['End access for Gita', 'End access for none@example.com', 'Revoke the invitation to waits@example.com', 'Revoke the invitation to dead@example.com']);
    });

    it.each([
        ['en', /switched on for this deployment\..*whoever runs it switches them on\.$/, /switched on for this deployment\. Only whoever runs it can/],
        ['bg', /за тази инсталация\..*докато този, който я поддържа, не ги включи\.$/, /за тази инсталация\. Може да ги включи само този, който я поддържа\.$/],
    ] as const)('where the deployment has no guests, sends nobody to settings that can open nothing (%s)', async (locale, listed, nobody) => {
        mockLocale = locale;
        for (const [data, says] of [[guests({ on: false, levels: [] }), listed], [guests({ on: false, levels: [], guests: [], waiting: [] }), nobody]] as const) {
            installFetch({ [`GET ${LIST}`]: ok(data) });
            const { container, unmount } = page(data, false);
            expect(screen.getByText(says)).toBeInTheDocument();
            expect(container.textContent).not.toMatch(/Settings|Настройки/);
            expect(await axe(container)).toHaveNoViolations();
            unmount();
        }
    });
});

describe('inviting', () => {
    it('begins with the least level, needs an address, and says that the invitation went out', async () => {
        const data = guests({ guests: [], waiting: [] });
        const after = guests({ guests: [], waiting: [WAITS] });
        const calls = installFetch({ [`GET ${LIST}`]: ok(data), 'POST /projects/p-1/guest-invites': ok({ did: 'INVITED', emailSent: true, link: null, guests: after }) });
        const { baseElement } = page(data);
        await press('Invite a guest');
        const dialog = await screen.findByRole('dialog', { name: 'Invite a guest to Roof' });
        expect(within(dialog).getAllByRole('radio').map((r) => [r.getAttribute('value'), r.getAttribute('aria-checked')])).toEqual([['READ', 'true'], ['COMMENT', 'false'], ['CONTRIBUTE', 'false']]);
        expect(within(dialog).getByRole('radio', { name: 'Can comment' })).toHaveAccessibleDescription('The same, and comments on work items and pages.');
        expect(await axe(baseElement)).toHaveNoViolations();
        await press('Invite');
        expect(await within(dialog).findByText('Write the address of the person you invite.')).toBeInTheDocument();
        expect(writes(calls)).toEqual([]);
        // Half an address is said here, and not asked of the server, which calls it an invalid request.
        await userEvent.type(within(dialog).getByLabelText(/Email address/), '  waits');
        await press('Invite');
        expect(await within(dialog).findByText('Write the address of the person you invite.')).toBeInTheDocument();
        expect(writes(calls)).toEqual([]);
        await userEvent.type(within(dialog).getByLabelText(/Email address/), '@example.com ');
        await userEvent.click(within(dialog).getByRole('radio', { name: 'Can comment' }));
        await press('Invite');
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
        expect(writes(calls)).toEqual([['POST', '/projects/p-1/guest-invites', { email: 'waits@example.com', level: 'COMMENT' }]]);
        expect(mockToast.success).toHaveBeenCalledWith('Invitation sent to waits@example.com.');
        expect(await screen.findByRole('button', { name: 'Revoke the invitation to waits@example.com' })).toBeInTheDocument();
    });

    it('shows the link once when no email went out, and a refusal in the form', async () => {
        const data = guests({ guests: [], waiting: [] });
        installFetch({ [`GET ${LIST}`]: ok(data), 'POST /projects/p-1/guest-invites': refused(409, 'This person is a member of the workspace already.') });
        const { unmount } = page(data);
        await press('Invite a guest');
        await userEvent.type(await screen.findByLabelText(/Email address/), 'ana@example.com');
        await press('Invite');
        expect(await screen.findByText('This person is a member of the workspace already.')).toBeInTheDocument();
        expect(screen.getByRole('dialog')).toBeInTheDocument();
        unmount();

        installFetch({ [`GET ${LIST}`]: ok(data), 'POST /projects/p-1/guest-invites': ok({ did: 'INVITED', emailSent: false, link: 'https://app.example.com/invite/once', guests: data }) });
        page(data);
        await press('Invite a guest');
        await userEvent.type(await screen.findByLabelText(/Email address/), 'gita@example.com');
        await press('Invite');
        expect(await screen.findByTestId('pm-guest-invite-link')).toHaveTextContent('https://app.example.com/invite/once');
        expect(mockToast.success).not.toHaveBeenCalled();
        await press('Done');
        await waitFor(() => expect(screen.queryByTestId('pm-guest-invite-link')).toBeNull());
    });

    it('a guest of another project is added, and that is what is said', async () => {
        const data = guests({ guests: [], waiting: [] });
        installFetch({ [`GET ${LIST}`]: ok(data), 'POST /projects/p-1/guest-invites': ok({ did: 'ADDED', emailSent: true, guests: guests({ waiting: [] }) }) });
        page(data);
        await press('Invite a guest');
        await userEvent.type(await screen.findByLabelText(/Email address/), 'gita@example.com');
        await press('Invite');
        await waitFor(() => expect(mockToast.success).toHaveBeenCalledWith('gita@example.com is a guest of this workspace already, and can open Roof now.'));
        expect(await screen.findByRole('button', { name: 'End access for Gita' })).toBeInTheDocument();
    });
});

describe('the level and the end', () => {
    it('gives another level, and offers no save while it is the same', async () => {
        const data = guests({ waiting: [], levels: ['READ', 'COMMENT'] });
        const calls = installFetch({ [`GET ${LIST}`]: ok(data), 'PATCH /projects/p-1/guests/u-gita': ok({ emailSent: true, guests: guests({ waiting: [], guests: [{ ...GITA, level: 'COMMENT' }] }) }) });
        const { baseElement } = page(data);
        await press('Change the project role of Gita');
        const dialog = await screen.findByRole('dialog', { name: 'Project role of Gita in Roof' });
        expect(within(dialog).getAllByRole('radio')).toHaveLength(2);
        expect(within(dialog).getByRole('button', { name: 'Save' })).toBeDisabled();
        expect(await axe(baseElement)).toHaveNoViolations();
        await userEvent.click(within(dialog).getByRole('radio', { name: 'Can comment' }));
        await press('Save');
        await waitFor(() => expect(writes(calls)).toEqual([['PATCH', '/projects/p-1/guests/u-gita', { level: 'COMMENT' }]]));
        expect(await screen.findByText('Can comment')).toBeInTheDocument();
    });

    it('says what an end takes off them before it can be pressed, and that they leave with their last project', async () => {
        const data = guests({ waiting: [], guests: [GITA] });
        const ends: GuestEnds = { held: { ASSIGNEE: 2, WATCHER: 1 }, leavesWorkspace: true };
        let release: (() => void) | undefined;
        const calls = installFetch({ [`GET ${LIST}`]: ok(data), 'GET /projects/p-1/guests/u-gita/ends': ok(ends), 'DELETE /projects/p-1/guests/u-gita': ok({ ends, guests: guests({ waiting: [], guests: [] }) }) });
        const answered = global.fetch;
        global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
            if (String(input).endsWith('/ends')) await new Promise<void>((done) => (release = done));
            return answered(input, init);
        }) as unknown as typeof fetch;
        const { baseElement } = page(data);
        await press('End access for Gita');
        const dialog = await screen.findByRole('dialog', { name: 'End the access of Gita to Roof?' });
        expect(within(dialog).getByRole('button', { name: 'End access' })).toBeDisabled();
        release!();
        expect(await within(dialog).findByText('This is the last project they are in, so they leave the workspace too.')).toBeInTheDocument();
        expect(within(screen.getByTestId('pm-guest-ends')).getAllByRole('listitem')).toHaveLength(2);
        expect(await axe(baseElement)).toHaveNoViolations();
        await userEvent.click(within(dialog).getByRole('button', { name: 'End access' }));
        await waitFor(() => expect(mockToast.success).toHaveBeenCalledWith('Gita no longer sees Roof and has left the workspace.'));
        expect(writes(calls)).toEqual([['DELETE', '/projects/p-1/guests/u-gita', undefined]]);
        expect(await screen.findByText('This project has no guests.')).toBeInTheDocument();
    });

    it('ends nothing that it could not read', async () => {
        const data = guests({ waiting: [], guests: [GITA] });
        const calls = installFetch({ [`GET ${LIST}`]: ok(data), 'GET /projects/p-1/guests/u-gita/ends': { status: 500, body: {} } });
        page(data);
        await press('End access for Gita');
        const dialog = await screen.findByRole('dialog');
        expect(await within(dialog).findByRole('alert')).toHaveTextContent('What this ends could not be read. Close this and try again.');
        expect(within(dialog).getByRole('button', { name: 'End access' })).toBeDisabled();
        expect(writes(calls)).toEqual([]);
    });

    it('takes an invitation back, asked once more', async () => {
        const data = guests({ guests: [], waiting: [WAITS] });
        const calls = installFetch({ [`GET ${LIST}`]: ok(data), 'DELETE /projects/p-1/guest-invites/i-1': ok(guests({ guests: [], waiting: [] })) });
        const { baseElement } = page(data);
        await press('Revoke the invitation to waits@example.com');
        expect(await screen.findByRole('dialog', { name: 'Revoke the invitation to waits@example.com?' })).toHaveAccessibleDescription('Its link stops opening this project. You can invite the person again later.');
        expect(await axe(baseElement)).toHaveNoViolations();
        await press('Revoke invitation');
        await waitFor(() => expect(writes(calls)).toEqual([['DELETE', '/projects/p-1/guest-invites/i-1', undefined]]));
        await waitFor(() => expect(screen.queryByText('Invitations that wait')).toBeNull());
    });
});

describe('the settings of guests', () => {
    it('says how many there are, and asks before it shuts everybody out', async () => {
        const calls = installFetch({ 'GET /guests': ok(SETTINGS), 'PUT /guests': ok({ ...SETTINGS, guestsOn: false, version: 4 }) });
        const { container } = show(<GuestsSettings open />);
        const allowed = await screen.findByRole('switch', { name: 'Allow guests in projects' });
        expect(allowed).toBeChecked();
        expect(screen.getByText(/2 guests of 20 at most/)).toBeInTheDocument();
        expect(await axe(container)).toHaveNoViolations();
        await userEvent.click(allowed);
        expect(writes(calls)).toEqual([]);
        await press('Turn guests off');
        await waitFor(() => expect(writes(calls)).toEqual([['PUT', '/guests', { guestsOn: false, levels: ['READ', 'COMMENT'] }]]));
        expect(calls.find((c) => c.method === 'PUT')!.ifMatch).toMatch(/3/);
        await waitFor(() => expect(screen.getByRole('switch')).not.toBeChecked());
    });

    // The server refuses If-Match "0" (`expectedVersionFrom`), so a workspace that never saved this names no version.
    it('is turned on for the first time with no version to name', async () => {
        const first = { ...SETTINGS, guestsOn: false, version: 0 };
        const calls = installFetch({ 'GET /guests': ok(first), 'PUT /guests': ok({ ...first, guestsOn: true, version: 1 }) });
        show(<GuestsSettings open />);
        await userEvent.click(await screen.findByRole('switch', { name: 'Allow guests in projects' }));
        await waitFor(() => expect(calls.find((c) => c.method === 'PUT')).toEqual({ method: 'PUT', path: '/guests', body: { guestsOn: true, levels: ['READ', 'COMMENT'] }, ifMatch: null }));
        await waitFor(() => expect(screen.getByRole('switch')).toBeChecked());
    });

    it('keeps one level at least, and is only read by whoever is no Owner', async () => {
        const calls = installFetch({ 'GET /guests': ok(SETTINGS), 'PUT /guests': ok({ ...SETTINGS, levels: ['COMMENT'], version: 4 }) });
        const { unmount } = show(<GuestsSettings open />);
        await userEvent.click(await screen.findByRole('checkbox', { name: 'Can read' }));
        await userEvent.click(screen.getByRole('checkbox', { name: 'Can comment' }));
        expect(screen.getByText('Leave at least one.')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
        await userEvent.click(screen.getByRole('checkbox', { name: 'Can comment' }));
        await press('Save');
        await waitFor(() => expect(writes(calls)).toEqual([['PUT', '/guests', { guestsOn: true, levels: ['COMMENT'] }]]));
        unmount();
        installFetch({ 'GET /guests': ok({ ...SETTINGS, mayChange: false }) });
        show(<GuestsSettings open />);
        expect(await screen.findByText('Only an Owner of the module can change this.')).toBeInTheDocument();
        for (const box of [...screen.getAllByRole('checkbox'), screen.getByRole('switch')]) expect(box).toBeDisabled();
        expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
    });

    it('reads nothing where the deployment has no guests', () => {
        const calls = installFetch({});
        show(<GuestsSettings open={false} />);
        expect(screen.getByText('Guests are not switched on for this deployment, so there is nothing to set yet.')).toBeInTheDocument();
        expect(calls).toEqual([]);
    });
});

describe('in Bulgarian', () => {
    it('the list, the invitation, the end and the settings have words of their own', async () => {
        mockLocale = 'bg';
        const data = guests();
        const ends: GuestEnds = { held: { ASSIGNEE: 2 }, leavesWorkspace: true };
        installFetch({ [`GET ${LIST}`]: ok(data), 'GET /projects/p-1/guests/u-gita/ends': ok(ends), 'GET /guests': ok(SETTINGS) });
        const { baseElement, unmount } = page(data);
        // The product's dates follow the document's language, which this suite does not set.
        const latin = () => (document.body.textContent ?? '').replace(/[\w.]+@[\w.]+|Roof|Gita|Ana|Page|Email|Islestone|Jan|Feb/g, '').match(/[A-Za-z]{3,}/g);
        expect(latin()).toBeNull();
        for (const [opens, says] of [['Покани гост', 'Поканете гост в Roof'], ['Прекрати достъпа на Gita', 'Да се прекрати ли достъпът на Gita до Roof?']] as const) {
            await press(opens);
            const dialog = await screen.findByRole('dialog', { name: says });
            // A guest opens the reports that were filed, by the word a report's own page has for it: „Приключен“.
            if (opens === 'Покани гост') expect(dialog).toHaveTextContent('приключените отчети за състоянието');
            await waitFor(() => expect(document.querySelector('[aria-busy="true"]')).toBeNull());
            expect(latin()).toBeNull();
            expect(await axe(baseElement)).toHaveNoViolations();
            await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: /^Отказ/ }));
            await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
        }
        unmount();
        const settings = show(<GuestsSettings open />);
        await screen.findByRole('switch');
        expect(latin()).toBeNull();
        expect(await axe(settings.container)).toHaveNoViolations();
    });
});
