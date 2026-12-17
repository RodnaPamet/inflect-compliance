/** @jest-environment jsdom */

/**
 * Infleqt Audit 3e (#6240) — a client user's bell, in the client frame.
 *
 * A Client reaches only `/t/<slug>/client/**` and the client API, so its bell
 * reads `/api/t/<slug>/client/notifications`, marks a row read with the one
 * write the client namespace admits for it (`POST …/:id/read`), opens each
 * notification's client page, and offers no link to the workspace inbox, a
 * page the Client is refused.
 */
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import * as React from 'react';

jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme-client' }),
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme-client/client',
    useSearchParams: () => new URLSearchParams(),
}));

import { NotificationsBell } from '@/components/layout/notifications-bell';

const fetchMock = jest.fn();
const ROW = {
    id: 'n1', type: 'EVIDENCE_REQUEST_UPDATE', title: 'Evidence requested', message: 'R-4 "Leaver list" was opened for you.',
    read: false, linkUrl: '/t/acme-client/client/requests/r4', createdAt: new Date().toISOString(),
};
const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body });

beforeEach(() => {
    fetchMock.mockReset();
    fetchMock.mockImplementation(async () => ok([ROW]));
    (global as unknown as { fetch: typeof fetchMock }).fetch = fetchMock;
});
afterEach(cleanup);

const calledUrls = () => fetchMock.mock.calls.map(([url]) => String(url));

describe("a client user's bell", () => {
    it('reads the client namespace, never the workspace notifications', async () => {
        render(<NotificationsBell client />);
        await waitFor(() => expect(fetchMock).toHaveBeenCalled());
        expect(calledUrls()).toContain('/api/t/acme-client/client/notifications');
        expect(calledUrls()).not.toContain('/api/t/acme-client/notifications');
    });

    it('marks read with a POST to the read route, and opens the client page', async () => {
        const user = userEvent.setup();
        render(<NotificationsBell client />);
        await waitFor(() => expect(fetchMock).toHaveBeenCalled());
        await user.click(screen.getByTestId('top-chrome-notifications-bell'));
        const row = await screen.findByTestId('notification-row-n1');
        expect(row.getAttribute('href')).toBe('/t/acme-client/client/requests/r4');

        await user.click(await screen.findByTestId('notifications-mark-all-read'));
        await waitFor(() =>
            expect(fetchMock).toHaveBeenCalledWith(
                '/api/t/acme-client/client/notifications/n1/read',
                expect.objectContaining({ method: 'POST', body: '{}' }),
            ),
        );
    });

    it('offers no link to the workspace inbox', async () => {
        const user = userEvent.setup();
        render(<NotificationsBell client />);
        await waitFor(() => expect(fetchMock).toHaveBeenCalled());
        await user.click(screen.getByTestId('top-chrome-notifications-bell'));
        await screen.findByTestId('notification-row-n1');
        expect(screen.queryByTestId('notifications-view-all')).toBeNull();
    });
});
