/**
 * A run replayed on its agent's drawing (Phase 5.4 of
 * docs/ai-architecture/langflow.md; owner decisions 2026-12-11), rendered.
 *
 * The drawing is tldraw's and is replaced by a probe that reports what it was
 * given: which drawing, and the replay it marks. What this file owns is the
 * page around it: the calls listed in ledger order with the node each lit, a
 * deviation said in words, the live read of a running run, and a flow
 * checkpoint's Resume and Abort, posted to the run page's own routes.
 */
import * as React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';

jest.mock('next-intl', () => {
    const en = jest.requireActual('../../messages/en.json') as Record<string, unknown>;
    const resolve = (ns: string, key: string): unknown =>
        `${ns}.${key}`.split('.').reduce<unknown>(
            (o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined),
            en,
        );
    const make = (ns: string) => (key: string, params?: Record<string, unknown>) => {
        let v = resolve(ns, key);
        if (typeof v !== 'string') return key;
        if (params)
            for (const [p, val] of Object.entries(params))
                v = (v as string).replace(new RegExp('\\{' + p + '\\}', 'g'), String(val));
        return v as string;
    };
    const cache = new Map<string, ReturnType<typeof make>>();
    return {
        useTranslations: (ns: string) => {
            if (!cache.has(ns)) cache.set(ns, make(ns));
            return cache.get(ns);
        },
        useLocale: () => 'en',
    };
});

const refresh = jest.fn();
jest.mock('next/navigation', () => ({
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh, back: jest.fn() }),
    useParams: () => ({ tenantSlug: 'acme' }),
    usePathname: () => '/t/acme/processes/agents/agent-1',
    useSearchParams: () => new URLSearchParams('run=run-1'),
}));

jest.mock('@/lib/tenant-context-provider', () => ({
    useTenantApiUrl: () => (p: string) => `/api/t/acme${p}`,
    useTenantHref: () => (p: string) => `/t/acme${p}`,
}));

jest.mock('@/components/ui/tooltip', () => ({
    __esModule: true,
    ...jest.requireActual('@/components/ui/tooltip'),
    Tooltip: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    TooltipProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

// Both drawings load through next/dynamic; the probe reports what it was given.
jest.mock('next/dynamic', () => () => {
    const Probe = (props: { replay?: { drawing: string; nodes: Record<string, { deviation: boolean }> } | null }) => (
        <div
            data-testid="replay-canvas-probe"
            data-drawing={props.replay?.drawing ?? 'none'}
            data-lit={Object.keys(props.replay?.nodes ?? {}).sort().join(',')}
            data-deviating={Object.entries(props.replay?.nodes ?? {})
                .filter(([, s]) => s.deviation)
                .map(([k]) => k)
                .join(',')}
        />
    );
    return Probe;
});

import { AgentCanvasClient } from '@/app/t/[tenantSlug]/(app)/processes/agents/[agentId]/AgentCanvasClient';
import {
    AgentRunReplay,
    REPLAY_POLL_MS,
    type AgentRunReplayInput,
} from '@/app/t/[tenantSlug]/(app)/processes/agents/[agentId]/AgentRunReplay';
import type { AgentCanvasProjection } from '@/lib/agentic/agent-canvas-projection';
import type { AgentFlow } from '@/lib/agentic/agent-flow';
import type { ReplayableStep } from '@/lib/processes/agent-view/agent-run-replay';

const FLOW: AgentFlow = {
    nodes: [
        { key: 'read', kind: 'read', label: 'Read the posture', tool: 'get_compliance_posture' },
        { key: 'cp', kind: 'checkpoint', label: 'Owner checks' },
        { key: 'propose', kind: 'propose', label: 'Propose controls', tool: 'propose_controls' },
    ],
    edges: [
        { from: 'read', to: 'cp' },
        { from: 'cp', to: 'propose' },
    ],
};

function projection(flow: AgentFlow | null): AgentCanvasProjection {
    return {
        agent: { id: 'agent-1', name: 'Posture agent', status: 'ACTIVE', autonomyLevel: 2, riskTier: 'LOW', effectiveCeiling: 2 },
        envelope: {
            grants: [
                { name: 'get_compliance_posture', capability: 'read', requiredAutonomy: 1, withinCeiling: true },
                { name: 'propose_controls', capability: 'propose', requiredAutonomy: 2, withinCeiling: true },
            ],
            policyCardVersion: 1,
            breakerState: null,
            killScope: null,
        },
        profile: {
            state: 'SHOWN',
            version: 2,
            status: 'APPROVED',
            inForce: true,
            runAs: 'RUN',
            modelTier: 'balanced',
            effort: 'medium',
            maxTurns: 8,
            outputKind: 'ANSWER_AND_PROPOSALS',
            readOnly: false,
            allowedTriggers: ['ASK'],
            tools: [
                { name: 'get_compliance_posture', offered: true },
                { name: 'propose_controls', offered: true },
            ],
            skills: [],
            instructions: 'Read, check, propose.',
            flow,
        },
        workflows: [],
        usedIn: [],
    };
}

function call(seq: number, tool: string, extra: Partial<ReplayableStep> = {}): ReplayableStep {
    return { seq, kind: 'TOOL_CALL', status: 'DONE', tool, subagent: null, delegation: null, inputJson: null, ...extra };
}

function input(over: Partial<AgentRunReplayInput> = {}): AgentRunReplayInput {
    return {
        run: { id: 'run-1', status: 'COMPLETED', live: false, workflowName: 'Behaviour v2' },
        steps: [],
        cursor: -1,
        waitsAtCheckpoint: false,
        waitsOnProposalId: null,
        canOperate: true,
        savedLayout: {},
        ...over,
    };
}

afterEach(() => {
    jest.useRealTimers();
    refresh.mockReset();
    (global as { fetch?: unknown }).fetch = undefined;
});

describe('a run replayed on its drawn flow', () => {
    it('lists every call with the step it lit, and says a step taken out of the drawn order', () => {
        render(
            <AgentRunReplay
                projection={projection(FLOW)}
                input={input({ steps: [call(1, 'propose_controls'), call(2, 'get_compliance_posture')], cursor: 2 })}
            />,
        );
        const probe = screen.getByTestId('replay-canvas-probe');
        expect(probe).toHaveAttribute('data-drawing', 'FLOW');
        expect(probe).toHaveAttribute('data-lit', 'propose,read');
        expect(probe).toHaveAttribute('data-deviating', 'read');

        expect(screen.getByTestId('agent-run-replay-call-1')).toHaveAttribute('data-node', 'propose');
        expect(screen.getByTestId('agent-run-replay-call-1')).toHaveTextContent('Propose controls');
        expect(screen.getByTestId('agent-run-replay-call-2')).toHaveAttribute('data-deviation', 'true');
        expect(screen.getByTestId('agent-run-replay-deviation-2')).toHaveTextContent(/Out of the drawn order/);
        expect(screen.queryByTestId('agent-run-replay-deviation-1')).toBeNull();
    });

    it('links back to the run page', () => {
        render(<AgentRunReplay projection={projection(FLOW)} input={input()} />);
        expect(screen.getByRole('link', { name: 'Open the run' })).toHaveAttribute('href', '/t/acme/agents/runs/run-1');
        expect(screen.getByTestId('agent-run-replay-empty')).toBeInTheDocument();
    });
});

describe('a form-built version replayed on its tools', () => {
    it('lights the tool nodes the run called, with no order to deviate from', () => {
        render(
            <AgentRunReplay
                projection={projection(null)}
                input={input({ steps: [call(1, 'propose_controls'), call(2, 'get_compliance_posture')], cursor: 2 })}
            />,
        );
        const probe = screen.getByTestId('replay-canvas-probe');
        expect(probe).toHaveAttribute('data-drawing', 'TOOLS');
        expect(probe).toHaveAttribute('data-lit', 'tool:get_compliance_posture,tool:propose_controls');
        expect(probe).toHaveAttribute('data-deviating', '');
        expect(screen.getByTestId('agent-run-replay-call-2')).toHaveAttribute('data-deviation', 'false');
    });
});

describe('a live run', () => {
    it('reads the new steps from its cursor and re-reads the page when the status moves', async () => {
        jest.useFakeTimers();
        const fetchMock = jest.fn(async () => ({
            ok: true,
            json: async () => ({
                status: 'AWAITING_APPROVAL',
                live: true,
                cursor: 3,
                hasMore: false,
                steps: [
                    {
                        ...call(3, 'checkpoint'),
                        inputJson: JSON.stringify({ checkpoint: 'cp', position: 1, of: 1, extra: 'not kept' }),
                    },
                ],
            }),
        }));
        (global as { fetch?: unknown }).fetch = fetchMock;

        render(
            <AgentRunReplay
                projection={projection(FLOW)}
                input={input({
                    run: { id: 'run-1', status: 'RUNNING', live: true, workflowName: 'Behaviour v2' },
                    steps: [call(1, 'get_compliance_posture')],
                    cursor: 1,
                })}
            />,
        );
        expect(screen.getByTestId('agent-run-replay-live')).toBeInTheDocument();

        await act(async () => {
            jest.advanceTimersByTime(REPLAY_POLL_MS);
        });
        expect(fetchMock).toHaveBeenCalledWith('/api/t/acme/agent-runs/run-1/steps?sinceSeq=1&take=200');
        expect(screen.getByTestId('agent-run-replay-call-3')).toHaveAttribute('data-node', 'cp');
        expect(refresh).toHaveBeenCalled();
    });
});

describe('a run stopped at a flow checkpoint', () => {
    it('offers Resume and Abort inline, posting to the run page routes', async () => {
        const fetchMock = jest.fn(async () => ({ ok: true, json: async () => ({}) }));
        (global as { fetch?: unknown }).fetch = fetchMock;
        render(
            <AgentRunReplay
                projection={projection(FLOW)}
                input={input({
                    run: { id: 'run-1', status: 'AWAITING_APPROVAL', live: true, workflowName: 'Behaviour v2' },
                    waitsAtCheckpoint: true,
                })}
            />,
        );
        expect(screen.getByTestId('agent-run-replay-checkpoint')).toBeInTheDocument();
        await act(async () => {
            fireEvent.click(screen.getByTestId('agent-run-replay-resume'));
        });
        expect(fetchMock).toHaveBeenCalledWith(
            '/api/t/acme/agent-runs/run-1/resume',
            expect.objectContaining({ method: 'POST' }),
        );
        expect(screen.getByTestId('agent-run-replay-abort')).toBeInTheDocument();
    });

    it('shows the controls disabled to a reader who cannot operate runs', () => {
        render(
            <AgentRunReplay
                projection={projection(FLOW)}
                input={input({
                    run: { id: 'run-1', status: 'AWAITING_APPROVAL', live: true, workflowName: 'Behaviour v2' },
                    waitsAtCheckpoint: true,
                    canOperate: false,
                })}
            />,
        );
        expect(screen.getByTestId('agent-run-replay-resume')).toBeDisabled();
        expect(screen.getByTestId('agent-run-replay-abort')).toBeDisabled();
    });

    it('sends a run waiting on a proposal to the queue instead', () => {
        render(
            <AgentRunReplay
                projection={projection(FLOW)}
                input={input({
                    run: { id: 'run-1', status: 'AWAITING_APPROVAL', live: true, workflowName: 'Behaviour v2' },
                    waitsOnProposalId: 'prop-9',
                })}
            />,
        );
        expect(screen.queryByTestId('agent-run-replay-resume')).toBeNull();
        expect(screen.getByRole('link', { name: 'Open proposal' })).toHaveAttribute(
            'href',
            '/t/acme/agents/proposals#proposal-prop-9',
        );
    });
});

describe('the agent view asked for a run it cannot replay', () => {
    it('says why rather than drawing nothing', () => {
        render(<AgentCanvasClient tenantSlug="acme" projection={projection(FLOW)} replayUnavailable="NOT_THIS_AGENT" />);
        expect(screen.getByTestId('agent-canvas-replay-unavailable')).toHaveTextContent("That run is not this agent's");
    });
});
