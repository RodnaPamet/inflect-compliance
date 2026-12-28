/**
 * The agent builder page (Inflect Business P11.3c2b; U25), rendered.
 *
 *   1. A held module's template opens the build dialog filled in, with only
 *      the tools the workspace is offered ticked; saving sends the build body
 *      to the builder route and opens the new agent.
 *   2. The dialog names what the server would refuse beside the field and
 *      sends nothing.
 *   3. A workspace holding no module with agent tools is told so, and offered
 *      no way to build.
 *   4. The agent sheet offers each act as the server decides it: Approve only
 *      on `canDecide`, sent with the hash of the version shown; a Test run
 *      disabled with the start path's reason; Switch on at SWITCH_ON.
 *   5. A Test run shows the run's status and its error.
 *   6. AI features links the builder only while the builder has something to
 *      offer.
 *   7. "Handed a work item" (Islestone module 6.3c2) is offered with that
 *      module's tools, says when the tool that reads the item is not ticked, and
 *      is kept by a new version of an agent that names it.
 *   8. The skills a template names are ticked, sent with the build, shown to the
 *      person who approves and kept by a new version (Islestone module 7.1b).
 */
import * as React from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';

jest.setTimeout(60_000);

jest.mock('next-intl', () => {
    const en = jest.requireActual('../../messages/en.json') as Record<string, unknown>;
    const resolve = (ns: string, key: string): unknown =>
        `${ns}.${key}`.split('.').reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined), en);
    const cache = new Map<string, (key: string, params?: Record<string, unknown>) => string>();
    const make = (ns: string) => {
        const hit = cache.get(ns);
        if (hit) return hit;
        const t = (key: string, params?: Record<string, unknown>) => {
            let v = resolve(ns, key);
            if (typeof v !== 'string') return key;
            if (params) for (const [p, val] of Object.entries(params)) v = (v as string).replace(new RegExp('\\{' + p + '\\}', 'g'), String(val));
            return v as string;
        };
        cache.set(ns, t);
        return t;
    };
    return { useTranslations: (ns: string) => make(ns), useLocale: () => 'en' };
});

jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), back: jest.fn(), forward: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/admin/agent-builder',
    useSearchParams: () => new URLSearchParams(''),
}));

jest.mock('@inflect/ui/components/ui/hooks/use-media-query', () => ({
    useMediaQuery: () => ({ device: 'desktop', width: 1280, height: 851, isMobile: false, isTablet: false, isDesktop: true }),
}));

jest.mock('@/lib/tenant-context-provider', () => {
    const context = { tenantSlug: 'acme', userId: 'u-ana' };
    const href = (path: string) => `/t/acme${path}`;
    const apiUrl = (path: string) => `/api/t/acme${path}`;
    return {
        ...jest.requireActual('@/lib/tenant-context-provider'),
        useTenantContext: () => context,
        useTenantHref: () => href,
        useTenantApiUrl: () => apiUrl,
    };
});

jest.mock('@/lib/content-i18n/use-content-text', () => ({
    useContentText: () => (text: string) => text,
}));

const mockSwrStore = new Map<string, unknown>();
const mockRereads: string[] = [];
jest.mock('@/lib/hooks/use-tenant-swr', () => {
    const { useReducer } = jest.requireActual('react') as typeof import('react');
    return {
        useTenantSWR: (path: string | null, opts?: { fallbackData?: unknown }) => {
            const [, reread] = useReducer((n: number) => n + 1, 0);
            return {
                data: path && mockSwrStore.has(path) ? mockSwrStore.get(path) : opts?.fallbackData,
                error: undefined,
                isLoading: false,
                isValidating: false,
                mutate: (data?: unknown) => {
                    if (path && data !== undefined) mockSwrStore.set(path, data);
                    else if (path) mockRereads.push(path);
                    reread();
                    return Promise.resolve();
                },
            };
        },
    };
});

jest.mock('@/components/ui/tooltip', () => ({
    __esModule: true,
    Tooltip: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    TooltipProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    InfoTooltip: ({ content }: { content: string }) => <span>{content}</span>,
    DynamicTooltipWrapper: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

import { AgentBuilderClient } from '@/app/t/[tenantSlug]/(app)/admin/agent-builder/AgentBuilderClient';
import { BuilderAgentSheet } from '@/app/t/[tenantSlug]/(app)/admin/agent-builder/BuilderAgentSheet';
import { AgentBuilderSection } from '@/app/t/[tenantSlug]/(app)/admin/ai-features/AgentBuilderSection';
import {
    BUILDER_PATH,
    builderAgentPath,
    riskPath,
    runPath,
    type BuilderAgentDetailWire,
    type BuilderAgentWire,
    type BuilderProfileWire,
    type BuilderVersionWire,
    type BuilderWire,
} from '@/app/t/[tenantSlug]/(app)/admin/agent-builder/agent-builder-ui';

const EN = jest.requireActual('../../messages/en.json') as {
    admin: { agentBuilder: Record<string, unknown> };
    agents: { behaviour: { field: Record<string, string>; trigger: Record<string, string>; editor: Record<string, string>; testRun: { reason: Record<string, string> } }; runs: { status: Record<string, string> } };
};
const B = EN.admin.agentBuilder as {
    form: Record<string, string>;
    formError: Record<string, string>;
    nextStep: Record<string, string>;
    sheet: Record<string, string>;
    [k: string]: unknown;
};

const TOOLS = [
    { name: 'crm_get_sales_metrics', module: 'CRM' as const, capability: 'read' as const },
    { name: 'crm_list_deals', module: 'CRM' as const, capability: 'read' as const },
];
const TEMPLATE = {
    key: 'CRM:pipelineReview',
    module: 'CRM',
    name: 'pipelineReview',
    instructions: 'Read the open deals and name the ones that stalled.',
    toolNames: ['crm_list_deals', 'erp_list_invoices'],
    allowedTriggers: ['ASK' as const, 'TEST_RUN' as const],
};

function agent(over: Partial<BuilderAgentWire> = {}): BuilderAgentWire {
    return {
        id: 'agent-1',
        name: 'Weekly pipeline',
        description: null,
        status: 'DRAFT',
        riskTier: 'LOW',
        ownerUserId: 'u-ana',
        toolNames: ['crm_list_deals'],
        profile: { currentApprovedVersion: 1, latestVersion: 2, latestStatus: 'SUBMITTED' },
        nextStep: 'SWITCH_ON',
        createdAt: '2026-12-19T08:00:00.000Z',
        ...over,
    } as BuilderAgentWire;
}

function version(over: Partial<BuilderVersionWire> = {}): BuilderVersionWire {
    return {
        id: 'ver-1',
        version: 1,
        status: 'APPROVED',
        instructions: 'Read the open deals and name the ones that stalled.',
        instructionsHash: 'a'.repeat(64),
        toolNames: ['crm_list_deals'],
        flow: null,
        flowStepsNotRun: [],
        subagents: [],
        skillRefs: [],
        modelTier: 'balanced',
        effort: 'medium',
        maxTurns: 12,
        compactionThresholdTokens: null,
        deferredToolNames: [],
        memory: { mode: 'OFF', retentionDays: null, categories: [] },
        outputKind: 'ANSWER_ONLY',
        allowedTriggers: ['ASK', 'TEST_RUN'],
        author: { label: 'Avery', isViewer: false },
        submittedAt: '2026-12-19T09:00:00.000Z',
        decidedBy: { label: 'Riley', isViewer: false },
        decidedAt: '2026-12-19T10:00:00.000Z',
        rejectionReason: null,
        retiredAt: null,
        createdAt: '2026-12-19T08:00:00.000Z',
        canDecide: false,
        ...over,
    } as BuilderVersionWire;
}

function profile(versions: BuilderVersionWire[], over: Partial<BuilderProfileWire> = {}): BuilderProfileWire {
    const approved = versions.find((v) => v.status === 'APPROVED') ?? null;
    return {
        profile: {
            profileId: 'prof-1',
            currentApprovedVersion: approved?.version ?? null,
            runKey: approved ? `agent-profile:prof-1@v${approved.version}` : null,
            followKey: 'agent-profile:prof-1',
        },
        versions,
        options: { tools: TOOLS.map((t) => t.name), skills: [] },
        testRun: { available: true },
        limits: {
            instructionsMaxChars: 16_000,
            maxTurns: 50,
            rejectionReasonMaxChars: 1_000,
            skillCatalogueBudgetBytes: 2_048,
            compactionThreshold: {
                min: 10_000,
                maxByTier: { balanced: 150_000, deep: 150_000 },
                engineDefaultByTier: { balanced: 30_000, deep: 30_000 },
            },
        },
        ...over,
    } as BuilderProfileWire;
}

const RISK = {
    agent: { riskTier: 'LOW' },
    status: 'COMPLETED',
    domains: [],
    questions: [],
    standing: { tier: 'LOW', tierInForce: 'LOW', completedAt: '2026-12-19T11:00:00.000Z' },
};

type Sent = { url: string; method: string; body: unknown };
let sent: Sent[] = [];
let answers: Array<{ ok: boolean; status: number; body: unknown }> = [];

beforeEach(() => {
    mockSwrStore.clear();
    mockRereads.length = 0;
    sent = [];
    answers = [];
    global.fetch = jest.fn(async (url: string, init?: { method?: string; body?: string }) => {
        sent.push({ url, method: init?.method ?? 'GET', body: init?.body ? JSON.parse(init.body) : undefined });
        const next = answers.shift() ?? { ok: true, status: 200, body: {} };
        return { ok: next.ok, status: next.status, json: async () => next.body } as Response;
    }) as unknown as typeof fetch;
});

function builder(over: Partial<BuilderWire> = {}): BuilderWire {
    return { tools: TOOLS, templates: [TEMPLATE], agents: [], truncated: false, ...over };
}

describe('the builder list', () => {
    it('builds an agent from a template with only the offered tools, and opens it', async () => {
        mockSwrStore.set(builderAgentPath('agent-9'), { agent: agent({ id: 'agent-9' }), profile: profile([version()]) });
        mockSwrStore.set(riskPath('agent-9'), RISK);
        answers.push({ ok: true, status: 201, body: { agentId: 'agent-9' } });
        render(<AgentBuilderClient initial={builder()} />);

        expect(screen.getByText('Pipeline review')).toBeTruthy();
        fireEvent.click(document.getElementById('agent-builder-use-CRM-pipelineReview')!);

        const name = document.getElementById('agent-builder-name') as HTMLInputElement;
        expect(name.value).toBe('Pipeline review');
        expect(document.getElementById('agent-builder-tool-crm_list_deals')!.getAttribute('aria-checked')).toBe('true');
        expect(document.getElementById('agent-builder-tool-crm_get_sales_metrics')!.getAttribute('aria-checked')).toBe('false');

        await act(async () => {
            fireEvent.click(document.getElementById('agent-builder-save')!);
        });

        expect(sent).toHaveLength(1);
        expect(sent[0]).toMatchObject({ url: '/api/t/acme/admin/agent-builder/agents', method: 'POST' });
        expect(sent[0].body).toMatchObject({
            name: 'Pipeline review',
            templateKey: 'CRM:pipelineReview',
            behaviour: { toolNames: ['crm_list_deals'], allowedTriggers: ['ASK', 'TEST_RUN'] },
        });
        expect(document.getElementById('agent-builder-notice')!.textContent).toBe(B.built);
        expect(mockRereads).toContain(BUILDER_PATH);
        expect(document.getElementById('agent-builder-sheet')).toBeTruthy();
    });

    it('ticks the skill a template names, says what skills are, and sends it', async () => {
        const skill = { origin: 'repository' as const, name: 'crm-review-well' };
        render(<AgentBuilderClient initial={builder({ skills: [skill], templates: [{ ...TEMPLATE, skillNames: [skill.name] }] })} />);
        fireEvent.click(document.getElementById('agent-builder-use-CRM-pipelineReview')!);
        const box = screen.getByRole('checkbox', { name: skill.name });
        expect(box.getAttribute('aria-checked')).toBe('true');
        expect(screen.getByRole('region', { name: B.form.skills })).toBeTruthy();
        expect(screen.getByText(B.form.skillsHint)).toBeTruthy();
        await act(async () => {
            fireEvent.click(document.getElementById('agent-builder-save')!);
        });
        expect(sent[0]!.body).toMatchObject({ behaviour: { skillRefs: [skill] } });
    });

    it('has no word about skills where there is none', () => {
        render(<AgentBuilderClient initial={builder()} />);
        fireEvent.click(document.getElementById('agent-builder-describe')!);
        expect(screen.queryByText(B.form.skills)).toBeNull();
    });

    it('names what the save would refuse beside the field, and sends nothing', async () => {
        render(<AgentBuilderClient initial={builder()} />);
        fireEvent.click(document.getElementById('agent-builder-describe')!);
        await act(async () => {
            fireEvent.click(document.getElementById('agent-builder-save')!);
        });
        expect(sent).toHaveLength(0);
        expect(screen.getByText(B.formError.NAME_LENGTH)).toBeTruthy();
        expect(screen.getByText(B.formError.INSTRUCTIONS_REQUIRED)).toBeTruthy();
        expect(document.getElementById('agent-builder-tools-error')!.textContent).toBe(B.formError.TOOLS_REQUIRED);
    });

    it('offers the start by a work item with the tools of the module that has them, and says which tool it needs', async () => {
        const { trigger, editor } = EN.agents.behaviour;
        const first = render(<AgentBuilderClient initial={builder()} />);
        fireEvent.click(document.getElementById('agent-builder-describe')!);
        expect(document.getElementById('agent-builder-trigger-ASK')).toBeTruthy();
        expect(document.getElementById('agent-builder-trigger-DELEGATION')).toBeNull();
        first.unmount();

        const pm = [...TOOLS, { name: 'pm_get_work_item', module: 'PM' as const, capability: 'read' as const }];
        answers.push({ ok: true, status: 201, body: { agentId: 'agent-9' } });
        render(<AgentBuilderClient initial={builder({ tools: pm })} />);
        fireEvent.click(document.getElementById('agent-builder-use-CRM-pipelineReview')!);
        const box = screen.getByRole('checkbox', { name: trigger.DELEGATION });
        expect(document.getElementById(box.getAttribute('aria-describedby')!)!.textContent).toBe(editor.delegationHint);
        expect(document.getElementById('agent-builder-delegation-lacks-tool')).toBeNull();
        fireEvent.click(box);
        expect(document.getElementById('agent-builder-delegation-lacks-tool')!.textContent).toBe(editor.delegationLacksTool.replace('{tool}', 'pm_get_work_item'));
        fireEvent.click(document.getElementById('agent-builder-tool-pm_get_work_item')!);
        expect(document.getElementById('agent-builder-delegation-lacks-tool')).toBeNull();
        await act(async () => {
            fireEvent.click(document.getElementById('agent-builder-save')!);
        });
        expect(sent[0].body).toMatchObject({ behaviour: { toolNames: ['crm_list_deals', 'pm_get_work_item'], allowedTriggers: ['ASK', 'TEST_RUN', 'DELEGATION'] } });
    });

    it('shows the server sentence when the build is refused', async () => {
        answers.push({ ok: false, status: 409, body: { error: { message: 'That tool is not granted.', details: { reason: 'TOOL_NOT_GRANTED' } } } });
        render(<AgentBuilderClient initial={builder()} />);
        fireEvent.click(document.getElementById('agent-builder-use-CRM-pipelineReview')!);
        await act(async () => {
            fireEvent.click(document.getElementById('agent-builder-save')!);
        });
        expect(document.getElementById('agent-builder-form-error')!.textContent).toBe('That tool is not granted.');
        expect(document.getElementById('agent-builder-sheet')).toBeNull();
    });

    it('offers no way to build where no held module has agent tools', () => {
        render(<AgentBuilderClient initial={builder({ tools: [], templates: [] })} />);
        expect(document.getElementById('agent-builder-no-tools')!.textContent).toBe(B.noToolsHint);
        expect(document.getElementById('agent-builder-describe')).toBeNull();
    });

    it('lists each agent with what it needs next', () => {
        render(<AgentBuilderClient initial={builder({ agents: [agent({ nextStep: 'AWAIT_APPROVAL' })] })} />);
        const row = document.getElementById('agent-builder-open-agent-1')!;
        expect(within(row).getByText('Weekly pipeline')).toBeTruthy();
        expect(within(row).getByText(B.nextStep.AWAIT_APPROVAL)).toBeTruthy();
    });
});

describe('the agent sheet', () => {
    function openSheet(detail: BuilderAgentDetailWire) {
        mockSwrStore.set(builderAgentPath('agent-1'), detail);
        mockSwrStore.set(riskPath('agent-1'), RISK);
        const onChanged = jest.fn();
        render(<BuilderAgentSheet agentId="agent-1" tools={TOOLS} skills={[]} onClose={jest.fn()} onChanged={onChanged} />);
        return onChanged;
    }

    it('offers Approve only where the server would take it, and sends the hash shown', async () => {
        const submitted = version({ id: 'ver-2', version: 2, status: 'SUBMITTED', instructionsHash: 'b'.repeat(64), canDecide: true, decidedAt: null, decidedBy: null });
        const onChanged = openSheet({ agent: agent(), profile: profile([submitted, version()]) });

        expect(document.getElementById('agent-builder-approve-1')).toBeNull();
        expect(document.getElementById('agent-builder-in-force-1')).toBeTruthy();
        await act(async () => {
            fireEvent.click(document.getElementById('agent-builder-approve-2')!);
        });
        expect(sent[0]).toEqual({
            url: '/api/t/acme/admin/agent-builder/agents/agent-1/versions/2/approve',
            method: 'POST',
            body: { instructionsHash: 'b'.repeat(64) },
        });
        expect(document.getElementById('agent-builder-sheet-notice')!.textContent).toBe(B.sheet.approved.replace('{version}', '2'));
        expect(onChanged).toHaveBeenCalled();
    });

    it('disables a Test run with the reason the start would give', () => {
        openSheet({ agent: agent(), profile: profile([version({ toolNames: ['propose_finding'] })]) });
        const button = document.getElementById('agent-builder-test-run-1') as HTMLButtonElement;
        expect(button.disabled).toBe(true);
        expect(document.getElementById('agent-builder-test-run-reason-1')!.textContent).toBe(EN.agents.behaviour.testRun.reason.NO_READ_TOOL);
    });

    it('switches an approved, assessed agent on', async () => {
        openSheet({ agent: agent({ nextStep: 'SWITCH_ON' }), profile: profile([version()]) });
        expect(document.getElementById('agent-builder-switch-off')).toBeNull();
        await act(async () => {
            fireEvent.click(document.getElementById('agent-builder-switch-on')!);
        });
        expect(sent[0]).toEqual({
            url: '/api/t/acme/admin/agent-builder/agents/agent-1/status',
            method: 'POST',
            body: { status: 'ACTIVE' },
        });
        expect(document.getElementById('agent-builder-sheet-notice')!.textContent).toBe(B.sheet.switchedOn.replace('{name}', 'Weekly pipeline'));
    });

    it('opens a new version without the tools that are offered no more, and says which', async () => {
        openSheet({ agent: agent(), profile: profile([version({ toolNames: ['crm_gone', TOOLS[0]!.name] })]) });
        await act(async () => {
            fireEvent.click(document.getElementById('agent-builder-revise')!);
        });
        expect(document.getElementById('agent-builder-tools-left-out')!.textContent).toBe(B.form.toolsLeftOut.replace('{tools}', 'crm_gone'));
        expect(document.getElementById(`agent-builder-tool-${TOOLS[0]!.name}`)!.getAttribute('aria-checked')).toBe('true');
    });

    it('says what else a new version is without, in the words of the agent’s own page (#6823)', async () => {
        openSheet({ agent: agent(), profile: profile([version({ flow: { nodes: [], edges: [] } as unknown as BuilderVersionWire['flow'], modelTier: 'deep', allowedTriggers: ['ASK', 'MESSAGE'] })]) });
        await act(async () => {
            fireEvent.click(document.getElementById('agent-builder-revise')!);
        });
        const { field, trigger } = EN.agents.behaviour;
        expect(document.getElementById('agent-builder-settings-left-out')!.textContent).toBe(B.form.settingsLeftOut.replace('{settings}', [B.form.drawnFlow, field.modelTier, trigger.MESSAGE].join(', ')));
        expect(document.getElementById('agent-builder-tools-left-out')).toBeNull();
    });

    it('shows whoever approves which skills a version is taught with, and a new version keeps them', async () => {
        const skill = { origin: 'repository' as const, name: 'crm-review-well' };
        const taught = version({ skillRefs: [skill, { origin: 'repository', name: 'crm-gone' }], status: 'SUBMITTED', canDecide: true } as Partial<BuilderVersionWire>);
        openSheet({ agent: agent(), profile: profile([taught], { options: { tools: TOOLS.map((t) => t.name), skills: [skill] } } as Partial<BuilderProfileWire>) });
        expect(document.getElementById('agent-builder-approve-1')).toBeTruthy();
        const term = screen.getByText(B.sheet.skillsLabel);
        expect(term.parentElement!.textContent).toContain('crm-review-well');
        expect(term.parentElement!.textContent).toContain('crm-gone');
        await act(async () => {
            fireEvent.click(document.getElementById('agent-builder-revise')!);
        });
        expect(screen.getByRole('checkbox', { name: skill.name }).getAttribute('aria-checked')).toBe('true');
        expect(document.getElementById('agent-builder-skills-left-out')!.textContent).toBe(B.form.skillsLeftOut.replace('{skills}', 'crm-gone'));
    });

    it('starts a Test run and shows its status and error', async () => {
        mockSwrStore.set(runPath('run-1'), { id: 'run-1', status: 'FAILED', errorMessage: 'The model refused.' });
        openSheet({ agent: agent({ status: 'ACTIVE', nextStep: 'ON' }), profile: profile([version()]) });
        answers.push({ ok: true, status: 201, body: { runId: 'run-1', status: 'RUNNING', runKey: 'agent-profile:prof-1@v1:test-run' } });
        await act(async () => {
            fireEvent.click(document.getElementById('agent-builder-test-run-1')!);
        });
        expect(sent[0]).toMatchObject({ url: '/api/t/acme/admin/agent-builder/agents/agent-1/versions/1/test-run', method: 'POST' });
        const run = document.getElementById('agent-builder-run')!;
        expect(within(run).getByText(EN.agents.runs.status.FAILED)).toBeTruthy();
        expect(document.getElementById('agent-builder-run-error')!.textContent).toBe('The model refused.');
    });
});

describe('the AI features entry', () => {
    it('links the builder while it offers tools or agents', () => {
        mockSwrStore.set(BUILDER_PATH, { tools: TOOLS, agents: [] });
        render(<AgentBuilderSection />);
        const link = document.getElementById('ai-features-agent-builder-link') as HTMLAnchorElement;
        expect(link.getAttribute('href')).toBe('/t/acme/admin/agent-builder');
    });

    it('shows nothing where the builder has nothing to offer', () => {
        mockSwrStore.set(BUILDER_PATH, { tools: [], agents: [] });
        const { container } = render(<AgentBuilderSection />);
        expect(container.innerHTML).toBe('');
    });
});
