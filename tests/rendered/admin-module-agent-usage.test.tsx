/**
 * Agents' use of each module on the AI features page (Inflect Business
 * P12.3c; U25): counts per module the workspace holds, nothing where it holds
 * none, and "at least" where the grant read was cut short.
 */
import * as React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';

const swr: { data: unknown; error: unknown; mutate: jest.Mock } = { data: undefined, error: undefined, mutate: jest.fn() };
jest.mock('@/lib/hooks/use-tenant-swr', () => ({ useTenantSWR: () => swr }));

import { ModuleAgentUsageSection } from '@/app/t/[tenantSlug]/(app)/admin/ai-features/ModuleAgentUsageSection';
import en from '../../messages/en.json';

const usage = en.admin.moduleAgentUsage;
const ZERO = { pending: 0, accepted: 0, rejected: 0, expired: 0, quarantined: 0, automatic: 0 };

afterEach(() => {
    swr.data = undefined;
    swr.error = undefined;
    swr.mutate.mockClear();
});

it('renders nothing while it reads, and where no module is held', () => {
    const { container, rerender } = render(<ModuleAgentUsageSection />);
    expect(container).toBeEmptyDOMElement();
    swr.data = { windowDays: 30, since: '2026-11-19T00:00:00.000Z', modules: [], truncated: false };
    rerender(<ModuleAgentUsageSection />);
    expect(container).toBeEmptyDOMElement();
});

it('shows each held module’s tools, agents, calls and proposals', () => {
    swr.data = {
        windowDays: 30,
        since: '2026-11-19T00:00:00.000Z',
        truncated: false,
        modules: [
            {
                module: 'CRM',
                access: 'READ_ONLY',
                toolsOffered: 4,
                agentsGranted: 2,
                toolCalls: 37,
                proposals: { pending: 1, accepted: 5, rejected: 2, expired: 0, quarantined: 3, automatic: 7 },
            },
            { module: 'ERP', access: 'FULL', toolsOffered: 0, agentsGranted: 0, toolCalls: 0, proposals: ZERO },
        ],
    };
    render(<ModuleAgentUsageSection />);
    expect(screen.getByText(usage.title)).toBeInTheDocument();
    expect(screen.getByTestId('module-agent-usage-CRM')).toHaveTextContent(usage.access.READ_ONLY);
    expect(screen.getByTestId('module-agent-usage-tools-CRM')).toHaveTextContent('4');
    expect(screen.getByTestId('module-agent-usage-agents-CRM')).toHaveTextContent('2');
    expect(screen.getByTestId('module-agent-usage-calls-CRM')).toHaveTextContent('37');
    expect(screen.getByTestId('module-agent-usage-proposals-CRM')).toHaveTextContent('1 waiting, 5 accepted, 2 rejected, 0 expired');
    expect(screen.getByTestId('module-agent-usage-quarantined-CRM')).toBeInTheDocument();
    // What was made without an approval is not among the accepted.
    expect(screen.getByTestId('module-agent-usage-automatic-CRM')).toHaveTextContent('Made without an approval');
    expect(screen.queryByTestId('module-agent-usage-automatic-ERP')).toBeNull();
    expect(screen.getByTestId('module-agent-usage-no-tools-ERP')).toHaveTextContent(usage.withoutToolsHint);
    expect(screen.queryByTestId('module-agent-usage-tools-ERP')).toBeNull();
});

it('a grant read cut short says "at least"', () => {
    swr.data = {
        windowDays: 30,
        since: '2026-11-19T00:00:00.000Z',
        truncated: true,
        modules: [{ module: 'CRM', access: 'FULL', toolsOffered: 4, agentsGranted: 9, toolCalls: 0, proposals: ZERO }],
    };
    render(<ModuleAgentUsageSection />);
    expect(screen.getByTestId('module-agent-usage-agents-CRM')).toHaveTextContent('at least 9');
});

it('a failed read offers a retry', () => {
    swr.error = new Error('boom');
    render(<ModuleAgentUsageSection />);
    fireEvent.click(screen.getByTestId('module-agent-usage-retry'));
    expect(swr.mutate).toHaveBeenCalledTimes(1);
});
