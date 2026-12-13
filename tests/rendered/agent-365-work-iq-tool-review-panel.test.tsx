/**
 * READING WORK IQ'S TOOLS WITH YOUR OWN SIGN-IN, rendered (Agent 365 Step 5b2).
 *
 *   1. With no list on hand it explains the sign-in and offers it.
 *   2. With a list on hand it says when it was read and until when it can be
 *      approved from, and offers to read again.
 *   3. Sign-in POSTs for the connection and sends the browser to the URL the
 *      server returned; a refusal shows the server's sentence and leaves.
 *   4. The callback's outcome is one sentence; an unknown one reads as a
 *      failed exchange.
 */
import * as React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

jest.mock('next-intl', () => {
    const en = require('../../messages/en.json');
    const make = (ns: string) => {
        const dict = ns.split('.').reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined), en) ?? {};
        return (key: string, values?: Record<string, string | number>) => {
            const v = key.split('.').reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined), dict);
            if (typeof v !== 'string') return key;
            return values ? v.replace(/\{(\w+)\}/g, (m, name) => (name in values ? String(values[name]) : m)) : v;
        };
    };
    return { useTranslations: (ns: string) => make(ns), useLocale: () => 'en' };
});

jest.mock('@/lib/tenant-context-provider', () => ({
    useTenantApiUrl: () => (path: string) => `/api/t/acme${path}`,
}));

const assign = jest.fn();
jest.mock('@/app/t/[tenantSlug]/(app)/agents/[agentId]/tabs/leave-for-microsoft', () => ({
    leaveForMicrosoft: (url: string) => assign(url),
}));

import { WorkIqToolReviewPanel } from '@/app/t/[tenantSlug]/(app)/agents/external-tools/WorkIqToolReviewPanel';

function mockFetch(body: unknown, ok = true) {
    const calls: Array<{ url: string; method?: string }> = [];
    global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
        calls.push({ url, method: init?.method });
        return { ok, json: async () => body } as Response;
    }) as unknown as typeof fetch;
    return calls;
}

beforeEach(() => assign.mockReset());

describe('WorkIqToolReviewPanel', () => {
    it('explains and offers the sign-in when no list is on hand', () => {
        render(<WorkIqToolReviewPanel connectionId="conn_1" needsSignIn toolList={null} />);
        expect(screen.getByText(/your sign-in is not kept/)).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Sign in with Microsoft to read the tools' })).toBeInTheDocument();
        expect(screen.queryByTestId('work-iq-tool-list-read')).toBeNull();
    });

    it('says when the list was read and until when it can be approved from', () => {
        render(
            <WorkIqToolReviewPanel
                connectionId="conn_1"
                needsSignIn={false}
                toolList={{ readAt: '2026-12-13T10:00:00.000Z', expiresAt: '2026-12-13T10:15:00.000Z' }}
            />,
        );
        expect(screen.getByTestId('work-iq-tool-list-read').textContent).toMatch(/You can approve tools from this list until/);
        expect(screen.getByRole('button', { name: 'Read the tools again' })).toBeInTheDocument();
    });

    it('starts the sign-in for its connection and leaves for Microsoft', async () => {
        const calls = mockFetch({ authorizeUrl: 'https://login.microsoftonline.com/x/authorize' });
        render(<WorkIqToolReviewPanel connectionId="conn 1" needsSignIn toolList={null} />);
        fireEvent.click(screen.getByRole('button', { name: 'Sign in with Microsoft to read the tools' }));
        await waitFor(() => expect(assign).toHaveBeenCalledWith('https://login.microsoftonline.com/x/authorize'));
        expect(calls).toEqual([
            { url: '/api/t/acme/admin/agents/external-tools/work-iq-review?connectionId=conn%201', method: 'POST' },
        ]);
    });

    it('shows the server\'s refusal and stays', async () => {
        mockFetch({ error: { message: 'Work IQ is not set up here.' } }, false);
        render(<WorkIqToolReviewPanel connectionId="conn_1" needsSignIn toolList={null} />);
        fireEvent.click(screen.getByRole('button', { name: 'Sign in with Microsoft to read the tools' }));
        expect(await screen.findByText('Work IQ is not set up here.')).toBeInTheDocument();
        expect(assign).not.toHaveBeenCalled();
    });

    it('words the outcome it was returned with, and reads an unknown one as a failed exchange', () => {
        const { rerender } = render(
            <WorkIqToolReviewPanel connectionId="conn_1" outcome="tools_read" needsSignIn={false} toolList={null} />,
        );
        expect(screen.getByTestId('work-iq-tool-review-outcome').textContent).toMatch(/were read with your Microsoft sign-in/);
        rerender(<WorkIqToolReviewPanel connectionId="conn_1" outcome="nonsense" needsSignIn={false} toolList={null} />);
        expect(screen.getByTestId('work-iq-tool-review-outcome').textContent).toMatch(/did not issue a usable Work IQ token/);
    });
});
