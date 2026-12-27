/** @jest-environment jsdom */

/**
 * Public links as the people of a workspace meet them (Islestone module 8.4e), rendered
 * in both languages:
 *
 *   1. A project's page: nothing at all where there is nothing to say; "Public until …" to
 *      everybody who reads it; the dialog tells a reader and offers them nothing.
 *   2. The dialog of whoever may share: what will be seen, a last day, one POST; the
 *      address in that moment, with a way to copy it, and gone when the dialog closes; a
 *      refusal is said where the button is; a new link in the place of the old; ending one
 *      is asked twice.
 *   3. A page's page says it beside its title, and offers the same dialog.
 *   4. The settings: the switch on the version read; turning it off while something is
 *      public is asked twice; what is public now leads to where it is ended; whoever may
 *      not change it is told who may; a deployment without public links reads nothing.
 */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { axe } from 'jest-axe';
import * as React from 'react';
import { Toaster } from 'sonner';
import { SWRConfig } from 'swr';

let mockLocale: 'en' | 'bg' = 'en';
jest.mock('next-intl', () => jest.requireActual('../helpers/pm-intl-mock').pmIntlMock(() => mockLocale));
jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), back: jest.fn(), forward: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/pm/projects/WEB',
    useSearchParams: () => new URLSearchParams(),
}));
jest.mock('@/components/pm/pages/editor/PageBodySlot', () => ({ PageBodySlot: () => null }));
jest.mock('@/components/pm/pages/comments/PageCommentsPanel', () => ({ __esModule: true, default: () => null }));

import { PageView } from '@/components/pm/pages/PageView';
import { ProjectPublicLink } from '@/components/pm/public-links/ProjectPublicLink';
import { PublicLinksSettings } from '@/components/pm/settings/PublicLinksSettings';
import { getPermissionsForRole } from '@/lib/permissions';
import type { PageDetail } from '@/lib/pm/pages/types';
import type { PublicLinkData, PublicLinkSettingsData, PublicLinkState } from '@/lib/pm/public-links/types';
import { TenantProvider } from '@/lib/tenant-context-provider';

import bg from '../../messages/bg.json';

interface Call {
    method: string;
    path: string;
    body: unknown;
    ifMatch: string | null;
}
type Answers = Record<string, { status?: number; body: unknown }>;
function installFetch(answers: Answers): Call[] {
    const calls: Call[] = [];
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = String(input).replace(/^.*\/api\/t\/acme/, '');
        const method = init?.method ?? 'GET';
        calls.push({ method, path, body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined, ifMatch: new Headers(init?.headers).get('If-Match') });
        const { status = 200, body } = answers[`${method} ${path}`] ?? { status: 404, body: { error: { code: 'NOT_FOUND', message: `no answer for ${method} ${path}` } } };
        const text = JSON.stringify(body);
        return { ok: status < 400, status, url: path, headers: new Headers(), json: async () => JSON.parse(text), text: async () => text } as Response;
    }) as unknown as typeof fetch;
    return calls;
}
const sent = (calls: Call[], method: string) => calls.filter((c) => c.method === method);
const savedFetch = global.fetch;
afterAll(() => {
    global.fetch = savedFetch;
});
beforeEach(() => {
    mockLocale = 'en';
});

function show(ui: React.ReactElement, locale: 'en' | 'bg' = 'en') {
    mockLocale = locale;
    return render(
        <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
            <TenantProvider
                value={{
                    userId: 'u-ana',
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

const LINK: PublicLinkData = { lastDay: '2027-04-30', madeAt: '2027-03-01T09:00:00.000Z', madeBy: 'Ana', lastOpenedOn: null };
const DAYS = { today: '2027-03-31', suggested: '2027-04-30', latest: '2028-03-30' };
const MAY: PublicLinkState = { link: null, mayShare: true, days: DAYS };
const PATH = '/pm/projects/p-1/public-link';
const ADDRESS = `https://app.example.com/pm-share/${'k'.repeat(43)}`;
const project = (state: PublicLinkState) => <ProjectPublicLink projectId="p-1" projectName="Website" state={state} />;
const dialog = () => screen.findByRole('dialog');

describe("a project's page", () => {
    it('says nothing where there is no link and the reader may make none', () => {
        const { container } = show(project({ link: null, mayShare: false, days: null }));
        expect(container.querySelector('main')).toBeEmptyDOMElement();
    });

    it.each([
        ['en', 'Public until 30 Apr 2027', 'Anyone who has the link can see this until 30 Apr 2027', 'An Owner or Admin of the module can revoke it.'],
        ['bg', null, null, 'Собственик или администратор на модула може да я прекрати.'],
    ] as const)('tells everybody who reads it that it is public, and offers them nothing (%s)', async (locale, label, standing, whoMay) => {
        show(project({ link: LINK, mayShare: false, days: null }), locale);
        const button = screen.getByRole('button');
        if (label) expect(button).toHaveTextContent(label);
        fireEvent.click(button);
        const box = await dialog();
        if (standing) expect(box).toHaveTextContent(standing);
        expect(box).toHaveTextContent('Ana');
        expect(box).toHaveTextContent(whoMay);
        expect(within(box).queryByRole('button', { name: /link|връзка/i })).toBeNull();
        expect(await axe(box)).toHaveNoViolations();
    });
});

describe('sharing', () => {
    it.each(['en', 'bg'] as const)('makes a link to a chosen day, shows the address this once, and forgets it (%s)', async (locale) => {
        const calls = installFetch({ [`POST ${PATH}`]: { status: 201, body: { link: { ...LINK, lastDay: '2027-04-30' }, address: ADDRESS } } });
        show(project(MAY), locale);
        fireEvent.click(screen.getByRole('button', { name: locale === 'en' ? 'Share with a link' : 'Споделяне с връзка' }));
        const box = await dialog();
        // What an outsider will see is said before anything is made.
        expect(box).toHaveTextContent(locale === 'en' ? 'Work items, people and comments stay here.' : 'Работните елементи, хората и коментарите остават тук.');
        expect(await axe(box)).toHaveNoViolations();
        fireEvent.click(within(box).getByRole('button', { name: locale === 'en' ? 'Make the link' : 'Създаване на връзката' }));

        const shown = await screen.findByTestId('pm-public-link-address');
        expect(shown).toHaveTextContent(ADDRESS);
        expect(within(shown).getByRole('link')).toHaveAttribute('href', ADDRESS);
        expect(sent(calls, 'POST')).toEqual([{ method: 'POST', path: PATH, body: { lastDay: '2027-04-30' }, ifMatch: null }]);
        // The form that was accepted has gone, and has not taken the address with it.
        await act(async () => new Promise((r) => setTimeout(r, 50)));
        expect(screen.getByTestId('pm-public-link-address')).toBeInTheDocument();
        expect(await axe(await dialog())).toHaveNoViolations();

        fireEvent.click(screen.getByRole('button', { name: locale === 'en' ? 'Done' : 'Готово' }));
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
        const button = screen.getByRole('button', { name: locale === 'en' ? /^Public until/ : /^Публично до/ });
        fireEvent.click(button);
        const again = await dialog();
        expect(again).toHaveTextContent(locale === 'en' ? 'Nobody has opened it yet.' : 'Още никой не я е отварял.');
        expect(document.body.innerHTML).not.toContain(ADDRESS);
    });

    it('says a refusal in the dialog, which stays, and makes a second attempt with the same day', async () => {
        const refused = { status: 409, body: { error: { code: 'CONFLICT', message: 'An archived project cannot have a public link.', details: { reason: 'PROJECT_ARCHIVED' } } } };
        const calls = installFetch({ [`POST ${PATH}`]: refused });
        show(project(MAY));
        fireEvent.click(screen.getByRole('button', { name: 'Share with a link' }));
        const box = await dialog();
        fireEvent.click(within(box).getByRole('button', { name: 'Make the link' }));
        expect(await within(box).findByText('An archived project cannot have a public link.')).toBeInTheDocument();
        expect(screen.queryByTestId('pm-public-link-address')).toBeNull();
        fireEvent.click(within(box).getByRole('button', { name: 'Make the link' }));
        await waitFor(() => expect(sent(calls, 'POST')).toHaveLength(2));
        expect(sent(calls, 'POST')[1]!.body).toEqual({ lastDay: DAYS.suggested });
    });

    it('puts a new link in the place of the old one, and ends one only when asked twice', async () => {
        const calls = installFetch({ [`DELETE ${PATH}`]: { body: { ended: true } } });
        show(project({ ...MAY, link: LINK }));
        fireEvent.click(screen.getByRole('button', { name: /^Public until/ }));
        const box = await dialog();
        expect(box).toHaveTextContent('the old address stops working');
        expect(within(box).getByRole('button', { name: 'Make a new link' })).toBeInTheDocument();
        fireEvent.click(within(box).getByRole('button', { name: 'Revoke the link' }));
        const sure = await screen.findByRole('dialog', { name: 'Revoke this link?' });
        expect(sent(calls, 'DELETE')).toEqual([]);
        fireEvent.click(within(sure).getByRole('button', { name: 'Revoke the link' }));
        await waitFor(() => expect(sent(calls, 'DELETE')).toHaveLength(1));
        // The page says at once that nothing is public.
        expect(await screen.findByRole('button', { name: 'Share with a link' })).toBeInTheDocument();
        expect(screen.queryByText(/^Public until/)).toBeNull();
    });
});

describe("a page's own page", () => {
    const at = '2027-03-01T10:00:00.000Z';
    const DETAIL: PageDetail = {
        page: { id: 'pg-1', projectId: 'p-1', parentId: null, kind: 'TEXT', canvasKind: null, title: 'Goals', version: 4, createdByUserId: 'u-ada', createdAt: at, updatedAt: at, contentUpdatedAt: null },
        scope: { kind: 'project', projectId: 'p-1', keyPrefix: 'WEB', name: 'Website', archived: false },
        ancestors: [],
        level: 1,
        subpageFits: true,
        children: { pages: [], nextAfter: null },
        affordances: { view: true, create: false, edit: false, delete: false },
    };
    const page = (publicLink: PublicLinkState | null) => <PageView initialDetail={DETAIL} trees={[]} publicLink={publicLink} />;

    it('says that it is public beside its title, and offers the dialog', async () => {
        const calls = installFetch({ 'POST /pm/pages/pg-1/public-link': { status: 201, body: { link: LINK, address: ADDRESS } } });
        show(page({ ...MAY, link: LINK }));
        expect(screen.getByText('Public until 30 Apr 2027')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Public link' }));
        const box = await screen.findByRole('dialog', { name: 'Public link: Goals' });
        expect(box).toHaveTextContent('Subpages, attached files and comments stay here.');
        fireEvent.click(within(box).getByRole('button', { name: 'Make a new link' }));
        expect(await screen.findByTestId('pm-public-link-address')).toHaveTextContent(ADDRESS);
        expect(sent(calls, 'POST')).toHaveLength(1);
    });

    it('says nothing of public links where there is nothing to say', () => {
        installFetch({});
        show(page(null));
        expect(screen.queryByText(/public/i)).toBeNull();
    });
});

describe('the settings', () => {
    const LINKS = '/pm/public-links';
    const data = (over: Partial<PublicLinkSettingsData> = {}): PublicLinkSettingsData => ({
        linksOn: true,
        version: 3,
        mayChange: true,
        links: [
            { ...LINK, id: 'l1', shows: 'roadmap', name: 'Website', path: '/pm/projects/WEB' },
            { ...LINK, id: 'l2', shows: 'page', name: 'Goals', path: '/pm/pages/pg-1', madeBy: null, lastOpenedOn: '2027-03-30' },
        ],
        ...over,
    });
    const OFF = data({ linksOn: false, version: 0, links: [] });
    const toggle = () => screen.findByRole('switch');

    it.each(['en', 'bg'] as const)('lists what is public now, each leading to where it is ended (%s)', async (locale) => {
        installFetch({ [`GET ${LINKS}`]: { body: data() } });
        const { container } = show(<PublicLinksSettings open />, locale);
        expect(await toggle()).toBeChecked();
        expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(locale === 'en' ? 'Public links' : 'Публични връзки');
        const rows = within(screen.getByRole('region', { name: locale === 'en' ? 'Public now' : 'Публично в момента' })).getAllByRole('listitem');
        expect(rows.map((r) => within(r).getByRole('link').getAttribute('href'))).toEqual(['/t/acme/pm/projects/WEB', '/t/acme/pm/pages/pg-1']);
        expect(rows[0]).toHaveTextContent(locale === 'en' ? 'Made by Ana' : 'Създадена от Ana');
        expect(rows[1]).toHaveTextContent(locale === 'en' ? 'Last opened' : 'Последно отворена');
        expect(await axe(container)).toHaveNoViolations();
    });

    // The server refuses If-Match "0" (`expectedVersionFrom`), so a workspace that never saved this names no version.
    it('is turned on by an Owner at once, for the first time with no version to name', async () => {
        const calls = installFetch({ [`GET ${LINKS}`]: { body: OFF }, [`PUT ${LINKS}`]: { body: data({ version: 1, links: [] }) } });
        show(<PublicLinksSettings open />);
        expect(await toggle()).not.toBeChecked();
        expect(screen.queryByText('Public now')).toBeNull();
        fireEvent.click(await toggle());
        await waitFor(() => expect(sent(calls, 'PUT')).toEqual([{ method: 'PUT', path: LINKS, body: { linksOn: true }, ifMatch: null }]));
        expect(await screen.findByText('Public links are on.')).toBeInTheDocument();
        expect(await screen.findByText('Nothing is public.')).toBeInTheDocument();
    });

    it('asks twice before turning off what is public, and says how many links stop', async () => {
        const calls = installFetch({ [`GET ${LINKS}`]: { body: data() }, [`PUT ${LINKS}`]: { body: data({ linksOn: false, version: 4, links: [] }) } });
        show(<PublicLinksSettings open />);
        fireEvent.click(await toggle());
        const sure = await dialog();
        expect(sure).toHaveTextContent('2 links stop working at once.');
        expect(sent(calls, 'PUT')).toEqual([]);
        fireEvent.click(within(sure).getByRole('button', { name: 'Revoke all and turn off' }));
        await waitFor(() => expect(sent(calls, 'PUT')).toEqual([{ method: 'PUT', path: LINKS, body: { linksOn: false }, ifMatch: '"3"' }]));
        expect(await screen.findByText('Public links are off. None opens any more.')).toBeInTheDocument();
    });

    it('tells whoever may not change it who may', async () => {
        const calls = installFetch({ [`GET ${LINKS}`]: { body: data({ mayChange: false }) } });
        show(<PublicLinksSettings open />);
        expect(await toggle()).toBeDisabled();
        expect(screen.getByText('Only an Owner of the module can change this.')).toBeInTheDocument();
        fireEvent.click(await toggle());
        expect(sent(calls, 'PUT')).toEqual([]);
    });

    it('says that a deployment has none, and asks nothing', () => {
        const calls = installFetch({});
        show(<PublicLinksSettings open={false} />);
        expect(screen.getByText(/not switched on for this deployment/)).toBeInTheDocument();
        expect(screen.queryByRole('switch')).toBeNull();
        expect(calls).toEqual([]);
    });
});

it('calls a work item in Bulgarian what the module calls it everywhere', () => {
    expect(bg.modules.pm.publicLinks.view.reference.workItem).toBe('работен елемент');
    expect(JSON.stringify(bg.modules.pm.publicLinks)).not.toMatch(/работн\S* задач/i);
});
