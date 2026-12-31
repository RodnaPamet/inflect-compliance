/**
 * The firms of a workspace (Islestone module 8.4h), rendered in English and Bulgarian: the
 * settings page with its dialogs, and the firm asked for while a guest is invited. An item
 * that waits on one is in `pm-work-item-detail.test.tsx` and `pm-work-item-board.test.tsx`.
 * jest-axe on each.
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
    usePathname: () => '/t/acme/admin/pm/firms',
    useSearchParams: () => new URLSearchParams(),
}));
const mockToast = Object.assign(jest.fn(), { success: jest.fn(), error: jest.fn() });
jest.mock('@/components/ui/hooks', () => ({ ...jest.requireActual('@/components/ui/hooks'), useToast: () => mockToast }));

import { ProjectGuests } from '@/components/pm/projects/guests/ProjectGuests';
import { FirmsSettings } from '@/components/pm/settings/FirmsSettings';
import { getPermissionsForRole } from '@/lib/permissions';
import type { FirmRow, FirmsData } from '@/lib/pm/firms/firm';
import type { ProjectGuestsData } from '@/lib/pm/guests/types';
import { TenantProvider } from '@/lib/tenant-context-provider';

const person = (userId: string, name: string | null, isGuest = false) => ({ userId, name, isGuest });
const ACME: FirmRow = { id: 'f-acme', name: 'Acme', retired: false, people: [person('u-1', 'Ana'), person('u-2', 'Ben', true), person('u-3', null, true), person('u-4', 'Dana'), person('u-5', 'Ed'), person('u-6', 'Fay')] };
const EMPTY: FirmRow = { id: 'f-empty', name: 'Globex', retired: false, people: [] };
const OLD: FirmRow = { id: 'f-old', name: 'Initech', retired: true, people: [] };
const firms = (more: Partial<FirmsData> = {}): FirmsData => ({ firms: [ACME, EMPTY, OLD], mayManage: true, without: [person('u-7', 'Gita', true), person('u-8', 'Hal')], ...more });

type Answer = { status: number; body: unknown };
type Call = [method: string, path: string, body: unknown];
function installFetch(answers: Record<string, Answer>): () => Call[] {
    const calls: Call[] = [];
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = String(input).replace(/^.*\/api\/t\/acme\/pm/, '');
        const method = init?.method ?? 'GET';
        if (method !== 'GET') calls.push([method, path, init?.body ? JSON.parse(String(init.body)) : undefined]);
        const { status, body } = answers[`${method} ${path}`] ?? { status: 500, body: { error: { message: `unexpected ${method} ${path}` } } };
        const text = JSON.stringify(body);
        return { ok: status < 400, status, url: path, headers: new Headers({ 'content-type': 'application/json' }), json: async () => JSON.parse(text), text: async () => text } as Response;
    }) as unknown as typeof fetch;
    return () => calls;
}
const ok = (body: unknown): Answer => ({ status: 200, body });
const refused = (status: number, message: string): Answer => ({ status, body: { error: { code: 'X', message } } });

const show = (ui: React.ReactElement) =>
    render(
        <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, shouldRetryOnError: false }}>
            <TenantProvider
                value={{
                    userId: 'u-ana', tenantId: 't-1', tenantSlug: 'acme', tenantName: 'Acme', role: 'ADMIN', membershipRole: 'ADMIN',
                    permissions: { canRead: true, canWrite: true, canAdmin: true, canAudit: false, canExport: true },
                    appPermissions: getPermissionsForRole('ADMIN'), modules: { processCanvas: false, pm: true },
                }}
            >
                <main>{ui}</main>
            </TenantProvider>
        </SWRConfig>,
    );
const press = (name: string | RegExp) => userEvent.click(screen.getByRole('button', { name }));
/** The row of a firm. */
const row = async (name: string) => (await screen.findByText(name)).closest('tr')!;

beforeEach(() => {
    mockLocale = 'en';
    mockToast.success.mockClear();
    mockToast.error.mockClear();
});

describe('the Firms page', () => {
    it('lists each firm with its people, the first few by name, and says which are retired', async () => {
        installFetch({ 'GET /firms': ok(firms()) });
        const { container } = show(<FirmsSettings />);
        expect(await row('Acme')).toHaveTextContent('Ana, Ben, Somebody without a name, Dana and 2 more');
        expect(await row('Globex')).toHaveTextContent('Nobody');
        expect(within(await row('Initech')).getByText('Retired')).toBeInTheDocument();
        expect(within(await row('Initech')).getByRole('button', { name: 'Bring back Initech' })).toBeInTheDocument();
        expect(await axe(container)).toHaveNoViolations();
    });

    it('says beside a person that they have no seat or are deactivated, and lets them be taken out (8.1d)', async () => {
        const away = { ...EMPTY, people: [{ ...person('u-9', 'Ina'), away: 'NO_SEAT' as const }, { ...person('u-10', 'Jo'), away: 'DEACTIVATED' as const }] };
        const calls = installFetch({ 'GET /firms': ok(firms({ firms: [away] })), 'DELETE /firms/f-empty/people/u-9': ok(firms({ firms: [EMPTY] })) });
        show(<FirmsSettings />);
        expect(await row('Globex')).toHaveTextContent('Ina, Jo');
        await press('People of Globex');
        const dialog = await screen.findByRole('dialog');
        expect(within(dialog).getByText('No seat')).toBeInTheDocument();
        expect(within(dialog).getByText('Deactivated')).toBeInTheDocument();
        expect(await axe(dialog)).toHaveNoViolations();
        await userEvent.click(within(dialog).getByRole('button', { name: 'Take out Ina' }));
        await waitFor(() => expect(calls()).toEqual([['DELETE', '/firms/f-empty/people/u-9', undefined]]));
    });

    it('offers nothing to whoever may change nothing', async () => {
        installFetch({ 'GET /firms': ok(firms({ mayManage: false, without: [] })) });
        show(<FirmsSettings />);
        await row('Acme');
        expect(screen.queryByRole('button', { name: /New firm|Rename|Retire|People/ })).toBeNull();
    });

    it('adds one, says in the dialog that the name is taken, and renames and retires', async () => {
        const calls = installFetch({
            'GET /firms': ok(firms()),
            'POST /firms': refused(409, 'The workspace has a firm with this name already.'),
            'PATCH /firms/f-empty': ok(firms({ firms: [ACME, { ...EMPTY, name: 'Globex Ltd' }, OLD] })),
            'PATCH /firms/f-acme': ok(firms({ firms: [EMPTY, { ...ACME, retired: true }, OLD] })),
        });
        show(<FirmsSettings />);
        await row('Acme');
        await press('New firm');
        const dialog = await screen.findByRole('dialog');
        await userEvent.click(within(dialog).getByRole('button', { name: 'Add' }));
        expect(await within(dialog).findByRole('alert')).toHaveTextContent('Give it a name.');
        await userEvent.type(within(dialog).getByRole('textbox', { name: /Name/ }), 'acme');
        await userEvent.click(within(dialog).getByRole('button', { name: 'Add' }));
        expect(await within(dialog).findByText('The workspace has a firm with this name already.')).toBeInTheDocument();
        expect(within(dialog).getByRole('textbox', { name: /Name/ })).toHaveValue('acme');
        expect(await axe(dialog)).toHaveNoViolations();
        await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

        await press('Rename Globex');
        const name = within(await screen.findByRole('dialog')).getByRole('textbox', { name: /Name/ });
        expect(name).toHaveValue('Globex');
        await userEvent.type(name, ' Ltd');
        await press('Save');
        expect(await row('Globex Ltd')).toBeInTheDocument();
        await press('Retire Acme');
        await waitFor(() => expect(within(screen.getByText('Acme').closest('tr')!).getByText('Retired')).toBeInTheDocument());
        expect(mockToast.success).toHaveBeenCalledWith('Acme is retired. It is offered nowhere new, and work that waits on it goes on waiting.');
        expect(calls()).toEqual([
            ['POST', '/firms', { name: 'acme' }],
            ['PATCH', '/firms/f-empty', { name: 'Globex Ltd' }],
            ['PATCH', '/firms/f-acme', { retired: true }],
        ]);
    });

    it('takes a person out and puts in somebody who is in no firm', async () => {
        const left = { ...ACME, people: ACME.people.slice(1) };
        const calls = installFetch({
            'GET /firms': ok(firms()),
            'DELETE /firms/f-acme/people/u-1': ok(firms({ firms: [left, EMPTY, OLD] })),
            'PUT /firms/f-acme/people/u-7': ok(firms({ firms: [{ ...left, people: [...left.people, person('u-7', 'Gita', true)] }, EMPTY, OLD], without: [] })),
        });
        show(<FirmsSettings />);
        await row('Acme');
        await press('People of Acme');
        const dialog = await screen.findByRole('dialog');
        expect(within(dialog).getByRole('list', { name: 'People of Acme' })).toHaveTextContent(/AnaTake outBen \(guest\)Take out/);
        expect(await axe(dialog)).toHaveNoViolations();
        await userEvent.click(within(dialog).getByRole('button', { name: 'Take out Ana' }));
        await waitFor(() => expect(within(dialog).queryByRole('button', { name: 'Take out Ana' })).toBeNull());
        await userEvent.click(within(dialog).getByRole('combobox', { name: /Add somebody/ }));
        await userEvent.click(await screen.findByRole('option', { name: 'Gita (guest)' }));
        expect(await within(dialog).findByRole('button', { name: 'Take out Gita' })).toBeInTheDocument();
        expect(within(dialog).getByText('Everybody here is from a firm already.')).toBeInTheDocument();
        expect(calls().map((c) => c.slice(0, 2))).toEqual([['DELETE', '/firms/f-acme/people/u-1'], ['PUT', '/firms/f-acme/people/u-7']]);
    });
});

describe('the firm of somebody who is invited', () => {
    const guests = (more: Partial<ProjectGuestsData> = {}): ProjectGuestsData => ({
        projectId: 'p-1', on: true, canManage: true, levels: ['READ', 'COMMENT'], firms: [{ id: 'f-acme', name: 'Acme' }, { id: 'f-old', name: 'Initech', retired: true }],
        guests: [{ userId: 'u-2', name: 'Ben', email: 'ben@example.com', level: 'READ', firm: 'Acme', since: '2027-01-11T09:00:00.000Z', addedBy: 'Ana', isAway: false }],
        waiting: [{ inviteId: 'i-1', email: 'waits@example.com', level: 'READ', firm: 'Globex', expiresAt: '2027-02-01T09:00:00.000Z', opens: true }],
        ...more,
    });
    const page = () => show(<ProjectGuests project={{ id: 'p-1', name: 'Roof' }} initial={guests()} open />);

    it('stands beside each guest and each invitation, and is chosen of those the workspace works with', async () => {
        const calls = installFetch({ 'GET /projects/p-1/guests': ok(guests()), 'POST /projects/p-1/guest-invites': ok({ did: 'INVITED', emailSent: true, link: null, guests: guests() }) });
        page();
        expect(screen.getByRole('list', { name: 'Guests of this project' })).toHaveTextContent(/BenAcmeCan read/);
        expect(screen.getByRole('list', { name: 'Invitations nobody has accepted yet' })).toHaveTextContent(/waits@example\.comGlobexCan read/);
        await press('Invite a guest');
        await userEvent.type(await screen.findByLabelText('Email address'), 'gita@example.com');
        await userEvent.click(screen.getByRole('combobox', { name: /^Firm/ }));
        expect((await screen.findAllByRole('option')).map((o) => o.textContent)).toEqual(expect.arrayContaining(['None said', 'Acme']));
        expect(screen.queryByRole('option', { name: 'Initech' })).toBeNull();
        await userEvent.click(screen.getByRole('option', { name: 'Acme' }));
        await press('Invite');
        await waitFor(() => expect(calls()).toEqual([['POST', '/projects/p-1/guest-invites', { email: 'gita@example.com', level: 'READ', firmId: 'f-acme' }]]));
    });

    it('is added by its name where the workspace has no record of it yet, and nobody has to say one', async () => {
        const calls = installFetch({
            'GET /projects/p-1/guests': ok(guests()),
            'POST /firms': ok({ firmId: 'f-new', firms: firms() }),
            'POST /projects/p-1/guest-invites': ok({ did: 'INVITED', emailSent: true, link: null, guests: guests() }),
        });
        const { baseElement } = page();
        await press('Invite a guest');
        await userEvent.type(await screen.findByLabelText('Email address'), 'gita@example.com');
        await userEvent.click(screen.getByRole('combobox', { name: /^Firm/ }));
        await userEvent.keyboard('Soylent');
        await userEvent.click(await screen.findByRole('option', { name: 'Add the firm “Soylent”' }));
        await waitFor(() => expect(screen.getByRole('combobox', { name: /^Firm/ })).toHaveTextContent('Soylent'));
        expect(await axe(baseElement)).toHaveNoViolations();
        await press('Invite');
        await waitFor(() => expect(calls()).toHaveLength(2));
        expect(calls()).toEqual([['POST', '/firms', { name: 'Soylent' }], ['POST', '/projects/p-1/guest-invites', { email: 'gita@example.com', level: 'READ', firmId: 'f-new' }]]);
    });
});

it('speaks Bulgarian', async () => {
    mockLocale = 'bg';
    installFetch({ 'GET /firms': ok(firms()) });
    const { container } = show(<FirmsSettings />);
    expect(await row('Acme')).toHaveTextContent('Ana, Ben, Човек без име, Dana и още 2');
    expect(within(await row('Initech')).getByText('Архивирана')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Фирми' })).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
    await press('Хора от Acme');
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('list', { name: 'Хора от Acme' })).toHaveTextContent(/Ben \(гост\)/);
    expect(/[A-Za-z]{4,}/.exec(dialog.textContent!.replace(/Acme|Dana/g, ''))).toBeNull();
});
