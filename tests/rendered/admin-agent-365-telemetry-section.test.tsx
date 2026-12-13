/**
 * The OWNER's switch for sending agent runs to Microsoft Agent 365 on
 * Admin → AI features (#6338).
 *
 * What reaches the DOM, against the real `messages/en.json`:
 *   - nothing at all for a workspace with no Agent 365 connection that has not
 *     turned it on;
 *   - the terms in plain words, and "Turn on" disabled until the owner ticks
 *     the acknowledgement; the PUT then carries `acknowledged: true`;
 *   - turning it off is one click and carries no acknowledgement;
 *   - the notices for two connections and for no registered agent.
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import * as React from 'react';

jest.mock('next-intl', () => {
    const en = require('../../messages/en.json');
    return {
        useTranslations: (ns?: string) => (key: string) => {
            const dotted = ns ? `${ns}.${key}` : key;
            let cur: unknown = en;
            for (const part of dotted.split('.')) {
                cur = (cur as Record<string, unknown> | undefined)?.[part];
            }
            return typeof cur === 'string' ? cur : dotted;
        },
    };
});

jest.mock('@/lib/tenant-context-provider', () => ({
    useTenantApiUrl: () => (path: string) => `/api/t/acme${path}`,
}));

const mutate = jest.fn(async () => undefined);
const swrState: { data: unknown; isLoading: boolean; error: unknown; mutate: typeof mutate } = {
    data: undefined,
    isLoading: false,
    error: undefined,
    mutate,
};
jest.mock('@/lib/hooks/use-tenant-swr', () => ({ useTenantSWR: () => swrState }));

import { Agent365TelemetrySection } from '@/app/t/[tenantSlug]/(app)/admin/ai-features/Agent365TelemetrySection';

const NONE_RECENT = { sent: 0, notSent: 0, lastProblem: null };
const OFF = { enabled: false, acknowledgedAt: null, connection: 'CONNECTED', activeIdentities: 1, pendingExports: 0, recent: NONE_RECENT };

const reply = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body });
const fetchMock = jest.fn();
beforeEach(() => {
    swrState.data = { setting: OFF };
    swrState.error = undefined;
    mutate.mockClear();
    fetchMock.mockReset();
    fetchMock.mockResolvedValue(reply(200, { setting: OFF }));
    (global as unknown as { fetch: typeof fetchMock }).fetch = fetchMock;
});

describe('Agent365TelemetrySection', () => {
    it('renders nothing for a workspace with no Agent 365 connection', () => {
        swrState.data = { setting: { ...OFF, connection: 'NONE' } };
        const { container } = render(<Agent365TelemetrySection />);
        expect(container).toBeEmptyDOMElement();
    });

    it('says what is sent, and will not turn on until the owner acknowledges it', async () => {
        render(<Agent365TelemetrySection />);
        const terms = screen.getByTestId('agent-365-telemetry-terms');
        expect(terms.textContent).toMatch(/not retained by Inflect/);
        expect(terms.textContent).toMatch(/your own Microsoft tenant/);
        const toggle = screen.getByTestId('agent-365-telemetry-toggle');
        expect(toggle).toHaveTextContent('Turn on');
        expect(toggle).toBeDisabled();

        fireEvent.click(screen.getByRole('checkbox'));
        expect(toggle).not.toBeDisabled();
        fireEvent.click(toggle);
        await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
        const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
        expect(url).toBe('/api/t/acme/admin/agent-365-telemetry');
        expect(init.method).toBe('PUT');
        expect(JSON.parse(String(init.body))).toEqual({ enabled: true, acknowledged: true });
        await waitFor(() => expect(mutate).toHaveBeenCalled());
    });

    it('turns off in one click, without an acknowledgement', async () => {
        swrState.data = { setting: { ...OFF, enabled: true } };
        render(<Agent365TelemetrySection />);
        expect(screen.queryByRole('checkbox')).toBeNull();
        fireEvent.click(screen.getByTestId('agent-365-telemetry-toggle'));
        await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
        expect(JSON.parse(String((fetchMock.mock.calls[0] as [string, RequestInit])[1].body))).toEqual({ enabled: false });
    });

    it('can still be turned off after the connection is gone', () => {
        swrState.data = { setting: { ...OFF, enabled: true, connection: 'NONE' } };
        render(<Agent365TelemetrySection />);
        expect(screen.getByTestId('agent-365-telemetry-disconnected')).toBeInTheDocument();
        expect(screen.getByTestId('agent-365-telemetry-toggle')).not.toBeDisabled();
    });

    it('warns of two connections, and of no registered agent', () => {
        swrState.data = { setting: { ...OFF, connection: 'AMBIGUOUS' } };
        const { unmount } = render(<Agent365TelemetrySection />);
        expect(screen.getByTestId('agent-365-telemetry-ambiguous')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('checkbox'));
        expect(screen.getByTestId('agent-365-telemetry-toggle')).toBeDisabled();
        unmount();
        swrState.data = { setting: { ...OFF, enabled: true, activeIdentities: 0 } };
        render(<Agent365TelemetrySection />);
        expect(screen.getByTestId('agent-365-telemetry-no-identities')).toBeInTheDocument();
    });

    it('shows the server refusal when the change is refused', async () => {
        fetchMock.mockResolvedValue(reply(409, { error: { message: 'Exactly one connection.' } }));
        render(<Agent365TelemetrySection />);
        fireEvent.click(screen.getByRole('checkbox'));
        fireEvent.click(screen.getByTestId('agent-365-telemetry-toggle'));
        expect(await screen.findByTestId('agent-365-telemetry-save-failed')).toBeInTheDocument();
    });

    it('says why runs were not sent, in words, for a missing permission', () => {
        swrState.data = {
            setting: {
                ...OFF,
                enabled: true,
                recent: { sent: 3, notSent: 2, lastProblem: { status: 'REFUSED', reason: 'MISSING_OTELWRITE_ROLE', at: '2026-12-13T00:00:00.000Z' } },
            },
        };
        render(<Agent365TelemetrySection />);
        expect(screen.getByTestId('agent-365-telemetry-recent')).toBeInTheDocument();
        expect(screen.getByTestId('agent-365-telemetry-problem').textContent).toMatch(/Agent365\.Observability\.OtelWrite/);
    });

    it('names an unknown reason by its code only', () => {
        swrState.data = {
            setting: { ...OFF, enabled: true, recent: { sent: 0, notSent: 1, lastProblem: { status: 'REJECTED', reason: 'BAD_REQUEST', at: '2026-12-13T00:00:00.000Z' } } },
        };
        render(<Agent365TelemetrySection />);
        expect(screen.getByTestId('agent-365-telemetry-problem').textContent).toMatch(/Microsoft did not accept a run/);
    });
});
