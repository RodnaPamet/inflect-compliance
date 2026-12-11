/**
 * #6288 — THE EVALUATION TAB of one external NIS2 assessment.
 *
 *   • "Evaluate evidence" is offered to an administrator, and held while no
 *     file has been read or a run is already going;
 *   • a refusal is shown as the sentence for its reason, never a raw code;
 *   • a failed run and a partial run say why, in words;
 *   • every verdict is marked as an AI draft, and a verdict the citation check
 *     lowered says so in its sheet, beside the quotes that were kept.
 *
 * #6289 — the assessor's review:
 *   • a reviewed row shows its FINAL verdict and who confirmed it;
 *   • the sheet accepts a draft, or overrides it only with a note, and a
 *     not-assessed question cannot be accepted;
 *   • the filters narrow the table by review state;
 *   • evaluating again after reviews asks first.
 *
 * #6290 — the deliverable and the opt-in task:
 *   • "Download spreadsheet" links to the export once a run has finished;
 *   • a confirmed gap offers "Create task" to an administrator and POSTs it;
 *     a draft gap asks for confirmation first; a met verdict offers nothing;
 *   • a gap that already has a task links to it instead.
 */
import { render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react';

jest.mock('next-intl', () => {
    const en = require('../../messages/en.json') as Record<string, unknown>;
    const walk = (root: unknown, path: string): unknown =>
        path.split('.').reduce<unknown>(
            (o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined),
            root,
        );
    const cache = new Map<string, (key: string, params?: Record<string, unknown>) => string>();
    const make = (ns: string) => {
        const hit = cache.get(ns);
        if (hit) return hit;
        const t = (key: string, params?: Record<string, unknown>) => {
            let v = walk(walk(en, ns), key);
            if (typeof v !== 'string') return key;
            if (params)
                for (const [p, val] of Object.entries(params))
                    v = (v as string).replace(new RegExp('\\{' + p + '\\}', 'g'), String(val));
            return v as string;
        };
        Object.assign(t, { has: (key: string) => typeof walk(walk(en, ns), key) === 'string' });
        cache.set(ns, t);
        return t;
    };
    return { useTranslations: (ns: string) => make(ns), useLocale: () => 'en' };
});

jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn(), refresh: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/audits/nis2-gap/external/a1',
    useSearchParams: () => new URLSearchParams(),
}));

const swr = jest.fn();
const mutate = jest.fn(async () => undefined);
jest.mock('@/lib/hooks/use-tenant-swr', () => ({
    useTenantSWR: (key: string | null) => ({ data: swr(key), mutate }),
}));
jest.mock('@/lib/tenant-context-provider', () => ({
    useTenantApiUrl: () => (path: string) => `/api/t/acme${path}`,
    useTenantHref: () => (path: string) => `/t/acme${path}`,
}));
const toastError = jest.fn();
const toastSuccess = jest.fn();
jest.mock('@/components/ui/hooks', () => ({
    ...jest.requireActual('@/components/ui/hooks'),
    useToast: () => ({ error: toastError, success: toastSuccess }),
}));

import {
    ExternalEvaluationPanel,
    type EvaluationItem,
    type EvaluationRun,
} from '@/app/t/[tenantSlug]/(app)/audits/nis2-gap/external/[assessmentId]/ExternalEvaluationPanel';

const run = (over: Partial<EvaluationRun> = {}): EvaluationRun => ({
    id: 'r1',
    status: 'COMPLETED',
    statusReason: null,
    provider: 'anthropic',
    model: 'claude-opus-5-5',
    domainsTotal: 15,
    domainsDone: 15,
    filesRead: 2,
    passagesSent: 40,
    createdAt: '2026-12-10T10:00:00.000Z',
    startedAt: '2026-12-10T10:00:01.000Z',
    finishedAt: '2026-12-10T10:09:00.000Z',
    ...over,
});

const item = (questionId: string, over: Partial<EvaluationItem> = {}): EvaluationItem => ({
    questionId,
    domainId: 1,
    domainCode: 'GOV',
    domainName: { en: 'Governance' },
    question: { en: `Question ${questionId}?` },
    legalBasis: 'Art 21(2)(a)',
    verdict: 'MET',
    verdictReason: null,
    modelVerdict: null,
    rationale: 'The board approves the policy.',
    gap: null,
    remediation: [],
    citations: [],
    citationsDropped: 0,
    review: null,
    ...over,
});

const fetchMock = jest.fn();
/** jsdom has no `Response`: the panel reads `ok` and `json()` only. */
const reply = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body });
beforeEach(() => {
    swr.mockReset();
    mutate.mockClear();
    toastError.mockClear();
    fetchMock.mockReset();
    global.fetch = fetchMock as unknown as typeof fetch;
});
afterEach(cleanup);

describe('ExternalEvaluationPanel', () => {
    it('offers "Evaluate evidence" to an administrator once a file has been read', async () => {
        swr.mockReturnValue({ run: null, items: [] });
        fetchMock.mockResolvedValue(reply(202, {}));
        render(<ExternalEvaluationPanel assessmentId="a1" canRun readyCount={1} />);
        const button = screen.getByTestId('nis2-evaluation-start');
        expect(button).toHaveTextContent('Evaluate evidence');
        expect(button).not.toBeDisabled();
        fireEvent.click(button);
        await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
        expect(fetchMock.mock.calls[0][0]).toBe('/api/t/acme/audits/nis2-gap/external/a1/evaluation');
        expect(fetchMock.mock.calls[0][1]).toMatchObject({ method: 'POST' });
        await waitFor(() => expect(mutate).toHaveBeenCalled());
    });

    it('holds the button with no read file, and offers it to nobody but an administrator', () => {
        swr.mockReturnValue({ run: null, items: [] });
        const { unmount } = render(<ExternalEvaluationPanel assessmentId="a1" canRun readyCount={0} />);
        expect(screen.getByTestId('nis2-evaluation-start')).toBeDisabled();
        unmount();
        render(<ExternalEvaluationPanel assessmentId="a1" canRun={false} readyCount={3} />);
        expect(screen.queryByTestId('nis2-evaluation-start')).toBeNull();
    });

    it('holds the button while a run is going, and shows its progress', () => {
        swr.mockReturnValue({ run: run({ status: 'RUNNING', domainsDone: 4, finishedAt: null }), items: [] });
        render(<ExternalEvaluationPanel assessmentId="a1" canRun readyCount={1} />);
        expect(screen.getByTestId('nis2-evaluation-start')).toBeDisabled();
        expect(screen.getByTestId('nis2-evaluation-progress').textContent).toMatch(/4.*15/);
    });

    it('shows a refusal as the sentence for its reason', async () => {
        swr.mockReturnValue({ run: null, items: [] });
        fetchMock.mockResolvedValue(
            reply(403, { error: { code: 'FORBIDDEN', message: 'x', details: { reason: 'EXTERNAL_AI_BUSINESS_DATA_UNACKNOWLEDGED' } } }),
        );
        render(<ExternalEvaluationPanel assessmentId="a1" canRun readyCount={1} />);
        fireEvent.click(screen.getByTestId('nis2-evaluation-start'));
        await waitFor(() => expect(toastError).toHaveBeenCalledTimes(1));
        const shown = toastError.mock.calls[0][0] as string;
        expect(shown).not.toContain('EXTERNAL_AI_BUSINESS_DATA_UNACKNOWLEDGED');
        expect(shown.length).toBeGreaterThan(20);
    });

    it('says why a run failed or stopped short, in words, and an unknown reason still reads as a sentence', () => {
        swr.mockReturnValue({ run: run({ status: 'FAILED', statusReason: 'LOCAL_ONLY_RESIDENCY' }), items: [] });
        const { unmount } = render(<ExternalEvaluationPanel assessmentId="a1" canRun readyCount={1} />);
        expect(screen.getByTestId('nis2-evaluation-failed').textContent).not.toContain('LOCAL_ONLY_RESIDENCY');
        unmount();

        swr.mockReturnValue({
            run: run({ status: 'PARTIAL', statusReason: 'SOMETHING_NEW' }),
            items: [item('q1'), item('q2', { verdict: 'NOT_ASSESSED', verdictReason: 'MODEL_FAILED', rationale: null })],
        });
        render(<ExternalEvaluationPanel assessmentId="a1" canRun readyCount={1} />);
        const partial = screen.getByTestId('nis2-evaluation-partial').textContent ?? '';
        // The test's i18n stand-in does not expand plurals; the sentence is there.
        expect(partial).toMatch(/could not be assessed/);
        expect(partial).toContain('SOMETHING_NEW');
    });

    it('marks every verdict as an AI draft, and a lowered verdict says so beside its quotes', async () => {
        swr.mockReturnValue({
            run: run(),
            items: [
                item('q1', {
                    citations: [
                        { fileId: 'f1', fileName: 'isms.pdf', page: 4, sectionPath: 'Policy', quote: 'the board approves the policy every year' },
                    ],
                }),
                item('q2', {
                    verdict: 'NO_EVIDENCE',
                    verdictReason: 'NO_VERIFIED_CITATION',
                    modelVerdict: 'MET',
                    citationsDropped: 2,
                }),
            ],
        });
        render(<ExternalEvaluationPanel assessmentId="a1" canRun readyCount={1} />);
        const table = screen.getByTestId('nis2-evaluation-table');
        expect(within(table).getAllByText('AI draft').length).toBe(2);

        fireEvent.click(screen.getByTestId('nis2-evaluation-item-q1'));
        const quotes = await screen.findAllByTestId('nis2-evaluation-citation');
        expect(quotes[0].textContent).toContain('the board approves the policy every year');
        expect(quotes[0].textContent).toContain('isms.pdf');
        cleanup();

        swr.mockReturnValue({
            run: run(),
            items: [
                item('q2', {
                    verdict: 'NO_EVIDENCE',
                    verdictReason: 'NO_VERIFIED_CITATION',
                    modelVerdict: 'MET',
                    citationsDropped: 2,
                }),
            ],
        });
        render(<ExternalEvaluationPanel assessmentId="a1" canRun readyCount={1} />);
        fireEvent.click(screen.getByTestId('nis2-evaluation-item-q2'));
        await screen.findByText(/citations? (was|were) left out/);
        expect(screen.queryByTestId('nis2-evaluation-citation')).toBeNull();
    });

    describe('the review (#6289)', () => {
        const reviewed = item('q1', {
            verdict: 'PARTIAL',
            review: {
                decision: 'OVERRIDDEN',
                finalVerdict: 'NOT_MET',
                note: 'The policy is not approved.',
                reviewedAt: '2026-12-10T11:00:00.000Z',
                reviewerName: 'Ana Assessor',
            },
        });

        it('shows the final verdict and who confirmed it', async () => {
            swr.mockReturnValue({ run: run(), reviewedRunId: 'r1', items: [reviewed, item('q2')], readiness: null });
            render(<ExternalEvaluationPanel assessmentId="a1" canRun readyCount={1} />);
            expect(screen.getByTestId('nis2-evaluation-review-q1').textContent).toBe('Overridden by assessor');
            expect(screen.getByTestId('nis2-evaluation-review-q2').textContent).toBe('AI draft');
            expect(within(screen.getByTestId('nis2-evaluation-table')).getByText('Not met')).toBeTruthy();

            fireEvent.click(screen.getByTestId('nis2-evaluation-item-q1'));
            const summary = await screen.findByTestId('nis2-evaluation-review-summary');
            expect(summary.textContent).toContain('Ana Assessor');
            expect(summary.textContent).toContain('The policy is not approved.');
        });

        it('accepts a draft with a PUT, and overrides only with a note', async () => {
            swr.mockReturnValue({ run: run(), reviewedRunId: 'r1', items: [item('q2', { verdict: 'PARTIAL' })], readiness: null });
            fetchMock.mockResolvedValue(reply(200, {}));
            render(<ExternalEvaluationPanel assessmentId="a1" canRun readyCount={1} />);
            fireEvent.click(screen.getByTestId('nis2-evaluation-item-q2'));
            await screen.findByTestId('nis2-evaluation-review-form');

            expect(screen.getByTestId('nis2-evaluation-override')).toBeDisabled();
            fireEvent.click(screen.getByTestId('nis2-evaluation-accept'));
            await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
            expect(fetchMock.mock.calls[0][0]).toBe('/api/t/acme/audits/nis2-gap/external/a1/evaluation/items/q2/review');
            expect(fetchMock.mock.calls[0][1]).toMatchObject({ method: 'PUT' });
            expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ decision: 'ACCEPT', note: null });

            fireEvent.change(document.getElementById('nis2-review-note') as HTMLTextAreaElement, {
                target: { value: 'The register is incomplete.' },
            });
            expect(screen.getByTestId('nis2-evaluation-override')).not.toBeDisabled();
            fireEvent.click(screen.getByTestId('nis2-evaluation-override'));
            await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
            // The draft's own verdict is never offered as an override.
            expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({
                decision: 'OVERRIDE',
                verdict: 'MET',
                note: 'The register is incomplete.',
            });
            expect(document.getElementById('nis2-review-verdict-PARTIAL')).toBeNull();
        });

        it('offers no acceptance for a question that was not assessed, and no form to a reader', async () => {
            swr.mockReturnValue({
                run: run(),
                reviewedRunId: 'r1',
                items: [item('q3', { verdict: 'NOT_ASSESSED', verdictReason: 'MODEL_FAILED', rationale: null })],
                readiness: null,
            });
            const { unmount } = render(<ExternalEvaluationPanel assessmentId="a1" canRun readyCount={1} />);
            fireEvent.click(screen.getByTestId('nis2-evaluation-item-q3'));
            await screen.findByTestId('nis2-evaluation-review-form');
            expect(screen.queryByTestId('nis2-evaluation-accept')).toBeNull();
            unmount();

            render(<ExternalEvaluationPanel assessmentId="a1" canRun={false} readyCount={1} />);
            fireEvent.click(screen.getByTestId('nis2-evaluation-item-q3'));
            await screen.findByTestId('nis2-evaluation-sheet');
            expect(screen.queryByTestId('nis2-evaluation-review-form')).toBeNull();
        });

        it('shows the score as provisional until every scored question is confirmed', () => {
            swr.mockReturnValue({
                run: run(),
                reviewedRunId: 'r1',
                items: [reviewed, item('q2')],
                readiness: { overall: 42, gapCount: 3, fineExposureGaps: 1, answered: 2, total: 116, confirmed: 1, provisional: true },
            });
            render(<ExternalEvaluationPanel assessmentId="a1" canRun readyCount={1} />);
            const panel = screen.getByTestId('nis2-evaluation-panel').textContent ?? '';
            expect(panel).toContain('Score (provisional)');
            expect(panel).toContain('1/2');
        });

        it('asks before evaluating again over reviewed verdicts', async () => {
            swr.mockReturnValue({ run: run(), reviewedRunId: 'r1', items: [reviewed], readiness: null });
            render(<ExternalEvaluationPanel assessmentId="a1" canRun readyCount={1} />);
            fireEvent.click(screen.getByTestId('nis2-evaluation-start'));
            expect((await screen.findAllByText('Evaluate again?')).length).toBeGreaterThan(0);
            expect(fetchMock).not.toHaveBeenCalled();
        });
    });

    describe('the spreadsheet and the opt-in task (#6290)', () => {
        const confirmedGap = item('q5', {
            verdict: 'PARTIAL',
            gap: 'No review cycle.',
            review: {
                decision: 'ACCEPTED',
                finalVerdict: 'PARTIAL',
                note: null,
                reviewedAt: '2026-12-10T11:00:00.000Z',
                reviewerName: 'Ana Assessor',
            },
        });

        it('links to the spreadsheet once a run has finished, and not before', () => {
            swr.mockReturnValue({ run: run(), reviewedRunId: 'r1', items: [item('q1')], readiness: null });
            const { unmount } = render(<ExternalEvaluationPanel assessmentId="a1" canRun={false} readyCount={1} />);
            const link = document.getElementById('nis2-evaluation-download') as HTMLAnchorElement;
            expect(link.getAttribute('href')).toBe('/api/t/acme/audits/nis2-gap/external/a1/export');
            expect(link.textContent).toBe('Download spreadsheet');
            unmount();

            swr.mockReturnValue({ run: run({ status: 'RUNNING' }), reviewedRunId: null, items: [], readiness: null });
            render(<ExternalEvaluationPanel assessmentId="a1" canRun readyCount={1} />);
            expect(document.getElementById('nis2-evaluation-download')).toBeNull();
        });

        it('creates a task for a confirmed gap with a POST', async () => {
            swr.mockReturnValue({ run: run(), reviewedRunId: 'r1', items: [confirmedGap], readiness: null });
            fetchMock.mockResolvedValue(reply(201, { taskId: 't1', key: 'TSK-7', created: true }));
            render(<ExternalEvaluationPanel assessmentId="a1" canRun readyCount={1} />);
            fireEvent.click(screen.getByTestId('nis2-evaluation-item-q5'));
            fireEvent.click(await screen.findByTestId('nis2-evaluation-task-create'));
            await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
            expect(fetchMock.mock.calls[0][0]).toBe('/api/t/acme/audits/nis2-gap/external/a1/evaluation/items/q5/task');
            expect(fetchMock.mock.calls[0][1]).toMatchObject({ method: 'POST' });
            await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith('Task TSK-7 created.'));
            expect(mutate).toHaveBeenCalled();
        });

        it('asks for confirmation before a task, offers none for a met verdict or a reader, and links an existing task', async () => {
            swr.mockReturnValue({
                run: run(),
                reviewedRunId: 'r1',
                items: [item('q6', { verdict: 'NOT_MET' }), item('q7'), { ...confirmedGap, gapTask: { id: 't9', key: 'TSK-9' } }],
                readiness: null,
            });
            const { unmount } = render(<ExternalEvaluationPanel assessmentId="a1" canRun readyCount={1} />);
            fireEvent.click(screen.getByTestId('nis2-evaluation-item-q6'));
            await screen.findByTestId('nis2-evaluation-task-needs-confirmation');
            expect(screen.queryByTestId('nis2-evaluation-task-create')).toBeNull();

            fireEvent.click(screen.getByTestId('nis2-evaluation-item-q7'));
            // The sheet now describes q7 (its question shows in the table and the sheet).
            await waitFor(() => expect(screen.getAllByText('Question q7?').length).toBeGreaterThan(1));
            expect(screen.queryByTestId('nis2-evaluation-task')).toBeNull();

            fireEvent.click(screen.getByTestId('nis2-evaluation-item-q5'));
            const exists = await screen.findByTestId('nis2-evaluation-task-exists');
            expect(exists.textContent).toBe('Task TSK-9 tracks this gap.');
            expect(screen.getByText('Open task').closest('a')?.getAttribute('href')).toBe('/t/acme/tasks/t9');
            unmount();

            render(<ExternalEvaluationPanel assessmentId="a1" canRun={false} readyCount={1} />);
            fireEvent.click(screen.getByTestId('nis2-evaluation-item-q6'));
            await screen.findByTestId('nis2-evaluation-sheet');
            expect(screen.queryByTestId('nis2-evaluation-task')).toBeNull();
        });
    });
});
