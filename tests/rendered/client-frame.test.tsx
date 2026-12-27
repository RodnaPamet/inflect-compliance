/**
 * The Client's frame (Infleqt Audit 3a, #6236; owner decisions 57 to 60).
 *
 * The client company leads and the audit firm stands beside it as the
 * auditor; the header carries the language switch, a link to the person's
 * own account and a sign-out, and nothing of the auditor's product: no
 * sidebar, no assistant, no user menu. Since 3e it carries the shared bell in
 * its client mode; the bell's own behaviour is tested in
 * `notifications-bell-client.test.tsx`, so here it is a stand-in that records
 * the mode it was given.
 */
import { render, screen, within } from '@testing-library/react';

let mockLocale = 'en';
jest.mock('next-intl/server', () => {
    const { useTranslations: translatorFor } = jest.requireMock('next-intl') as {
        useTranslations: (ns: string) => unknown;
    };
    return { getTranslations: async (ns: string) => translatorFor(ns), getLocale: async () => mockLocale };
});
jest.mock('next/navigation', () => ({ useRouter: () => ({ refresh: jest.fn() }) }));
jest.mock('next-auth/react', () => ({ signOut: jest.fn() }));
jest.mock('@/components/layout/notifications-bell', () => ({
    NotificationsBell: ({ client }: { client?: boolean }) => (
        <div data-testid="notifications-bell" data-client={String(Boolean(client))} />
    ),
}));

const loadClientMock = jest.fn();
jest.mock('@/app/t/[tenantSlug]/client/load', () => ({
    loadClient: (...a: unknown[]) => loadClientMock(...a),
}));

import ClientLayout from '@/app/t/[tenantSlug]/client/layout';
import { auditClientHelpUrl } from '@/lib/edition/help-links';

async function renderFrame() {
    render(
        await ClientLayout({
            children: <div>page body</div>,
            params: Promise.resolve({ tenantSlug: 'acme-client' }),
        }),
    );
    return screen.getByRole('banner');
}

beforeEach(() => {
    mockLocale = 'en';
    loadClientMock.mockReset().mockResolvedValue({
        ctx: {},
        workspaceName: 'Acme Client Ltd',
        firmName: 'Acme Audit',
    });
});

describe('the client frame', () => {
    it('holds the page in a main landmark (3H)', async () => {
        await renderFrame();
        expect(screen.getByRole('main')).toHaveTextContent('page body');
    });

    it('reads the workspace of the URL, through the namespace’s own loader', async () => {
        await renderFrame();
        expect(loadClientMock).toHaveBeenCalledWith('acme-client');
    });

    it('leads with the client company, and names the firm beside it as the auditor', async () => {
        const header = await renderFrame();
        const company = within(header).getByText('Acme Client Ltd');
        expect(company.id).toBe('client-area-workspace');
        expect(within(header).getByText('Audited by Acme Audit').id).toBe('client-area-firm');
    });

    it('shows both names whole: a long one wraps, and is never cut on a phone (4UH)', async () => {
        await renderFrame();
        for (const id of ['client-area-workspace', 'client-area-firm']) {
            expect(document.getElementById(id)).toHaveClass('wrap-anywhere');
            expect(document.getElementById(id)).not.toHaveClass('truncate');
        }
    });

    it('names no firm when the workspace has no organization to name', async () => {
        loadClientMock.mockResolvedValue({ ctx: {}, workspaceName: 'Acme Client Ltd', firmName: null });
        const header = await renderFrame();
        expect(within(header).queryByText(/Audited by/)).toBeNull();
    });

    it('carries the language switch, the account link and a sign-out', async () => {
        const header = await renderFrame();
        expect(within(header).getByRole('radiogroup')).toBeInTheDocument();
        expect(within(header).getByRole('radio', { name: 'English' })).toBeInTheDocument();
        expect(within(header).getByRole('radio', { name: 'Български' })).toBeInTheDocument();
        const account = within(header).getByRole('link', { name: 'Account' });
        expect(account.getAttribute('href')).toBe('/account/profile');
        expect(within(header).getByRole('button', { name: 'Sign out' })).toBeInTheDocument();
    });

    it('carries the bell in its client mode, which reads the client namespace (3e)', async () => {
        const header = await renderFrame();
        expect(within(header).getByTestId('notifications-bell').getAttribute('data-client')).toBe('true');
    });

    it('holds nothing of the auditor’s product: one navigation link, to its own requests (3b), its help guides (5b) and the account', async () => {
        await renderFrame();
        const nav = screen.getByRole('navigation');
        expect(within(nav).getAllByRole('link').map((a) => a.getAttribute('href'))).toEqual(['/t/acme-client/client']);
        expect(screen.getAllByRole('link').map((a) => a.getAttribute('href'))).toEqual([
            '#main-content',
            '/t/acme-client/client',
            auditClientHelpUrl('en'),
            '/account/profile',
        ]);
        // The guides are on the public help site: a new tab, and no opener.
        const help = document.getElementById('client-area-help');
        expect(help).toHaveAttribute('target', '_blank');
        expect(help).toHaveAttribute('rel', 'noopener noreferrer');
        expect(screen.getByText('page body')).toBeInTheDocument();
    });

    it('opens the Bulgarian guides for a person reading in Bulgarian', async () => {
        mockLocale = 'bg';
        await renderFrame();
        expect(document.getElementById('client-area-help')).toHaveAttribute('href', auditClientHelpUrl('bg'));
    });
});
