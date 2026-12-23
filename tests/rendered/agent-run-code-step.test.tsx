/**
 * Agent code execution, Step 5 — the run page.
 *
 * DONE WHEN (docs/agent-code-execution-design.md, "Step 5 — The run page"): a
 * rendered test shows a run's code, output and chart, and the attach action
 * opens a proposal rather than writing Evidence. This file is that test.
 */
import { render, screen, within, fireEvent, waitFor } from '@testing-library/react';

jest.mock('next/navigation', () => ({
    useRouter: () => ({ push: jest.fn(), refresh: jest.fn(), back: jest.fn() }),
    useParams: () => ({ tenantSlug: 'acme' }),
    usePathname: () => '/t/acme/agents/runs/run-1',
    useSearchParams: () => new URLSearchParams(),
}));

jest.mock('next-intl', () => {
    const en = jest.requireActual('../../messages/en.json');
    const lookup = (ns: string, key: string) =>
        `${ns}.${key}`.split('.').reduce<unknown>(
            (o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined),
            en,
        );
    const make = (ns: string) => (key: string, params?: Record<string, unknown>) => {
        let v = lookup(ns, key);
        if (typeof v !== 'string') return key;
        // An ICU plural is formatted for real, so a count reads as the
        // product shows it rather than as the raw pattern.
        if (params) {
            v = (v as string).replace(
                /\{(\w+), plural, one \{([^{}]*)\} other \{([^{}]*)\}\}/g,
                (_m, name: string, one: string, other: string) =>
                    (Number(params[name]) === 1 ? one : other).replace(/#/g, String(params[name])),
            );
        }
        if (params) for (const [p, val] of Object.entries(params)) {
            v = (v as string).replace(new RegExp('\\{' + p + '\\}', 'g'), String(val));
        }
        return v;
    };
    return { useTranslations: (ns: string) => make(ns) };
});

jest.mock('@/lib/tenant-context-provider', () => ({
    ...jest.requireActual('@/lib/tenant-context-provider'),
    useTenantApiUrl: () => (path: string) => `/api/t/acme${path}`,
    useTenantHref: () => (path: string) => `/t/acme${path}`,
}));

jest.mock('@/lib/hooks/use-tenant-swr', () => ({
    useTenantSWR: () => ({
        data: { rows: [{ id: 'ctl-1', name: 'Access review', code: 'AC-1', annexId: null }], complete: true },
        error: undefined,
        isLoading: false,
        mutate: jest.fn(),
    }),
}));

import {
    AgentRunDetailClient,
    type RunStepRow,
    type RunHeader,
} from '@/app/t/[tenantSlug]/(app)/agents/runs/[runId]/AgentRunDetailClient';
import { CODE_STEP_OUTPUT_KEY, type RunCodeFileSummary } from '@/lib/agentic/code-execution/code-step-view';
import { ProposalDiffPanel } from '@/components/agentic/ProposalDiffPanel';
import type { ProposalDiff } from '@/lib/agentic/proposal-diff-status';

const EN = jest.requireActual('../../messages/en.json') as {
    agents: { runs: { detail: { code: Record<string, string> & { attach: Record<string, string> } } } };
};
const C = EN.agents.runs.detail.code;

const RUN: RunHeader = {
    id: 'run-1',
    workflowKey: 'nightly-review',
    workflowName: 'Nightly review',
    status: 'COMPLETED',
    driver: 'STATIC',
    stepCount: 3,
    costTokens: 1200,
    startedAt: '2026-09-01T10:00:00.000Z',
    completedAt: '2026-09-01T10:04:00.000Z',
    summary: null,
    errorMessage: null,
    parentExecutionId: null,
    mountedSkills: null,
};

function step(over: Partial<RunStepRow> = {}): RunStepRow {
    return {
        id: `s-${over.seq ?? 0}`,
        seq: 0,
        kind: 'READ',
        status: 'DONE',
        tool: 'list_risks',
        scope: 'READ_TENANT_DATA',
        guardVerdict: null,
        guardRuleIds: [],
        costTokens: null,
        label: 'posture',
        at: '2026-09-01T10:00:05.000Z',
        actorUserId: null,
        inputJson: null,
        outputJson: null,
        decisionDigest: null,
        spanDerivedDecision: false,
        // #3473 part 3 — null for every step that is not a delegation, which
        // is every step in these fixtures.
        delegation: null,
        subagent: null,
        compaction: null,
        modelTurn: null,
        textWithheld: false,
        proposals: [],
        ...over,
    };
}

const PROGRAM = 'import json\nrisks = json.load(open("/work/in/risks.json"))\nprint(len(risks))';
const SHA = 'a'.repeat(64);

const FILES: RunCodeFileSummary[] = [
    { artefactId: 'art-chart', stepSeq: 1, name: 'chart.png', size: 2048, sha256: SHA, display: 'IMAGE' },
    { artefactId: 'art-csv', stepSeq: 1, name: 'counts.csv', size: 64, sha256: 'b'.repeat(64), display: 'DOWNLOAD' },
    { artefactId: 'art-svg', stepSeq: 1, name: 'chart.svg', size: 300, sha256: 'c'.repeat(64), display: 'DOWNLOAD' },
];

function codeStep(over: Partial<RunStepRow> = {}): RunStepRow {
    return step({
        id: 's-1',
        seq: 1,
        kind: 'TOOL_CALL',
        tool: 'run_code',
        label: 'run_code',
        inputJson: JSON.stringify({ language: 'python', code: PROGRAM, inputs: [{ name: 'risks', toolUseId: 'tu-1' }] }),
        outputJson: JSON.stringify({
            [CODE_STEP_OUTPUT_KEY]: {
                exitCode: 0,
                signal: null,
                stdout: '42\n',
                stdoutTruncated: false,
                stderr: 'warning: <b>not markup</b>',
                stderrTruncated: true,
                runnerRefused: false,
                files: FILES.map(({ artefactId, name, size, sha256 }) => ({ artefactId, name, size, sha256 })),
                filesTruncated: false,
                filesRefusedCount: 0,
            },
        }),
        ...over,
    });
}

function renderCode(steps: RunStepRow[], extra: { canAttachEvidence?: boolean; codeFiles?: RunCodeFileSummary[] } = {}) {
    return render(
        <AgentRunDetailClient tenantSlug="acme" run={RUN} steps={steps} codeFiles={extra.codeFiles ?? FILES} canAttachEvidence={extra.canAttachEvidence} />,
    );
}

describe("a run_code step shows the program, its output and its chart", () => {
    it('shows the program, the inputs it named, the exit code, stdout and stderr as text', () => {
        renderCode([codeStep()]);
        const panel = screen.getByTestId('code-step-1');
        expect(within(panel).getByTestId('code-step-1-program').textContent).toBe(PROGRAM);
        expect(within(panel).getByTestId('code-step-1-inputs').textContent).toContain('risks');
        expect(within(panel).getByTestId('code-step-1-exit').textContent).toBe(C.exit.replace('{code}', '0'));
        expect(within(panel).getByTestId('code-step-1-stdout').textContent).toBe('42\n');
        // Escaped by React: the markup a program printed is text, never HTML.
        const stderr = within(panel).getByTestId('code-step-1-stderr');
        expect(stderr.textContent).toBe('warning: <b>not markup</b>');
        expect(stderr.querySelector('b')).toBeNull();
        expect(within(panel).getByText(C.truncated)).toBeInTheDocument();
    });

    it('shows the chart inline, from the run\'s file route, and links every file', () => {
        renderCode([codeStep()]);
        const img = screen.getByTestId('code-file-image-art-chart') as HTMLImageElement;
        expect(img.getAttribute('src')).toBe('/api/t/acme/agent-runs/run-1/code-files/art-chart');
        expect(screen.getByTestId('code-file-download-art-chart').getAttribute('href')).toBe(
            '/api/t/acme/agent-runs/run-1/code-files/art-chart',
        );
    });

    it('a CSV and an SVG are links only, never inline', () => {
        renderCode([codeStep()]);
        expect(screen.queryByTestId('code-file-image-art-csv')).toBeNull();
        expect(screen.queryByTestId('code-file-image-art-svg')).toBeNull();
        expect(screen.getByTestId('code-file-download-art-svg')).toBeInTheDocument();
    });

    it('a step recorded before Step 5 says its output was not kept, and still lists its files', () => {
        renderCode([codeStep({ outputJson: null })]);
        expect(screen.getByTestId('code-step-1-no-output').textContent).toBe(C.outputNotKept);
        expect(screen.getByTestId('code-file-download-art-csv')).toBeInTheDocument();
    });

    it('any other step keeps the raw input and output disclosures', () => {
        renderCode([step({ seq: 0, id: 's-0', kind: 'READ', tool: 'list_risks', inputJson: '{"q":1}' })]);
        expect(screen.queryByTestId('code-step-0')).toBeNull();
        expect(screen.getByText('{"q":1}')).toBeInTheDocument();
    });
});

describe('"Attach as evidence" queues a proposal and writes no evidence', () => {
    const fetchMock = jest.fn();
    beforeEach(() => {
        fetchMock.mockReset();
        fetchMock.mockResolvedValue({
            ok: true,
            json: async () => ({ id: 'prop-1', kind: 'EVIDENCE', status: 'PENDING' }),
        });
        (global as unknown as { fetch: typeof fetch }).fetch = fetchMock as unknown as typeof fetch;
    });

    it('is not offered while the server says the kind cannot be proposed', () => {
        renderCode([codeStep()], { canAttachEvidence: false });
        expect(screen.queryByTestId('code-file-attach-art-chart')).toBeNull();
    });

    it('opens a dialog that says nothing is added until a person approves, and POSTs the proposal route only', async () => {
        renderCode([codeStep()], { canAttachEvidence: true });
        fireEvent.click(screen.getByTestId('code-file-attach-art-chart'));
        expect(screen.getAllByText(C.attach.body).length).toBeGreaterThan(0);

        const title = document.getElementById('attach-evidence-title') as HTMLInputElement;
        expect(title.value).toBe('chart.png');
        fireEvent.change(title, { target: { value: 'Q3 risk chart' } });
        fireEvent.click(document.getElementById('attach-evidence-submit') as HTMLElement);

        await waitFor(() => expect(screen.getByTestId('attach-evidence-queued')).toBeInTheDocument());
        expect(fetchMock).toHaveBeenCalledTimes(1);
        const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
        expect(url).toBe('/api/t/acme/agent-runs/run-1/code-files/art-chart/evidence-proposal');
        expect(init.method).toBe('POST');
        expect(JSON.parse(String(init.body))).toEqual({ title: 'Q3 risk chart', description: null, controlIds: [] });
        // Nothing reached an evidence route.
        for (const [calledUrl] of fetchMock.mock.calls as [string][]) {
            expect(calledUrl).not.toMatch(/\/evidence(\/|$|\?)/);
        }
        expect(screen.getByText(C.attach.queued)).toBeInTheDocument();
    });

    it('shows the server\'s refusal and stays open', async () => {
        fetchMock.mockResolvedValueOnce({
            ok: false,
            json: async () => ({ error: { message: 'This file cannot be stored as evidence in this workspace.' } }),
        });
        renderCode([codeStep()], { canAttachEvidence: true });
        fireEvent.click(screen.getByTestId('code-file-attach-art-csv'));
        fireEvent.click(document.getElementById('attach-evidence-submit') as HTMLElement);
        await waitFor(() => expect(document.getElementById('attach-evidence-error')).not.toBeNull());
        expect(screen.queryByTestId('attach-evidence-queued')).toBeNull();
    });
});

describe('an EVIDENCE proposal is reviewed as the file approval would upload', () => {
    const field = (name: string, after: string) => ({ field: name, before: null, after, changed: true, baseHasField: true });
    const diff = (display: 'IMAGE' | 'DOWNLOAD', fileName: string): ProposalDiff => ({
        status: 'CREATE',
        fields: [field('title', 'Quarterly access chart'), field('fileName', fileName), field('sha256', 'a'.repeat(64))],
        baseDigest: null,
        comparedFieldCount: 0,
        evidenceFile: { runId: 'run-1', artefactId: 'art-9', fileName, display },
    });

    it('shows the chart inline from the run\'s file route, beside its fields and a link to the run', async () => {
        render(<ProposalDiffPanel proposalId="p-1" diff={diff('IMAGE', 'chart.png')} approveAction={null} />);
        // The view is loaded on demand, so it arrives after the first render.
        const image = await screen.findByTestId('code-file-image-art-9');
        expect(image.getAttribute('src')).toBe('/api/t/acme/agent-runs/run-1/code-files/art-9');
        expect(screen.getByText('Quarterly access chart')).toBeTruthy();
        expect(screen.getByRole('link', { name: C.openRun }).getAttribute('href')).toBe('/t/acme/agents/runs/run-1');
    });

    it('a file that is not an image is a download link only', async () => {
        render(<ProposalDiffPanel proposalId="p-2" diff={diff('DOWNLOAD', 'drawing.svg')} approveAction={null} />);
        const link = await screen.findByTestId('code-file-download-art-9');
        expect(link.getAttribute('download')).toBe('drawing.svg');
        expect(screen.queryByTestId('code-file-image-art-9')).toBeNull();
    });
});
