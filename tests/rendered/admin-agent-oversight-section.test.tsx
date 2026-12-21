/**
 * The Owner's agent oversight switches on Admin → AI features (round 15).
 *
 * What reaches the DOM, against the real `messages/en.json`:
 *   - each of the five switches renders with its own name and its state;
 *   - a button offers the opposite of the state it shows;
 *   - pressing one sends ONLY that switch, so two owners changing different
 *     switches do not overwrite each other;
 *   - a refusal is shown, not swallowed;
 *   - agent memory, Step 8: the keep period for replaced memories shows the
 *     stored choice among 0, 7, 30 and 90 days, and a choice sends only itself.
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import * as React from 'react';

jest.mock('next-intl', () => {
    const en = require('../../messages/en.json');
    return {
        useTranslations: (ns?: string) => (key: string, values?: Record<string, unknown>) => {
            const dotted = ns ? `${ns}.${key}` : key;
            let cur: unknown = en;
            for (const part of dotted.split('.')) {
                cur = (cur as Record<string, unknown> | undefined)?.[part];
            }
            if (typeof cur !== 'string') return dotted;
            return cur.replace(/\{(\w+)\}/g, (m, name: string) => (values && name in values ? String(values[name]) : m));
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

import { AgentOversightSection } from '@/app/t/[tenantSlug]/(app)/admin/ai-features/AgentOversightSection';

const DEFAULTS = {
    composeNeedsSecondApprover: true,
    exactParameterEditNeedsSecondApprover: false,
    auditorReadsDecisionLog: false,
    auditorReadsReceipts: false,
    auditorReadsQuarantine: false,
    agentMemoryEnabled: false,
    agentMemoryReplacedKeepDays: 0,
};

const fetchMock = jest.fn();
beforeEach(() => {
    swrState.data = { settings: DEFAULTS };
    swrState.error = undefined;
    mutate.mockClear();
    fetchMock.mockReset();
    (global as unknown as { fetch: typeof fetchMock }).fetch = fetchMock;
});

describe('AgentOversightSection', () => {
    it('renders every switch with its name and state', () => {
        render(<AgentOversightSection />);
        expect(screen.getByText('A second person approves composed requests')).toBeInTheDocument();
        expect(screen.getByText('Auditors can read quarantined proposals')).toBeInTheDocument();
        expect(screen.getByTestId('agent-oversight-composeNeedsSecondApprover')).toHaveTextContent('On');
        expect(screen.getByTestId('agent-oversight-auditorReadsReceipts')).toHaveTextContent('Off');
        expect(screen.getByTestId('agent-oversight-toggle-composeNeedsSecondApprover')).toHaveTextContent('Turn off');
        expect(screen.getByTestId('agent-oversight-toggle-auditorReadsReceipts')).toHaveTextContent('Turn on');
    });

    it('puts each switch on its own line on a phone (the shared setting row)', () => {
        render(<AgentOversightSection />);
        // A hand-rolled `justify-between` row pushed the button off a 360 px
        // screen. The shared row stacks it below `sm` (#5874).
        const toggle = screen.getByTestId('agent-oversight-toggle-composeNeedsSecondApprover');
        expect(toggle.closest('[data-slot="setting-row-control"]')).not.toBeNull();
        expect(screen.getByTestId('agent-oversight-composeNeedsSecondApprover')).toContainElement(toggle);
    });

    it('sends only the switch that was pressed', async () => {
        fetchMock.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({}) });
        render(<AgentOversightSection />);
        fireEvent.click(screen.getByTestId('agent-oversight-toggle-auditorReadsReceipts'));
        await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
        const [url, init] = fetchMock.mock.calls[0] as [string, { method: string; body: string }];
        expect(url).toBe('/api/t/acme/admin/agent-oversight');
        expect(init.method).toBe('PUT');
        expect(JSON.parse(init.body)).toEqual({ auditorReadsReceipts: true });
        await waitFor(() => expect(mutate).toHaveBeenCalled());
    });

    it('shows a refusal', async () => {
        fetchMock.mockResolvedValueOnce({
            ok: false,
            status: 403,
            json: async () => ({ error: { message: 'Only an owner can view or change the agent oversight settings.' } }),
        });
        render(<AgentOversightSection />);
        fireEvent.click(screen.getByTestId('agent-oversight-toggle-composeNeedsSecondApprover'));
        expect(await screen.findByTestId('agent-oversight-save-failed')).toBeInTheDocument();
        expect(mutate).not.toHaveBeenCalled();
    });

    it('a load failure renders the error state, not five dead buttons', () => {
        swrState.data = undefined;
        swrState.error = new Error('boom');
        render(<AgentOversightSection />);
        expect(screen.getByText('Couldn’t load the agent oversight settings.')).toBeInTheDocument();
        expect(screen.queryByTestId('agent-oversight-toggle-composeNeedsSecondApprover')).toBeNull();
    });

    describe('the keep period for replaced memories (agent memory, Step 8)', () => {
        it('offers the four choices and marks the stored one', () => {
            swrState.data = { settings: { ...DEFAULTS, agentMemoryReplacedKeepDays: 30 } };
            render(<AgentOversightSection />);
            const row = screen.getByTestId('agent-oversight-agentMemoryReplacedKeepDays');
            expect(row).toHaveTextContent('Keep replaced memories for');
            const radios = Array.from(row.querySelectorAll('[role="radio"]'));
            expect(radios.map((r) => r.textContent)).toEqual(['Next sweep', '7 days', '30 days', '90 days']);
            expect(radios.find((r) => r.getAttribute('aria-checked') === 'true')?.textContent).toBe('30 days');
        });

        it('sends only the keep period, as a number', async () => {
            fetchMock.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({}) });
            render(<AgentOversightSection />);
            const row = screen.getByTestId('agent-oversight-agentMemoryReplacedKeepDays');
            const seven = Array.from(row.querySelectorAll('[role="radio"]')).find((r) => r.textContent === '7 days')!;
            fireEvent.click(seven);
            await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
            const [, init] = fetchMock.mock.calls[0] as [string, { method: string; body: string }];
            expect(init.method).toBe('PUT');
            expect(JSON.parse(init.body)).toEqual({ agentMemoryReplacedKeepDays: 7 });
        });

        it('choosing the stored value sends nothing', () => {
            render(<AgentOversightSection />);
            const row = screen.getByTestId('agent-oversight-agentMemoryReplacedKeepDays');
            const next = Array.from(row.querySelectorAll('[role="radio"]')).find((r) => r.textContent === 'Next sweep')!;
            fireEvent.click(next);
            expect(fetchMock).not.toHaveBeenCalled();
        });
    });
});
