/** @jest-environment jsdom */

/**
 * Infleqt Audit 3e part 2 (#6240; owner decisions 75 and 76) — a client
 * user's email settings, opened from the requests page header.
 *
 * The dialog reads the caller's own Monday summary switch from the client
 * namespace when it opens, and each flip POSTs the new choice there (the one
 * write the namespace admits for it). A failed read or save says so rather
 * than showing a switch that may not match what is stored.
 */
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import * as React from 'react';

jest.mock('next/navigation', () => ({
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), prefetch: jest.fn(), back: jest.fn() }),
    usePathname: () => '/t/acme-client/client',
    useSearchParams: () => new URLSearchParams(),
    useParams: () => ({ tenantSlug: 'acme-client' }),
}));

import { ClientEmailSettings } from '@/components/client/ClientEmailSettings';

const URL = '/api/t/acme-client/client/notification-settings';
const fetchMock = jest.fn();
const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body });

beforeEach(() => {
    fetchMock.mockReset();
    (global as unknown as { fetch: typeof fetchMock }).fetch = fetchMock;
});
afterEach(cleanup);

async function openDialog() {
    const user = userEvent.setup();
    render(<ClientEmailSettings tenantSlug="acme-client" />);
    await user.click(screen.getByRole('button', { name: 'Email settings' }));
    return user;
}

describe("a client user's email settings", () => {
    it('reads nothing until opened, then shows the stored choice', async () => {
        fetchMock.mockResolvedValue(ok({ weeklySummary: true }));
        render(<ClientEmailSettings tenantSlug="acme-client" />);
        expect(fetchMock).not.toHaveBeenCalled();
        cleanup();

        await openDialog();
        const toggle = await screen.findByRole('switch');
        await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('true'));
        expect(fetchMock).toHaveBeenCalledWith(URL, expect.objectContaining({ credentials: 'same-origin' }));
        expect(screen.getByText('Send me a summary every Monday')).toBeTruthy();
    });

    it('saves a flip with a POST to the client namespace, and shows what the server kept', async () => {
        fetchMock
            .mockResolvedValueOnce(ok({ weeklySummary: true }))
            .mockResolvedValueOnce(ok({ weeklySummary: false }));
        const user = await openDialog();
        const toggle = await screen.findByRole('switch');
        await waitFor(() => expect(toggle.hasAttribute('disabled')).toBe(false));
        await user.click(toggle);
        await waitFor(() =>
            expect(fetchMock).toHaveBeenCalledWith(
                URL,
                expect.objectContaining({ method: 'POST', body: JSON.stringify({ weeklySummary: false }) }),
            ),
        );
        await waitFor(() => expect(screen.getByRole('switch').getAttribute('aria-checked')).toBe('false'));
        expect(screen.getByText('No Monday summary')).toBeTruthy();
    });

    it('says so when the choice cannot be read, and offers no switch', async () => {
        fetchMock.mockResolvedValue({ ok: false, status: 404, json: async () => ({}) });
        await openDialog();
        expect(await screen.findByText('Your email settings could not be loaded.')).toBeTruthy();
        expect(screen.queryByRole('switch')).toBeNull();
    });

    it('says so when a flip is not saved, and keeps the stored choice', async () => {
        fetchMock
            .mockResolvedValueOnce(ok({ weeklySummary: true }))
            .mockResolvedValueOnce({ ok: false, status: 500, json: async () => ({}) });
        const user = await openDialog();
        const toggle = await screen.findByRole('switch');
        await waitFor(() => expect(toggle.hasAttribute('disabled')).toBe(false));
        await user.click(toggle);
        expect(await screen.findByText('Your choice could not be saved. Try again.')).toBeTruthy();
        expect(screen.getByRole('switch').getAttribute('aria-checked')).toBe('true');
    });
});
