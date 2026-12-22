/**
 * The agent-flow editor (Phases 3 and 4, docs/ai-architecture/langflow.md),
 * rendered.
 *
 * The drawing is tldraw's and is replaced by a probe that reports what it was
 * given and can play a person's move of a box. What this file owns is the
 * editor around it: the palette offers the flow kinds and no other, the
 * inspector's pickers list the agent's grants and the version's own sub-agents, the
 * server's rules show inline before save, the ONE governed write goes to the
 * existing version route carrying the flow and no position, a move writes no
 * version and saves only the layout (Phase 3.2), carrying no logic, and the
 * Compiled panel shows the server's message rather than computing one.
 */
import { installTldrawJsdomShims } from '../helpers/tldraw-jsdom';

// The layout engine (dagre) needs `structuredClone`, which jsdom lacks.
installTldrawJsdomShims();

import * as React from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

jest.mock('next-intl', () => {
    const en = jest.requireActual('../../messages/en.json') as Record<string, unknown>;
    const resolve = (ns: string, key: string): unknown =>
        `${ns}.${key}`.split('.').reduce<unknown>(
            (o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined),
            en,
        );
    const make = (ns: string) => (key: string, params?: Record<string, unknown>) => {
        let v = resolve(ns, key);
        if (typeof v !== 'string') return `${ns}.${key}`;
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
    usePathname: () => '/t/acme/processes/agents/agent-1/flow',
    useSearchParams: () => new URLSearchParams(''),
}));

jest.mock('@/components/ui/tooltip', () => ({
    __esModule: true,
    ...jest.requireActual('@/components/ui/tooltip'),
    Tooltip: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    TooltipProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

// The canvas is tldraw's; the editor reaches it only through next/dynamic. The
// probe records its props and can play a move and a selection.
type ProbeProps = {
    nodes: Array<{ key: string; change: string; problems: string[] }>;
    edges: Array<{ from: string; to: string; change: string }>;
    readOnly?: boolean;
    layout?: Record<string, { x: number; y: number }>;
    onMove?: (moved: Record<string, { x: number; y: number }>) => void;
    onSelect?: (key: string | null) => void;
    selected?: string | null;
};
const probe: { last: ProbeProps | null } = { last: null };
jest.mock('next/dynamic', () => () => {
    const Probe = (props: ProbeProps) => {
        probe.last = props;
        return (
            <div data-testid="agent-flow-canvas-probe" data-readonly={props.readOnly ? 'true' : 'false'}>
                {props.nodes.map((n) => (
                    <button key={n.key} data-testid={`probe-select-${n.key}`} onClick={() => props.onSelect?.(n.key)}>
                        {n.key}
                    </button>
                ))}
            </div>
        );
    };
    return Probe;
});

import { AgentFlowEditor, type AgentFlowEditorProps } from '@/components/processes/agent-flow/AgentFlowEditor';
import type { AgentFlowHistoryEntry } from '@/components/processes/agent-flow/AgentFlowHistory';
import type { AgentFlow } from '@/lib/agentic/agent-flow';

const FLOW: AgentFlow = {
    nodes: [
        { key: 'read-1', kind: 'read', label: 'Read posture', tool: 'get_compliance_posture' },
        { key: 'synthesis-1', kind: 'synthesis', label: 'Answer' },
    ],
    edges: [{ from: 'read-1', to: 'synthesis-1' }],
};

function props(over: Partial<AgentFlowEditorProps> = {}): AgentFlowEditorProps {
    return {
        tenantSlug: 'acme',
        agentId: 'agent-1',
        opened: {
            version: 2,
            status: 'DRAFT',
            flow: FLOW,
            instructions: 'Review the posture.',
            skillRefs: [],
            modelTier: 'balanced',
            effort: 'medium',
            maxTurns: 8,
            outputKind: 'ANSWER_AND_PROPOSALS',
            allowedTriggers: ['ASK'],
            compactionThresholdTokens: null,
            deferredToolNames: [],
            memory: { mode: 'OFF', retentionDays: null, categories: [] },
            subagents: [],
        },
        inForce: null,
        grants: ['get_compliance_posture', 'list_risks', 'propose_finding'],
        preview: {
            state: 'SHOWN',
            version: 2,
            runAs: null,
            runRefused: null,
            operatorBlock: 'THE OPERATOR BLOCK\n1. [READ] Read posture',
            message: 'THE SERVER MESSAGE',
            readOnly: true,
        },
        toolStates: [
            { name: 'get_compliance_posture', offered: true },
            { name: 'list_risks', offered: false, reason: 'PROFILE_TOOL_NOT_GRANTED' },
        ],
        savedLayout: {},
        history: [version(2, 'DRAFT')],
        askedVersionMissing: false,
        ...over,
    };
}

/** One row of `getAgentProfile`'s versions, as the page passes it to the history. */
function version(n: number, status: string, over: Partial<AgentFlowHistoryEntry> = {}): AgentFlowHistoryEntry {
    return {
        id: `id-v${n}`,
        version: n,
        status,
        author: { label: 'Ana Petrova', isViewer: true },
        createdAt: `2026-12-0${n}T09:00:00.000Z`,
        decidedBy: null,
        decidedAt: null,
        ...over,
    };
}

let fetchMock: jest.Mock;
beforeEach(() => {
    probe.last = null;
    refresh.mockReset();
    fetchMock = jest.fn(async () => ({ ok: true, json: async () => ({}) }));
    global.fetch = fetchMock as unknown as typeof fetch;
});

describe('the palette', () => {
    it('offers the five flow kinds, the checkpoint last', () => {
        render(<AgentFlowEditor {...props()} />);
        const palette = screen.getByTestId('agent-flow-palette');
        const kinds = within(palette)
            .getAllByRole('button')
            .map((b) => b.getAttribute('data-testid'));
        expect(kinds).toEqual([
            'agent-flow-add-read',
            'agent-flow-add-propose',
            'agent-flow-add-synthesis',
            'agent-flow-add-subagent',
            'agent-flow-add-checkpoint',
        ]);
    });

    it('adding a step draws it and selects it in the inspector, with what is missing named', () => {
        render(<AgentFlowEditor {...props()} />);
        fireEvent.click(screen.getByTestId('agent-flow-add-read'));
        expect(probe.last?.nodes.map((n) => n.key)).toEqual(['read-1', 'synthesis-1', 'read-2']);
        // The canvas is told, so its box is the selected one too.
        expect(probe.last?.selected).toBe('read-2');
        const inspector = screen.getByTestId('agent-flow-inspector-read-2');
        expect(within(inspector).getByTestId('agent-flow-diagnostic-FLOW_STEP_NEEDS_TOOL')).toBeTruthy();
        // The draft would not save, so Save is off.
        expect(screen.getByTestId('agent-flow-save')).toHaveProperty('disabled', true);
    });
});

describe('the inspector', () => {
    it('the tool picker lists the agent’s grants of the step’s kind, never the catalogue', async () => {
        const user = userEvent.setup();
        render(<AgentFlowEditor {...props()} />);
        fireEvent.click(screen.getByTestId('probe-select-read-1'));
        await user.click(document.getElementById('agent-flow-step-tool') as HTMLElement);
        const options = (await screen.findAllByRole('option')).map((o) => o.textContent);
        expect(options.sort()).toEqual(['get_compliance_posture', 'list_risks']);
    });

    it("a sub-agent step picks one of the opened version's own sub-agents, and the save carries them (5.6)", async () => {
        const user = userEvent.setup();
        const RATER = {
            name: 'rater',
            instructions: 'Rate each risk.',
            toolNames: ['get_compliance_posture'],
            skillRefs: [],
            maxTurns: 3,
        };
        const base = props();
        render(<AgentFlowEditor {...props({ opened: { ...base.opened, subagents: [RATER] } })} />);
        // Not yet named by any step: said before the save, by name, and Save is off.
        expect(screen.getByTestId('agent-flow-diagnostic-SUBAGENT_NOT_IN_FLOW').textContent).toContain('rater');
        fireEvent.click(screen.getByTestId('agent-flow-add-subagent'));
        const inspector = screen.getByTestId('agent-flow-inspector-subagent-1');
        expect(within(inspector).getByTestId('agent-flow-diagnostic-FLOW_STEP_NEEDS_SUBAGENT')).toBeTruthy();
        await user.click(document.getElementById('agent-flow-step-subagent') as HTMLElement);
        const options = (await screen.findAllByRole('option')).map((o) => o.textContent);
        expect(options).toEqual(['rater']);
        await user.click(screen.getByRole('option', { name: 'rater' }));
        expect(screen.queryByTestId('agent-flow-diagnostic-SUBAGENT_NOT_IN_FLOW')).toBeNull();
        const save = screen.getByTestId('agent-flow-save');
        expect(save).toHaveProperty('disabled', false);
        await act(async () => {
            fireEvent.click(save);
        });
        const body = JSON.parse(String((fetchMock.mock.calls[0] as [string, RequestInit])[1].body));
        const sent = body.flow.nodes.at(-1);
        expect(sent).toMatchObject({ key: 'subagent-1', kind: 'subagent', subagent: 'rater' });
        expect(Object.keys(sent).sort()).toEqual(['key', 'kind', 'label', 'subagent']);
        expect(body.subagents).toEqual([RATER]);
    });

    it('a cycle is shown inline with the server’s reason, and Save stays off', async () => {
        const user = userEvent.setup();
        render(<AgentFlowEditor {...props()} />);
        fireEvent.click(screen.getByTestId('probe-select-synthesis-1'));
        await user.click(document.getElementById('agent-flow-step-next') as HTMLElement);
        await user.click(await screen.findByRole('option', { name: /read-1/ }));
        expect(await screen.findByTestId('agent-flow-diagnostic-FLOW_CYCLE')).toBeTruthy();
        expect(screen.getByTestId('agent-flow-save')).toHaveProperty('disabled', true);
    });
});

describe('the one write', () => {
    it('an unedited flow offers no save: opening a version never writes one', () => {
        render(<AgentFlowEditor {...props()} />);
        expect(screen.getByTestId('agent-flow-save')).toHaveProperty('disabled', true);
    });

    it('moving a step writes no version and leaves the flow unchanged', () => {
        render(<AgentFlowEditor {...props()} />);
        act(() => probe.last?.onMove?.({ 'read-1': { x: 900, y: 40 } }));
        expect(screen.getByTestId('agent-flow-save')).toHaveProperty('disabled', true);
        // Nothing is sent at the move itself: the layout waits for the moves to stop.
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('a logic change saves through the existing version route, carrying the flow and no position', async () => {
        render(<AgentFlowEditor {...props()} />);
        act(() => probe.last?.onMove?.({ 'read-1': { x: 900, y: 40 } }));
        fireEvent.click(screen.getByTestId('probe-select-read-1'));
        fireEvent.change(document.getElementById('agent-flow-step-label') as HTMLElement, {
            target: { value: 'Read the posture' },
        });
        const save = screen.getByTestId('agent-flow-save');
        expect(save).toHaveProperty('disabled', false);
        await act(async () => {
            fireEvent.click(save);
        });
        expect(fetchMock).toHaveBeenCalledTimes(1);
        const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
        expect(url).toBe('/api/t/acme/admin/agents/agent-1/profile/versions');
        expect(init.method).toBe('POST');
        const body = JSON.parse(String(init.body));
        expect(body.flow.nodes[0]).toEqual({
            key: 'read-1',
            kind: 'read',
            label: 'Read the posture',
            tool: 'get_compliance_posture',
        });
        expect(body).not.toHaveProperty('toolNames');
        expect(String(init.body)).not.toMatch(/"(x|y|position|layout)":/);
        expect(body.instructions).toBe('Review the posture.');
        expect(refresh).toHaveBeenCalled();
    });

    it('a save carries the settings written on the Behaviour tab: memory stays on and compaction as set', async () => {
        const memory = { mode: 'RECALL' as const, retentionDays: null, categories: ['FACT' as const] };
        const flow: AgentFlow = {
            nodes: [{ key: 'read-1', kind: 'read', label: 'Recall', tool: 'recall_memory' }, FLOW.nodes[1]],
            edges: FLOW.edges,
        };
        render(
            <AgentFlowEditor
                {...props({
                    opened: { ...props().opened, flow, memory, compactionThresholdTokens: 0 },
                    grants: ['recall_memory'],
                })}
            />,
        );
        fireEvent.click(screen.getByTestId('probe-select-read-1'));
        fireEvent.change(document.getElementById('agent-flow-step-label') as HTMLElement, { target: { value: 'Recall more' } });
        await act(async () => {
            fireEvent.click(screen.getByTestId('agent-flow-save'));
        });
        const body = JSON.parse(String((fetchMock.mock.calls[0] as [string, RequestInit])[1].body));
        expect(body.memory).toEqual(memory);
        expect(body.compactionThresholdTokens).toBe(0);
    });

    it('a version whose calls wait for a person takes no flow: said before the save, and Save stays off', async () => {
        const user = userEvent.setup();
        render(
            <AgentFlowEditor
                {...props({ opened: { ...props().opened, flow: null, deferredToolNames: ['propose_finding'] } })}
            />,
        );
        fireEvent.click(screen.getByTestId('agent-flow-add-read'));
        await user.click(document.getElementById('agent-flow-step-tool') as HTMLElement);
        await user.click(await screen.findByRole('option', { name: 'list_risks' }));
        expect(screen.getByTestId('agent-flow-diagnostic-DEFERRED_TOOLS_WITH_FLOW').textContent).toContain('Checkpoint');
        expect(screen.getByTestId('agent-flow-save')).toHaveProperty('disabled', true);
    });

    it('after a save the draft is the version the server wrote, so a normalised label offers no second save', () => {
        // The server sanitises each label before it stores it. The draft held
        // the text as typed; once the refresh opens the version written, the
        // draft must be that version's flow, or Save stays on for ever.
        const { rerender } = render(<AgentFlowEditor {...props()} />);
        fireEvent.click(screen.getByTestId('probe-select-read-1'));
        fireEvent.change(document.getElementById('agent-flow-step-label') as HTMLElement, {
            target: { value: 'Read &amp; the <b>posture</b>' },
        });
        expect(screen.getByTestId('agent-flow-save')).toHaveProperty('disabled', false);
        const written: AgentFlow = {
            ...FLOW,
            nodes: [{ ...FLOW.nodes[0], label: 'Read & the posture' }, FLOW.nodes[1]],
        };
        rerender(
            <AgentFlowEditor
                {...props({
                    opened: { ...props().opened, version: 3, flow: written },
                    history: [version(3, 'DRAFT'), version(2, 'RETIRED')],
                })}
            />,
        );
        expect(screen.getByTestId('agent-flow-save')).toHaveProperty('disabled', true);
        expect(screen.getByTestId('agent-flow-submit')).toBeTruthy();
        expect(screen.queryByTestId('agent-flow-compiled-stale')).toBeNull();
        // The inspector closed, and the canvas lets go of the box with it.
        expect(probe.last?.selected).toBeNull();
    });

    it('an unedited draft version is submitted through the existing submit route', async () => {
        render(<AgentFlowEditor {...props()} />);
        await act(async () => {
            fireEvent.click(screen.getByTestId('agent-flow-submit'));
        });
        expect(fetchMock.mock.calls[0][0]).toBe('/api/t/acme/admin/agents/agent-1/profile/versions/2/submit');
    });
});

describe('the Compiled panel (Phase 4)', () => {
    it('shows the server’s operator block, run message and tool verdicts verbatim', () => {
        render(<AgentFlowEditor {...props()} />);
        // Both halves the engine is handed (5.2): the drawn steps ride in the
        // operator's block, the run message is the platform's own.
        expect(screen.getByTestId('agent-flow-compiled-operator-block').textContent).toBe(
            'THE OPERATOR BLOCK\n1. [READ] Read posture',
        );
        expect(screen.getByTestId('agent-flow-compiled-message').textContent).toBe('THE SERVER MESSAGE');
        expect(screen.getByTestId('agent-flow-compiled-tool-list_risks').textContent).toMatch(
            /no longer granted this tool/,
        );
        expect(screen.queryByTestId('agent-flow-compiled-stale')).toBeNull();
    });

    it('never says a run receives the message of a version admission refuses on every engine', () => {
        const base = props().preview;
        if (base.state !== 'SHOWN') throw new Error('fixture');
        render(
            <AgentFlowEditor
                {...props({ preview: { ...base, runAs: 'RUN', runRefused: 'PROFILE_FLOW_NOT_RUNNABLE' } })}
            />,
        );
        expect(screen.getByTestId('agent-flow-compiled-refused').textContent).toMatch(
            /draws a sub-agent step, which no engine performs yet/,
        );
        expect(screen.queryByTestId('agent-flow-compiled-run-as')).toBeNull();
        expect(screen.getByTestId('agent-flow-editor').textContent).not.toMatch(/a run receives this message/);
    });

    it('says the preview is of the saved version once the draft differs from it', () => {
        render(<AgentFlowEditor {...props()} />);
        fireEvent.click(screen.getByTestId('agent-flow-add-synthesis'));
        expect(screen.getByTestId('agent-flow-compiled-stale')).toBeTruthy();
        // What is shown is still the server's, never computed here.
        expect(screen.getByTestId('agent-flow-compiled-operator-block').textContent).toBe(
            'THE OPERATOR BLOCK\n1. [READ] Read posture',
        );
        expect(screen.getByTestId('agent-flow-compiled-message').textContent).toBe('THE SERVER MESSAGE');
    });
});

describe('the approver’s diff (Phase 4.3)', () => {
    it('draws both flows read-only, each step and connection marked', () => {
        const inForceFlow: AgentFlow = {
            nodes: [
                { key: 'read-1', kind: 'read', label: 'Read the old way', tool: 'get_compliance_posture' },
                { key: 'read-9', kind: 'read', label: 'Read risks', tool: 'list_risks' },
            ],
            edges: [{ from: 'read-9', to: 'read-1' }],
        };
        render(<AgentFlowEditor {...props({ opened: { ...props().opened, status: 'SUBMITTED' }, inForce: { version: 1, flow: inForceFlow } })} />);
        fireEvent.click(screen.getByTestId('agent-flow-toggle-diff'));
        expect(probe.last?.readOnly).toBe(true);
        const change = Object.fromEntries((probe.last?.nodes ?? []).map((n) => [n.key, n.change]));
        expect(change).toEqual({ 'read-1': 'changed', 'read-9': 'removed', 'synthesis-1': 'added' });
        const edges = Object.fromEntries((probe.last?.edges ?? []).map((e) => [`${e.from}->${e.to}`, e.change]));
        expect(edges).toEqual({ 'read-9->read-1': 'removed', 'read-1->synthesis-1': 'added' });
        expect(screen.queryByTestId('agent-flow-palette')).toBeNull();
        const list = screen.getByTestId('agent-flow-diff');
        expect(within(list).getByRole('heading').textContent).toBe('Changes from version 1 to version 2');
        expect(screen.getByTestId('agent-flow-diff-read-9').textContent).toMatch(/Step removed/);
    });
});

describe('the version history (Phase 3.1)', () => {
    const NEWEST: AgentFlow = {
        ...FLOW,
        nodes: [{ ...FLOW.nodes[0], label: 'Read the newest way' }, FLOW.nodes[1]],
    };
    const OLD: AgentFlow = {
        nodes: [
            { key: 'read-1', kind: 'read', label: 'Read posture', tool: 'get_compliance_posture' },
            { key: 'read-9', kind: 'read', label: 'Read risks', tool: 'list_risks' },
        ],
        edges: [{ from: 'read-9', to: 'read-1' }],
    };
    const HISTORY = [
        version(3, 'DRAFT'),
        version(2, 'APPROVED', {
            decidedBy: { label: 'Boris Ivanov', isViewer: false },
            decidedAt: '2026-12-05T10:00:00.000Z',
        }),
        version(1, 'RETIRED', { author: { label: null, isViewer: false } }),
    ];
    const newest = (over: Partial<AgentFlowEditorProps> = {}) =>
        props({
            opened: { ...props().opened, version: 3, flow: NEWEST },
            inForce: { version: 2, flow: FLOW },
            history: HISTORY,
            ...over,
        });
    const reading = (over: Partial<AgentFlowEditorProps> = {}) =>
        newest({ opened: { ...props().opened, version: 1, status: 'RETIRED', flow: OLD }, ...over });

    it('lists every version with its status, who wrote and decided it, and which one is in force', () => {
        render(<AgentFlowEditor {...newest()} />);
        const panel = screen.getByRole('navigation', { name: 'Version history' });
        const rows = within(panel).getAllByRole('listitem');
        expect(rows).toHaveLength(3);
        expect(rows[0].textContent).toMatch(/Version 3.*Draft.*Written by you/);
        expect(rows[1].textContent).toMatch(/Version 2.*In force.*Decided by Boris Ivanov/);
        expect(rows[2].textContent).toMatch(/Version 1.*Retired.*Written by a former member/);
        // The one on screen is marked, to the eye and to a screen reader.
        expect(within(rows[0]).getByRole('link').getAttribute('aria-current')).toBe('page');
        expect(within(rows[1]).getByRole('link').getAttribute('aria-current')).toBeNull();
    });

    it('a row opens its version on this page by id; the newest is the page itself, which edits', () => {
        render(<AgentFlowEditor {...newest()} />);
        const href = (n: number) =>
            within(screen.getByTestId(`agent-flow-history-${n}`)).getByRole('link').getAttribute('href');
        expect(href(3)).toBe('/t/acme/processes/agents/agent-1/flow');
        expect(href(2)).toBe('/t/acme/processes/agents/agent-1/flow?version=id-v2');
        expect(href(1)).toBe('/t/acme/processes/agents/agent-1/flow?version=id-v1');
    });

    it('an older version opens read-only on its changes from the one in force, with nothing to write with', () => {
        render(<AgentFlowEditor {...reading()} />);
        expect(probe.last?.readOnly).toBe(true);
        const change = Object.fromEntries((probe.last?.nodes ?? []).map((n) => [n.key, n.change]));
        expect(change).toEqual({ 'read-1': '', 'read-9': 'added', 'synthesis-1': 'removed' });
        expect(within(screen.getByTestId('agent-flow-diff')).getByRole('heading').textContent).toBe(
            'Changes from version 2 to version 1',
        );
        for (const id of ['agent-flow-save', 'agent-flow-submit', 'agent-flow-palette', 'agent-flow-inspector'])
            expect(screen.queryByTestId(id)).toBeNull();
        expect(document.getElementById('agent-flow-open-newest')?.getAttribute('href')).toBe(
            '/t/acme/processes/agents/agent-1/flow',
        );

        // Its own flow, without the marks, is still read-only.
        fireEvent.click(screen.getByTestId('agent-flow-toggle-diff'));
        expect(probe.last?.nodes.map((n) => [n.key, n.change])).toEqual([
            ['read-1', ''],
            ['read-9', ''],
        ]);
        expect(probe.last?.readOnly).toBe(true);
        expect(screen.queryByTestId('agent-flow-palette')).toBeNull();
    });

    it('an older version written on the Behaviour tab says it draws no flow', () => {
        const base = reading();
        render(<AgentFlowEditor {...base} opened={{ ...base.opened, flow: null }} />);
        expect(screen.getByTestId('agent-flow-viewing').textContent).toContain('It has no drawn flow.');
    });

    it('a retired or rejected version says no run receives its message, never that it waits for one', () => {
        const { rerender } = render(<AgentFlowEditor {...reading()} />);
        expect(screen.getByTestId('agent-flow-compiled-run-as').textContent).toMatch(/is retired, so no new run/);
        rerender(<AgentFlowEditor {...reading({ opened: { ...props().opened, version: 1, status: 'REJECTED', flow: OLD } })} />);
        expect(screen.getByTestId('agent-flow-compiled-run-as').textContent).toMatch(/was rejected, so no run/);
    });

    it('reading an older version keeps the unsaved changes to the newest', () => {
        const { rerender } = render(<AgentFlowEditor {...newest()} />);
        fireEvent.click(screen.getByTestId('agent-flow-add-synthesis'));
        rerender(<AgentFlowEditor {...reading()} />);
        expect(screen.getByTestId('agent-flow-viewing').textContent).toMatch(/unsaved changes to version 3 are kept/);
        // The message shown is the version's own, not a stale preview of the draft.
        expect(screen.queryByTestId('agent-flow-compiled-stale')).toBeNull();
        rerender(<AgentFlowEditor {...newest()} />);
        expect(probe.last?.nodes.map((n) => n.key)).toEqual(['read-1', 'synthesis-1', 'synthesis-2']);
        expect(screen.getByTestId('agent-flow-save')).toHaveProperty('disabled', false);
    });

    it('a version this agent does not have is said, and the newest is opened', () => {
        render(<AgentFlowEditor {...newest({ askedVersionMissing: true })} />);
        expect(screen.getByTestId('agent-flow-version-missing').textContent).toMatch(/version 3, the newest, is open/);
        expect(screen.getByTestId('agent-flow-save')).toBeTruthy();
    });
});

describe('the layout (Phase 3.2: saved apart from every version)', () => {
    afterEach(() => {
        jest.useRealTimers();
    });

    it('opens with each box where it was left, and auto-places a step the saved layout does not name', () => {
        render(<AgentFlowEditor {...props({ savedLayout: { 'read-1': { x: 900, y: 40 } } })} />);
        expect(probe.last?.layout?.['read-1']).toEqual({ x: 900, y: 40 });
        expect(probe.last?.layout?.['synthesis-1']).toEqual(expect.objectContaining({ x: expect.any(Number) }));
    });

    it('a moment after the moves stop, ONE request saves the whole layout to its own route, with no logic in it', async () => {
        jest.useFakeTimers();
        render(<AgentFlowEditor {...props()} />);
        act(() => probe.last?.onMove?.({ 'read-1': { x: 900, y: 40 } }));
        // Two boxes moved together, as a person moves a selection.
        act(() => probe.last?.onMove?.({ 'read-1': { x: 950, y: 60 }, 'synthesis-1': { x: 1250, y: 60 } }));
        expect(fetchMock).not.toHaveBeenCalled();
        await act(async () => {
            jest.advanceTimersByTime(800);
        });
        expect(fetchMock).toHaveBeenCalledTimes(1);
        const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
        expect(url).toBe('/api/t/acme/admin/agents/agent-1/profile/flow-layout');
        expect(init.method).toBe('PUT');
        const body = JSON.parse(String(init.body));
        expect(Object.keys(body)).toEqual(['layout']);
        expect(body.layout).toEqual({ 'read-1': { x: 950, y: 60 }, 'synthesis-1': { x: 1250, y: 60 } });
        // No step, connection, label or tool rides in a layout.
        expect(String(init.body)).not.toMatch(/"(nodes|edges|label|tool|kind|flow)":/);
        expect(refresh).not.toHaveBeenCalled();
    });

    it('a layout that does not save says so, and the flow is untouched', async () => {
        jest.useFakeTimers();
        fetchMock.mockImplementation(async () => ({ ok: false, json: async () => ({}) }));
        render(<AgentFlowEditor {...props()} />);
        act(() => probe.last?.onMove?.({ 'read-1': { x: 900, y: 40 } }));
        await act(async () => {
            jest.advanceTimersByTime(800);
        });
        expect(screen.getByTestId('agent-flow-layout-error')).toBeTruthy();
        expect(screen.getByTestId('agent-flow-save')).toHaveProperty('disabled', true);
    });

    it('a move still pending when the editor closes is sent, not lost', () => {
        jest.useFakeTimers();
        const { unmount } = render(<AgentFlowEditor {...props()} />);
        act(() => probe.last?.onMove?.({ 'read-1': { x: 900, y: 40 } }));
        unmount();
        expect(fetchMock).toHaveBeenCalledTimes(1);
        const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit & { keepalive?: boolean }];
        expect(url).toBe('/api/t/acme/admin/agents/agent-1/profile/flow-layout');
        expect(init.keepalive).toBe(true);
    });
});
