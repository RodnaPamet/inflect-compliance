/**
 * Agents' use of each module on the AI features page (Inflect Business
 * P12.3c; U25): counts per module the workspace holds, nothing where it holds
 * none, and "at least" where the grant read was cut short.
 */
import * as React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

const swr: { data: unknown; error: unknown; mutate: jest.Mock } = { data: undefined, error: undefined, mutate: jest.fn() };
jest.mock('@/lib/hooks/use-tenant-swr', () => ({ useTenantSWR: () => swr }));
jest.mock('@/lib/tenant-context-provider', () => ({ useTenantApiUrl: () => (path: string) => `/api/t/acme${path}` }));

import { ModuleAgentUsageSection } from '@/app/t/[tenantSlug]/(app)/admin/ai-features/ModuleAgentUsageSection';
import { MODULE_PROPOSAL_ACTION_ENTRIES } from '@/lib/agentic/module-proposal-catalogue';
import { MODULE_QUESTIONS } from '@/lib/modules/questions';
import bg from '../../messages/bg.json';
import en from '../../messages/en.json';

const usage = en.admin.moduleAgentUsage;
/** What the read says beside the modules (H7). */
const PAGE = { windowDays: 30, since: '2026-11-19T00:00:00.000Z', truncated: false, skillRule: { windowDays: 30, leastDecided: 20, refusedPercent: 50 }, mayLiftSkills: true };
const ZERO = { pending: 0, accepted: 0, rejected: 0, expired: 0, quarantined: 0, automatic: 0 };

afterEach(() => {
    swr.data = undefined;
    swr.error = undefined;
    swr.mutate.mockClear();
});

it('renders nothing while it reads, and where no module is held', () => {
    const { container, rerender } = render(<ModuleAgentUsageSection />);
    expect(container).toBeEmptyDOMElement();
    swr.data = { ...PAGE, modules: [] };
    rerender(<ModuleAgentUsageSection />);
    expect(container).toBeEmptyDOMElement();
});

it('shows each held module’s tools, agents, calls and proposals', () => {
    swr.data = {
        ...PAGE,
        modules: [
            {
                module: 'CRM',
                access: 'READ_ONLY',
                toolsOffered: 4,
                agentsGranted: 2,
                toolCalls: 37,
                proposals: { pending: 1, accepted: 5, rejected: 2, expired: 0, quarantined: 3, automatic: 7 },
                skills: [],
            },
            { module: 'ERP', access: 'FULL', toolsOffered: 0, agentsGranted: 0, toolCalls: 0, proposals: ZERO, skills: [] },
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
        ...PAGE,
        truncated: true,
        modules: [{ module: 'CRM', access: 'FULL', toolsOffered: 4, agentsGranted: 9, toolCalls: 0, proposals: ZERO, skills: [] }],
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

describe('what people decided about each kind of proposal (H7)', () => {
    const NONE = { proposed: 0, approved: 0, edited: 0, refused: 0, waiting: 0, paused: null };
    const paused = { at: '2026-12-20T00:40:00.000Z', decided: 24, refused: 15 };
    const withSkills = (skills: unknown[], over: object = {}) => {
        swr.data = { ...PAGE, ...over, modules: [{ module: 'PM', access: 'FULL', toolsOffered: 9, agentsGranted: 1, toolCalls: 0, proposals: ZERO, skills }] };
        return render(<ModuleAgentUsageSection />);
    };
    const comment = { skill: 'comment', kind: 'ACTION', ...NONE, proposed: 9, approved: 5, refused: 2, waiting: 1 };
    const report = { skill: 'pm-status-report', kind: 'QUESTION', ...NONE, proposed: 4, approved: 1, edited: 2, refused: 1 };
    const originalFetch = global.fetch;
    const answers = (status: number, body: unknown = {}) => {
        global.fetch = jest.fn(async () => ({ ok: status < 400, status, json: async () => body })) as unknown as typeof fetch;
    };
    afterEach(() => { global.fetch = originalFetch; });

    it('one row for each that proposed something, in words, and edits only where there can be any', () => {
        withSkills([comment, report, { skill: 'plan', kind: 'ACTION', ...NONE }]);
        expect(screen.getByTestId('module-skill-PM-comment')).toHaveTextContent('Work item comment');
        expect(screen.getByTestId('module-skill-PM-comment')).toHaveTextContent('9 proposed: 5 approved, 2 refused, 1 waiting');
        expect(screen.getByTestId('module-skill-PM-pm-status-report')).toHaveTextContent('Text for a status report');
        expect(screen.getByTestId('module-skill-PM-pm-status-report')).toHaveTextContent('4 drafted: 1 used as written, 2 used with edits, 1 refused, 0 not decided');
        expect(screen.queryByTestId('module-skill-PM-plan')).toBeNull();
        expect(screen.getByText(usage.skills.notCounted)).toBeInTheDocument();
        expect(screen.getByText(/more than 50 percent of it, out of at least 20 decisions/)).toBeInTheDocument();
        expect(screen.queryByTestId('module-skill-lift-PM-comment')).toBeNull();
    });

    it('says so where nothing was proposed, and nothing where the module has no such skill', () => {
        const { unmount } = withSkills([{ skill: 'plan', kind: 'ACTION', ...NONE }]);
        expect(screen.getByTestId('module-skills-empty-PM')).toHaveTextContent('Nothing was proposed here in the last 30 days.');
        unmount();
        withSkills([]);
        expect(screen.queryByTestId('module-skills-PM')).toBeNull();
    });

    it('a paused one says why, and its button lets it propose again and reads the page anew', async () => {
        answers(200);
        withSkills([{ ...comment, ...NONE, skill: 'comment', paused }]);
        const row = screen.getByTestId('module-skill-PM-comment');
        expect(row).toHaveTextContent(usage.skills.paused);
        expect(row).toHaveTextContent('people had refused 15 of 24');
        fireEvent.click(screen.getByRole('button', { name: 'Let it propose again: Work item comment' }));
        await waitFor(() => expect(swr.mutate).toHaveBeenCalledTimes(1));
        expect(global.fetch).toHaveBeenCalledWith('/api/t/acme/admin/module-agent-usage', expect.objectContaining({ method: 'POST', body: JSON.stringify({ module: 'PM', skill: 'comment' }) }));
    });

    it('a refusal is told, and whoever may not lift it has no button', async () => {
        answers(500);
        const { unmount } = withSkills([{ ...comment, paused }]);
        fireEvent.click(screen.getByTestId('module-skill-lift-PM-comment'));
        expect(await screen.findByTestId('module-skills-failed-PM')).toHaveTextContent(usage.skills.liftFailed);
        unmount();
        withSkills([{ ...comment, paused }], { mayLiftSkills: false });
        expect(screen.getByTestId('module-skill-PM-comment')).toHaveTextContent(usage.skills.paused);
        expect(screen.queryByTestId('module-skill-lift-PM-comment')).toBeNull();
    });

    it('every action and every question of a module has its words in both languages', () => {
        for (const m of [en, bg]) {
            for (const { module, action } of MODULE_PROPOSAL_ACTION_ENTRIES) expect(m.agents.proposals.moduleAction).toHaveProperty(`${module}_${action}`);
            for (const { name } of Object.values(MODULE_QUESTIONS).flat()) expect(m.admin.moduleAgentUsage.question).toHaveProperty(name);
        }
    });
});
