/**
 * "I was just given access — check again" asks for the memberships afresh. It
 * used a plain session read, which answers from the token for its first five
 * minutes, so for somebody who had just signed in the button changed nothing.
 */
import * as React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NextIntlClientProvider } from 'next-intl';

import en from '../../messages/en.json';

const push = jest.fn();
jest.mock('next/navigation', () => ({ useRouter: () => ({ push, refresh: jest.fn() }) }));
jest.mock('next-auth/react', () => ({ getCsrfToken: async () => 'csrf' }));

import { RefreshAccessButton } from '@/app/no-tenant/RefreshAccessButton';

it('posts the session update before it opens the workspace picker', async () => {
    const fetchMock = jest.fn().mockResolvedValue({ ok: true });
    global.fetch = fetchMock as never;
    push.mockImplementation(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    render(
        <NextIntlClientProvider locale="en" messages={en}>
            <RefreshAccessButton />
        </NextIntlClientProvider>,
    );
    await userEvent.click(screen.getByRole('button', { name: en.noTenant.refreshAccess }));
    await waitFor(() => expect(push).toHaveBeenCalledWith('/tenants'));
    expect(fetchMock).toHaveBeenCalledWith('/api/auth/session', expect.objectContaining({ method: 'POST' }));
});
