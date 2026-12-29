/**
 * Who can see a project (Islestone module 8.4d), rendered in English and Bulgarian: the
 * page of its people, the four dialogs and what each says before its act, the lock with
 * its word, and the two places that ask once more, a move that changes who sees it and a
 * template made from a private project. jest-axe on each.
 */
import userEvent from '@testing-library/user-event';
import * as React from 'react';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import { axe } from 'jest-axe';
import { SWRConfig } from 'swr';

let mockLocale: 'en' | 'bg' = 'en';
jest.mock('next-intl', () => jest.requireActual('../helpers/pm-intl-mock').pmIntlMock(() => mockLocale));
const mockReplace = jest.fn();
const mockPush = jest.fn();
jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: mockPush, replace: mockReplace, refresh: jest.fn(), back: jest.fn(), forward: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/pm/projects/ROOF/people',
    useSearchParams: () => new URLSearchParams(),
}));

import { MoveSightNotice } from '@/components/pm/projects/access/AccessEnds';
import { ProjectName } from '@/components/pm/projects/access/PrivateMark';
import { ProjectPeopleView } from '@/components/pm/projects/access/ProjectPeopleView';
import { ProjectsSettings } from '@/components/pm/settings/ProjectsSettings';
import { getPermissionsForRole } from '@/lib/permissions';
import { HELD_AS, STOPS, TAKEN_OFF, type ProjectAccessData, type ProjectAccessEnds, type ProjectPersonData } from '@/lib/pm/projects/access';
import { TenantProvider } from '@/lib/tenant-context-provider';

const ROOF = { id: 'p-1', name: 'Roof', keyPrefix: 'ROOF' };
const person = (userId: string, name: string | null, more: Partial<ProjectPersonData> = {}): ProjectPersonData => ({ userId, name, email: `${userId}@example.com`, image: null, isIn: true, isOwner: false, isAway: false, firm: null, ...more });
const access = (more: Partial<ProjectAccessData> = {}): ProjectAccessData => ({
    projectId: 'p-1',
    isPrivate: true,
    people: [person('u-ana', 'Ana'), person('u-boris', 'Boris'), person('u-gone', null, { isAway: true }), person('u-olga', 'Olga', { isIn: false, isOwner: true })],
    canManage: true,
    isIn: true,
    ...more,
});
const OPEN: ProjectAccessData = { projectId: 'p-1', isPrivate: false, people: [], canManage: true, isIn: false };
const NOTHING: ProjectAccessEnds = { losing: { count: 0, people: [] }, gaining: 0, held: {}, heldBy: [], workspace: null };
const AROUND: NonNullable<ProjectAccessEnds['workspace']> = {
    rules: { count: 3, names: ['Greets', 'Files'] }, webhooks: { count: 2, names: [] }, deliveries: 4, apiKeys: 5, views: 6, dashboards: 7, ownRules: 8, ownWebhooks: 9, ownChannels: { count: 1, names: ['roof'] }, makingItems: 11, olderProposals: 12, publicLinks: 13,
};
/** Everything there is to say, each with a number of its own. */
const EVERYTHING = Object.fromEntries(HELD_AS.map((as, i) => [as, 20 + i])) as ProjectAccessEnds['held'];
const FULL: ProjectAccessEnds = {
    losing: { count: 24, people: [{ userId: 'u-boris', name: 'Boris', email: 'b@example.com', image: null }, { userId: 'u-c', name: null, email: 'c@example.com', image: null }] },
    gaining: 0,
    held: EVERYTHING,
    heldBy: [{ userId: 'u-boris', name: 'Boris', held: { ASSIGNEE: 2 } }, { userId: 'u-c', name: null, held: { WATCHER: 1 } }],
    workspace: AROUND,
};
const MEMBERS = [['u-ana', 'Ana'], ['u-boris', 'Boris'], ['u-vera', 'Vera']].map(([id, name]) => ({ id, name, email: `${id}@example.com`, image: null }));

type Answer = { status: number; body: unknown };
type Call = { method: string; path: string; body: unknown };
/** Answers by `METHOD path`; anything else is an error the test sees. */
function installFetch(answers: Record<string, Answer | ((body: unknown) => Answer)>): Call[] {
    const calls: Call[] = [];
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = String(input).replace(/^.*\/api\/t\/acme/, '');
        const method = init?.method ?? 'GET';
        const sent = init?.body ? (JSON.parse(String(init.body)) as unknown) : undefined;
        calls.push({ method, path, body: sent });
        const found = answers[`${method} ${path}`] ?? { status: 500, body: { error: { message: `unexpected ${method} ${path}` } } };
        const { status, body } = typeof found === 'function' ? found(sent) : found;
        const text = JSON.stringify(body);
        return { ok: status < 400, status, url: path, headers: new Headers({ 'content-type': 'application/json' }), json: async () => JSON.parse(text), text: async () => text } as Response;
    }) as unknown as typeof fetch;
    return calls;
}
const ok = (body: unknown): Answer => ({ status: 200, body });
const refused = (status: number, message: string, details: unknown = {}): Answer => ({ status, body: { error: { code: 'X', message, details } } });
const READS = { 'GET /pm/members': ok(MEMBERS) };

function show(ui: React.ReactElement, userId = 'u-ana') {
    return render(
        <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, shouldRetryOnError: false }}>
            <TenantProvider
                value={{
                    userId, tenantId: 't-1', tenantSlug: 'acme', tenantName: 'Acme', role: 'ADMIN', membershipRole: 'ADMIN',
                    permissions: { canRead: true, canWrite: true, canAdmin: true, canAudit: false, canExport: true },
                    appPermissions: getPermissionsForRole('ADMIN'), modules: { processCanvas: false, pm: true },
                }}
            >
                <main>{ui}</main>
            </TenantProvider>
        </SWRConfig>,
    );
}
const page = (data: ProjectAccessData, over: { userId?: string; isOwner?: boolean } = {}) => show(<ProjectPeopleView project={ROOF} access={data} isOwner={over.isOwner ?? false} guests={null} guestsOpen />, over.userId);
const press = (name: string | RegExp) => userEvent.click(screen.getByRole('button', { name }));

beforeEach(() => {
    mockLocale = 'en';
    mockReplace.mockClear();
    mockPush.mockClear();
});

describe('the page of a project\'s people', () => {
    it('says that an open project is everybody\'s, and offers to close it to whoever may', async () => {
        installFetch({ ...READS, 'GET /pm/projects/p-1/access': ok(OPEN) });
        const { container, unmount } = page(OPEN);
        expect(screen.getByRole('heading', { level: 1, name: 'Who can see this project' })).toBeInTheDocument();
        expect(screen.getByText('Everybody with a role in Islestone can see this project. A guest sees it only when invited to it.')).toBeInTheDocument();
        expect(screen.queryByTestId('pm-private-mark')).toBeNull();
        expect(screen.getByRole('button', { name: 'Make private' })).toBeInTheDocument();
        expect(screen.queryByRole('list', { name: 'People who can see this project' })).toBeNull();
        expect(await axe(container)).toHaveNoViolations();
        unmount();
        // Whoever may not reads who may.
        installFetch({ ...READS, 'GET /pm/projects/p-1/access': ok({ ...OPEN, canManage: false }) });
        page({ ...OPEN, canManage: false });
        expect(screen.queryByRole('button', { name: 'Make private' })).toBeNull();
        expect(screen.getByText('An Owner or an Admin of Islestone can make it private.')).toBeInTheDocument();
    });

    it('says of somebody without a seat that they have none, not that they are deactivated', async () => {
        const people = [person('u-ana', 'Ana'), person('u-dina', 'Dina', { isAway: true, withoutSeat: true })];
        installFetch({ ...READS, 'GET /pm/projects/p-1/access': ok(access({ people })) });
        const { container } = page(access({ people }));
        const [, dina] = within(screen.getByRole('list', { name: 'People who can see this project' })).getAllByRole('listitem');
        expect(dina).toHaveTextContent('No seat');
        expect(dina).toHaveTextContent('Will see the project again once they have a seat in Islestone.');
        expect(dina).not.toHaveTextContent(/deactivated|reactivated/i);
        expect(await axe(container)).toHaveNoViolations();
    });

    it('lists who is in a private one and who sees it as an Owner, each with what may be done about them', async () => {
        installFetch({ ...READS, 'GET /pm/projects/p-1/access': ok(access()) });
        const { container } = page(access());
        expect(screen.getByTestId('pm-private-mark')).toHaveTextContent('Private');
        const rows = within(screen.getByRole('list', { name: 'People who can see this project' })).getAllByRole('listitem');
        expect(rows.map((r) => r.textContent)).toEqual([
            expect.stringContaining('Ana(you)'),
            expect.stringContaining('Boris'),
            expect.stringMatching(/u-gone@example\.comDeactivatedWill see the project again once reactivated\./),
            expect.stringMatching(/OlgaOwner.*Not in the project\. Sees it because an Owner sees every private project\./),
        ]);
        expect(screen.getAllByRole('button').map((b) => b.getAttribute('aria-label') ?? b.textContent)).toEqual(['Open to everybody', 'Add people', 'Leave the project', 'Take out Boris', 'Take out u-gone@example.com']);
        // Whoever speaks to the page says what is written on the button (WCAG 2.5.3).
        for (const b of screen.getAllByRole('button', { name: /^Take/ })) expect(b).toHaveAccessibleName(expect.stringContaining(b.textContent!));
        expect(await axe(container)).toHaveNoViolations();
    });

    it('offers whoever may change nothing only to leave', async () => {
        const seen = access({ canManage: false });
        installFetch({ ...READS, 'GET /pm/projects/p-1/access': ok(seen) });
        const { unmount } = page(seen, { userId: 'u-boris' });
        expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['Leave the project']);
        unmount();
        // An Owner who is not in it and may do nothing here (a key's page, a narrower role) is offered nothing.
        page(seen, { userId: 'u-olga' });
        expect(screen.queryAllByRole('button')).toEqual([]);
    });

    it('reads in Bulgarian, with no English and no key left over', async () => {
        mockLocale = 'bg';
        installFetch({ ...READS, 'GET /pm/projects/p-1/access': ok(access()) });
        const { container } = page(access());
        expect(screen.getByTestId('pm-private-mark')).toHaveTextContent('Частен');
        const words = container.textContent!.replace(/Islestone|Roof|ROOF|Ana|Boris|Olga|u-\w+@example\.com/g, '');
        expect(words).not.toMatch(/[A-Za-z]{3,}/);
        expect(await axe(container)).toHaveNoViolations();
    });
});

describe('making it private', () => {
    it('asks for the people, says everything it ends with the server\'s numbers, and only then offers the act', async () => {
        let answer!: (ends: ProjectAccessEnds) => void;
        const calls = installFetch({ ...READS, 'GET /pm/projects/p-1/access': ok(OPEN), 'PUT /pm/projects/p-1/access': ok({ ends: FULL, access: access() }) });
        const real = global.fetch;
        global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
            const response = await real(input, init);
            if (!String(input).endsWith('/access/preview')) return response;
            const body = await new Promise<ProjectAccessEnds>((resolve) => (answer = resolve));
            return { ...response, ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) } as Response;
        }) as unknown as typeof fetch;
        page(OPEN);
        await press('Make private');
        const dialog = () => within(screen.getByRole('dialog'));
        expect(dialog().getByText('You are put in it yourself. You can add people later.')).toBeInTheDocument();
        await userEvent.click(dialog().getByRole('combobox', { name: 'People who will see it' }));
        // Whoever does it is put in all the same, so is not offered.
        expect((await screen.findAllByRole('option')).map((o) => o.textContent)).toEqual(['Boris', 'Vera']);
        await userEvent.click(screen.getByRole('option', { name: 'Vera' }));
        await userEvent.keyboard('{Escape}');
        await press('See what this ends');
        expect(calls.at(-1)).toEqual({ method: 'POST', path: '/pm/projects/p-1/access/preview', body: { to: 'PRIVATE', userIds: ['u-vera'] } });
        // Nothing to press until it is said.
        expect(await dialog().findByRole('button', { name: 'Make private' })).toBeDisabled();
        await act(async () => answer(FULL));
        const ends = await screen.findByTestId('pm-access-ends');
        expect(dialog().getByRole('button', { name: 'Make private' })).toBeEnabled();
        const said = within(ends).getAllByRole('listitem').map((li) => li.textContent!);
        // Every number there is is said once, beside its own words.
        for (const [i, as] of HELD_AS.entries()) expect([as, said.filter((line) => line.endsWith(`: ${20 + i}`)).length]).toEqual([as, 1]);
        for (const line of [
            'Rules of the whole workspace: 3 (Greets, Files and 1 more)', 'Webhooks of the whole workspace: 2', 'API keys that name no project: 5', "The project's own rules: 8", "The project's own webhooks: 9",
            'Slack channels its own rules post to, whoever reads them: 1 (roof)', 'Rules of the workspace that make work items in it: 11', 'Webhook deliveries queued while it was open, which still go out: 4',
            'Public links to its roadmap or its pages, which end for good: 13',
        ]) expect(said).toContain(line);
        for (const text of [/^Shared views that name it.*: 6$/, /^Shared dashboards that name it.*: 7$/, /^Agents' proposals made before.*: 12$/, /^Entries the audit log already holds/, /^What the assistant or an agent answered/]) expect(said.filter((line) => text.test(line))).toHaveLength(1);
        expect(within(ends).getByText('Boris, c@example.com and 22 more')).toBeInTheDocument();
        expect(within(ends).getByRole('heading', { name: '24 people will no longer see the project' })).toBeInTheDocument();
        expect(await axe(screen.getByRole('dialog'))).toHaveNoViolations();

        await press('Make private');
        await waitFor(() => expect(calls.filter((c) => c.method === 'PUT')).toEqual([{ method: 'PUT', path: '/pm/projects/p-1/access', body: { isPrivate: true, userIds: ['u-vera'] } }]));
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
        // The page is the private one now, from what the act answered.
        expect(screen.getByTestId('pm-private-mark')).toBeInTheDocument();
    });

    it('goes back to the people with those chosen, and says a refusal where it was asked', async () => {
        installFetch({ ...READS, 'GET /pm/projects/p-1/access': ok(OPEN), 'POST /pm/projects/p-1/access/preview': ok(NOTHING), 'PUT /pm/projects/p-1/access': refused(409, 'The project is private already.', { reason: 'PROJECT_PRIVATE_ALREADY' }) });
        page(OPEN, { isOwner: true });
        await press('Make private');
        expect(screen.getByText('You see it as an Owner, whether you are in it or not. You can add people later.')).toBeInTheDocument();
        await userEvent.click(screen.getByRole('combobox', { name: 'People who will see it' }));
        expect((await screen.findAllByRole('option')).map((o) => o.textContent)).toEqual(['Ana', 'Boris', 'Vera']);
        await userEvent.click(screen.getByRole('option', { name: 'Boris' }));
        await userEvent.keyboard('{Escape}');
        await press('See what this ends');
        // Nobody loses it, which is said as well.
        expect(await screen.findByRole('heading', { name: 'Nobody stops seeing the project' })).toBeInTheDocument();
        await press('Back');
        expect(screen.getByRole('combobox', { name: 'People who will see it' })).toHaveTextContent('Boris');
        await press('See what this ends');
        await waitFor(() => expect(screen.getByRole('button', { name: 'Make private' })).toBeEnabled());
        await press('Make private');
        expect(await screen.findByRole('alert')).toHaveTextContent('The project is private already.');
        expect(screen.getByRole('dialog')).toBeInTheDocument();
    });

    it('offers no act when what it ends could not be read', async () => {
        installFetch({ ...READS, 'GET /pm/projects/p-1/access': ok(OPEN), 'POST /pm/projects/p-1/access/preview': refused(404, 'Project not found') });
        page(OPEN);
        await press('Make private');
        await press('See what this ends');
        expect(await screen.findByRole('alert')).toHaveTextContent('Project not found');
        expect(within(screen.getByRole('dialog')).getByRole('button', { name: 'Make private' })).toBeDisabled();
    });

    it('says all of it in Bulgarian', async () => {
        mockLocale = 'bg';
        installFetch({ ...READS, 'GET /pm/projects/p-1/access': ok(OPEN), 'POST /pm/projects/p-1/access/preview': ok(FULL) });
        page(OPEN);
        await userEvent.click(screen.getByRole('button'));
        await userEvent.click(within(screen.getByRole('dialog')).getAllByRole('button').at(-1)!);
        const ends = await screen.findByTestId('pm-access-ends');
        const words = ends.textContent!.replace(/Islestone|Slack|API|Boris|Greets|Files|roof|c@example\.com/g, '');
        expect(words).not.toMatch(/[A-Za-z]{2,}/);
        for (const [i] of HELD_AS.entries()) expect(ends.textContent).toContain(`: ${20 + i}`);
    });
});

describe('the other acts', () => {
    it('opening it says who gains it and what hears it again, and nothing of what goes on', async () => {
        const calls = installFetch({
            ...READS, 'GET /pm/projects/p-1/access': ok(access()),
            'POST /pm/projects/p-1/access/preview': ok({ ...NOTHING, gaining: 31, workspace: AROUND }), 'PUT /pm/projects/p-1/access': ok({ ends: NOTHING, access: OPEN }),
        });
        page(access());
        await press('Open to everybody');
        const ends = await screen.findByTestId('pm-access-ends');
        expect(within(ends).getByText('31 more people will see the project.')).toBeInTheDocument();
        expect(within(ends).getByRole('heading', { name: 'Reaches the project from now on' })).toBeInTheDocument();
        expect(within(ends).getAllByRole('listitem').map((l) => l.textContent)).toEqual(['Rules of the whole workspace: 3 (Greets, Files and 1 more)', 'Webhooks of the whole workspace: 2', 'API keys that name no project: 5']);
        await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Open to everybody' }));
        await waitFor(() => expect(calls.find((c) => c.method === 'PUT')?.body).toEqual({ isPrivate: false }));
        expect(await screen.findByText('Everybody with a role in Islestone can see this project. A guest sees it only when invited to it.')).toBeInTheDocument();
    });

    it('taking somebody out says what they hold; leaving takes the person off the page', async () => {
        const calls = installFetch({
            ...READS, 'GET /pm/projects/p-1/access': ok(access()),
            'POST /pm/projects/p-1/access/preview': ok({ ...NOTHING, losing: { count: 1, people: [FULL.losing.people[0]!] }, held: { ASSIGNEE: 2, REPEAT: 1 } }),
            'DELETE /pm/projects/p-1/people/u-boris': ok({ ends: NOTHING, access: access({ people: [person('u-ana', 'Ana')] }) }),
            'DELETE /pm/projects/p-1/people/u-ana': ok({ ends: NOTHING, access: null }),
        });
        page(access());
        await press('Take out Boris');
        expect(screen.getByRole('dialog', { name: 'Take Boris out of Roof?' })).toBeInTheDocument();
        const ends = await screen.findByTestId('pm-access-ends');
        expect(within(ends).getAllByRole('listitem').map((l) => l.textContent)).toEqual(['Open work items assigned to them: 2', 'Their repeating work items go on hold: 1']);
        await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Take out' }));
        await waitFor(() => expect(screen.queryByText('Boris')).toBeNull());
        expect(mockReplace).not.toHaveBeenCalled();

        await press('Leave the project');
        await screen.findByTestId('pm-access-ends');
        await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Leave the project' }));
        await waitFor(() => expect(mockReplace).toHaveBeenCalledWith('/t/acme/pm/projects'));
        expect(calls.filter((c) => c.method === 'POST').map((c) => c.body)).toEqual([{ to: 'WITHOUT', userId: 'u-boris' }, { to: 'WITHOUT', userId: 'u-ana' }]);
    });

    it('adding people offers those who are not in it, and asks nothing more', async () => {
        const calls = installFetch({ ...READS, 'GET /pm/projects/p-1/access': ok(access()), 'POST /pm/projects/p-1/people': ok({ ends: NOTHING, access: access({ people: [...access().people, person('u-vera', 'Vera')] }) }) });
        page(access());
        await press('Add people');
        const dialog = within(screen.getByRole('dialog'));
        expect(dialog.getByRole('button', { name: 'Add people' })).toBeDisabled();
        await userEvent.click(dialog.getByRole('combobox', { name: 'People' }));
        expect((await screen.findAllByRole('option')).map((o) => o.textContent)).toEqual(['Vera']);
        await userEvent.click(screen.getByRole('option', { name: 'Vera' }));
        await userEvent.keyboard('{Escape}');
        await userEvent.click(dialog.getByRole('button', { name: 'Add people' }));
        await waitFor(() => expect(screen.getByText('Vera')).toBeInTheDocument());
        expect(calls.filter((c) => c.method === 'POST')).toEqual([{ method: 'POST', path: '/pm/projects/p-1/people', body: { userIds: ['u-vera'] } }]);
    });
});

describe('the mark and the questions', () => {
    it('is a lock with its word, beside the name, and nothing for an open project', () => {
        const { rerender, container } = show(<ProjectName isPrivate>Roof</ProjectName>);
        expect(container.textContent).toBe('RoofPrivate');
        expect(container.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
        rerender(<ProjectName isPrivate={false}>Roof</ProjectName>);
        expect(container.textContent).toBe('Roof');
    });

    it('a move says who loses it, who gains it and what is taken off, by number and first names', async () => {
        const { container } = show(<MoveSightNotice sight={{ reason: 'MOVE_CHANGES_WHO_SEES', losing: { count: 3, names: ['Boris', 'Vera'] }, gaining: 1, held: { ASSIGNEE: 1, WATCHER: 2 } }} />);
        expect(screen.getByRole('alert')).toHaveTextContent('This move changes who can see it.');
        expect(screen.getByText('3 people will no longer see it: Boris, Vera and 1 more')).toBeInTheDocument();
        expect(screen.getByText('1 more person will see it.')).toBeInTheDocument();
        expect(screen.getAllByRole('listitem').map((l) => l.textContent)).toEqual(['Open work items assigned to them: 1', 'Work items they watch: 2']);
        expect(await axe(container)).toHaveNoViolations();
    });

    it('a template of a private project is saved once whoever saves it says so', async () => {
        const row = { id: 'p-1', name: 'Roof', keyPrefix: 'ROOF', teamId: 't-1', archivedAt: null, dueDate: null, initiativeId: null, version: 1, isPrivate: true };
        const calls = installFetch({
            ...READS, 'GET /pm/projects?includeArchived=true': ok([row]), 'GET /pm/teams': ok([{ id: 't-1', name: 'Site' }]),
            'POST /pm/project-templates': ok({ id: 'x' }), 'GET /pm/project-templates': ok([]), 'GET /pm/project-templates?includeArchived=true': ok([]),
        });
        show(<ProjectsSettings affordances={{ manageWorkConfig: true, createProject: true, editProject: true, archiveProject: true, manageCustomFields: true }} templates={{ manageItemTemplates: true, useProjectTemplates: true, manageProjectTemplates: true }} />);
        await screen.findByRole('link', { name: /Roof/ });
        expect(screen.getByTestId('pm-private-mark')).toBeInTheDocument();
        // Named by what is written on it, then by the project (WCAG 2.5.3).
        expect(screen.getByText('Who can see this').closest('button')).toHaveAccessibleName('Who can see this: Roof');
        await userEvent.click(screen.getByRole('button', { name: /save.*template/i }));
        const dialog = within(await screen.findByRole('dialog'));
        const save = dialog.getAllByRole('button').at(-1)!;
        expect(save).toBeDisabled();
        await userEvent.click(dialog.getByRole('checkbox'));
        expect(save).toBeEnabled();
        await userEvent.click(save);
        await waitFor(() => expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ fromProjectId: 'p-1', name: 'Roof', includeItems: false, confirmPrivate: true }));
    });
});

describe('what the lists of ways to be named hold', () => {
    it('is every way once, with words for each in both languages', () => {
        expect([...TAKEN_OFF, ...STOPS]).toEqual([...HELD_AS]);
        expect(new Set(HELD_AS).size).toBe(HELD_AS.length);
        for (const locale of ['en', 'bg']) {
            const held = (jest.requireActual(`../../messages/${locale}.json`) as { modules: { pm: { projectAccess: { held: Record<string, string> } } } }).modules.pm.projectAccess.held;
            expect(Object.keys(held).sort()).toEqual([...HELD_AS].sort());
        }
    });
});
