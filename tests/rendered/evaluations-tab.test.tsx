/**
 * THE EVALUATIONS TAB ON /agents/reports, rendered (Ragas 3.3).
 *
 *   1. ONE OR TWO RUNS ARE FIGURES, NOT A TREND. Every value is on the page and
 *      nothing is drawn; the tab says how many comparable runs there are and
 *      how many a line needs. A line appears only for a figure the server sent
 *      a trend for.
 *   2. NO RECORD IS AN ALERT, never an empty state, and a record that could not
 *      be read is named with its reason.
 *   3. A FIGURE NOT MEASURED SAYS WHY, and shows neither a zero nor a verdict.
 *   4. BULGARIAN: every sentence of the tab, with the numbers written the
 *      Bulgarian way.
 *   5. The page offers the tab only on the server's answer.
 *
 * The catalogues are the real ones, and a missing message or value throws.
 * Every absence is asserted beside something present from the same render.
 */
import * as React from 'react';
import { render, screen, within } from '@testing-library/react';

let mockLocale: 'en' | 'bg' = 'en';
jest.mock('next-intl', () => {
    const catalogues = {
        en: jest.requireActual('../../messages/en.json') as unknown,
        bg: jest.requireActual('../../messages/bg.json') as unknown,
    };
    type Values = Record<string, string | number>;
    // The ICU engine is ESM, which Jest cannot load: this evaluates the flat
    // `one`/`other` plurals the catalogue uses. A value nobody passed throws.
    const PLURAL = /\{(\w+), plural, one \{([^{}]*)\} other \{([^{}]*)\}\}/g;
    const format = (text: string, values: Values) => {
        const need = (name: string) => {
            if (!(name in values)) throw new Error(`no value for {${name}} in "${text}"`);
            return String(values[name]);
        };
        return text
            .replace(PLURAL, (_b, name: string, one: string, other: string) => (need(name) === '1' ? one : other).replace(/#/g, need(name)))
            .replace(/\{(\w+)\}/g, (_b, name: string) => need(name));
    };
    const cache = new Map<string, (key: string, values?: Values) => string>();
    const make = (ns: string) => {
        const locale = mockLocale;
        const id = `${locale}:${ns}`;
        const hit = cache.get(id);
        if (hit) return hit;
        const t = (key: string, values: Values = {}) => {
            const text = `${ns}.${key}`
                .split('.')
                .reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined), catalogues[locale]);
            if (typeof text !== 'string') throw new Error(`no ${locale} message ${ns}.${key}`);
            return format(text, values);
        };
        cache.set(id, t);
        return t;
    };
    return { useTranslations: (ns: string) => make(ns), useLocale: () => mockLocale };
});

jest.mock('next/navigation', () => ({
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), back: jest.fn() }),
    useParams: () => ({ tenantSlug: 'acme' }),
    usePathname: () => '/t/acme/agents/reports',
    useSearchParams: () => new URLSearchParams('tab=evaluations'),
}));

jest.mock('@/lib/tenant-context-provider', () => ({
    ...jest.requireActual('@/lib/tenant-context-provider'),
    useTenantHref: () => (p: string) => `/t/acme${p}`,
    useTenantApiUrl: () => (p: string) => `/api/t/acme${p}`,
}));

jest.mock('@/components/ui/tooltip', () => ({
    __esModule: true,
    Tooltip: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    TooltipProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    InfoTooltip: ({ content }: { content: string }) => <span>{content}</span>,
    DynamicTooltipWrapper: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

import { ReportsClient } from '@/app/t/[tenantSlug]/(app)/agents/reports/ReportsClient';
import { EvaluationsTab } from '@/app/t/[tenantSlug]/(app)/agents/reports/evaluations/EvaluationsTab';
import type { RagFigureReading, RagFigureView, RagHistoryRun, RagHistoryView } from '@/lib/ai/evals/rag-history-view';

const run = (n: number, over: Partial<RagHistoryRun> = {}): RagHistoryRun => ({
    file: `rev${n}.json`,
    ranAt: `2026-12-0${n}T08:00:00.000Z`,
    status: 'COMPLETE',
    revisionId: `${n}${n}${n}${n}${n}${n}${n}${n}ffffffff`,
    embeddingModel: 'intfloat/multilingual-e5-small',
    rerankModel: null,
    chunker: 'paragraph@1',
    judgeModel: 'claude-haiku-4-5',
    answerModel: 'claude-sonnet-5-5',
    cases: 52,
    spendUsd: 3.901524,
    comparable: true,
    ...over,
});

const reading = (n: number, value: number | null, over: Partial<RagFigureReading> = {}): RagFigureReading => ({
    file: `rev${n}.json`,
    value,
    covered: 18,
    of: 18,
    meets: value === null ? null : value >= 0.7,
    ...over,
});

const relevancy = (readings: RagFigureReading[], trend: RagFigureView['trend'] = null): RagFigureView => ({
    id: 'answerRelevancy',
    unit: 'score',
    better: 'HIGHER',
    floor: { bound: 0.7, direction: 'AT_LEAST' },
    readings,
    trend,
});

const view = (over: Partial<RagHistoryView> = {}): RagHistoryView => ({
    runs: [run(2), run(1)],
    olderRuns: 0,
    moduleRuns: 0,
    unreadable: [],
    figures: [relevancy([reading(2, 0.8125), reading(1, 0.65)])],
    minTrendRuns: 3,
    ...over,
});

const line = () => document.querySelector('[data-trend-card]');
const readingsOf = (id: string) =>
    within(screen.getByTestId(`evaluations-readings-${id}`))
        .getAllByRole('listitem')
        .map((li) => li.textContent);

beforeEach(() => {
    mockLocale = 'en';
});

describe('1. one or two runs are figures, not a trend', () => {
    it('lists every value against its floor, newest first, and draws no line', () => {
        render(<EvaluationsTab view={view()} />);
        const [newest, older] = readingsOf('answerRelevancy');
        expect(newest).toContain('0.813');
        expect(newest).toContain('18 of 18');
        expect(newest).toContain('Met');
        expect(older).toContain('0.650');
        expect(older).toContain('Missed');
        expect(screen.getByTestId('evaluations-floor-answerRelevancy')).toHaveTextContent('Floor: at least 0.700.');
        expect(line()).toBeNull();
        expect(screen.getByTestId('evaluations-trend-rule')).toHaveTextContent(/^2 of the 2 runs shown .* once 3 such runs have measured it/);
    });

    it('draws a line for the figure that has a trend, and for no other', () => {
        const runs = [run(3), run(2), run(1)];
        const trend = [0.65, 0.8125, 0.9].map((value, i) => ({ ranAt: runs[2 - i].ranAt, value }));
        render(
            <EvaluationsTab
                view={view({
                    runs,
                    figures: [
                        relevancy([reading(3, 0.9), reading(2, 0.8125), reading(1, 0.65)], trend),
                        { id: 'noiseSensitivity', unit: 'score', better: 'LOWER', floor: null, trend: null, readings: [reading(3, 0.2, { meets: null })] },
                    ],
                })}
            />,
        );
        expect(document.querySelectorAll('[data-trend-card]')).toHaveLength(1);
        const card = within(screen.getByTestId('evaluations-figure-answerRelevancy'));
        expect(card.getByRole('img', { name: /Answer relevancy: 3 comparable runs/ })).toBeInTheDocument();
        // The values are still listed: nothing depends on reading them off the line.
        expect(readingsOf('answerRelevancy')).toHaveLength(3);
        expect(readingsOf('noiseSensitivity')[0]).toContain('0.200');
        expect(screen.getByTestId('evaluations-floor-noiseSensitivity')).toHaveTextContent('Lower is better. No floor yet');
    });
});

describe('2. a missing or unreadable record is a finding', () => {
    it('no record at all is an alert, and no figure is shown', () => {
        render(<EvaluationsTab view={view({ runs: [], figures: [relevancy([])] })} />);
        const alert = screen.getByTestId('evaluations-none');
        expect(alert).toHaveAttribute('role', 'alert');
        expect(alert).toHaveTextContent('No evaluation record');
        expect(screen.queryByTestId('evaluations-figure-answerRelevancy')).toBeNull();
    });

    it('names each record it could not read, beside the runs it could', () => {
        render(<EvaluationsTab view={view({ unreadable: [{ file: 'bad.json', reason: 'NOT_JSON' }] })} />);
        const alert = screen.getByTestId('evaluations-unreadable');
        expect(alert).toHaveAttribute('role', 'alert');
        expect(alert).toHaveTextContent('1 record could not be read');
        expect(alert).toHaveTextContent('bad.json: NOT_JSON');
        expect(screen.getByTestId('evaluations-run-rev2.json')).toBeInTheDocument();
    });

    it('says how many older runs are left out', () => {
        render(<EvaluationsTab view={view({ olderRuns: 2 })} />);
        expect(screen.getByTestId('evaluations-older')).toHaveTextContent('2 older runs are not shown.');
        expect(screen.queryByTestId('evaluations-module-runs')).toBeNull();
    });

    it('says how many records are of a module’s own search, also where there is no other', () => {
        render(<EvaluationsTab view={view({ runs: [], moduleRuns: 1 })} />);
        expect(screen.getByTestId('evaluations-module-runs')).toHaveTextContent('1 record is about the search of a single module and is not shown here.');
    });
});

describe('3. a figure that was not measured says why', () => {
    it('for a run without it, a run stopped by the budget, and too few questions', () => {
        render(
            <EvaluationsTab
                view={view({
                    runs: [run(4, { status: 'BUDGET_EXHAUSTED', comparable: false }), run(3), run(2), run(1, { comparable: false })],
                    figures: [
                        relevancy([
                            reading(4, null),
                            reading(3, null, { covered: 0, of: 0 }),
                            reading(2, null, { covered: 9, of: 18 }),
                            reading(1, 0.9),
                        ]),
                    ],
                })}
            />,
        );
        const [stopped, absent, few, measured] = readingsOf('answerRelevancy');
        expect(stopped).toContain('Stopped by the budget');
        expect(absent).toContain('Not measured in this run');
        expect(few).toContain('Not measured over enough questions (9 of 18)');
        // No reason reads as a verdict or as a zero.
        const verdictOrZero = (readings: readonly (string | null)[]) => readings.filter((r) => /Met|Missed|0\.000/.test(r ?? ''));
        expect(verdictOrZero([stopped, absent, few])).toEqual([]);
        expect(verdictOrZero([measured])).toHaveLength(1);
        expect(measured).toContain('Met');
        expect(screen.getByTestId('evaluations-run-rev4.json')).toHaveTextContent('Stopped by the budget');
        expect(screen.getByTestId('evaluations-run-rev1.json')).toHaveTextContent('Measured differently: not in the trend');
        expect(screen.getByTestId('evaluations-run-rev3.json')).not.toHaveTextContent('Measured differently');
    });
});

describe('4. in Bulgarian', () => {
    it('every sentence is Bulgarian and the numbers take a decimal comma', () => {
        mockLocale = 'bg';
        render(
            <EvaluationsTab
                view={view({
                    unreadable: [
                        { file: 'x.json', reason: 'NOT_JSON' },
                        { file: 'y.json', reason: 'NOT_JSON' },
                    ],
                    figures: [
                        relevancy([reading(2, 0.8125), reading(1, 0.65)]),
                        { id: 'retrievalLatency', unit: 'ms', better: 'LOWER', floor: { bound: 300, direction: 'AT_MOST' }, trend: null, readings: [reading(2, 12.34)] },
                    ],
                })}
            />,
        );
        expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent('Качество на търсенето и отговорите (Ragas)');
        expect(screen.getByTestId('evaluations-unreadable')).toHaveTextContent('2 записа не можаха да бъдат прочетени');
        expect(readingsOf('answerRelevancy')[0]).toMatch(/0,813.*18 от 18.*Спазен/);
        expect(readingsOf('retrievalLatency')[0]).toContain('12,3 ms');
        expect(screen.getByTestId('evaluations-floor-retrievalLatency')).toHaveTextContent('Таван: най-много 300,0 ms.');
        expect(screen.getByTestId('evaluations-run-rev2.json')).toHaveTextContent('52 въпроса, отговори от claude-sonnet-5-5, оценени от claude-haiku-4-5, 3,90 USD');
    });
});

describe('5. the page offers the tab on the server’s answer', () => {
    const page = async (canReadEvaluations?: boolean) => {
        render(
            <ReportsClient
                canReadMemories={false}
                tab="evaluations"
                tenantSlug="acme"
                evaluations={view()}
                canReviewProposals
                canCompose
                canInvestigate={false}
                canExport={false}
                canReadEvaluations={canReadEvaluations}
            />,
        );
        // The tab's body is loaded on demand.
        expect(await screen.findByTestId('reports-evaluations')).toBeInTheDocument();
    };
    const tab = () => document.querySelector('#reports-tab-evaluations');

    it('with a link to it when the workspace may read it', async () => {
        await page(true);
        expect(tab()).toHaveAttribute('href', '/t/acme/agents/reports?tab=evaluations');
        expect(tab()).toHaveTextContent('Evaluations');
    });

    it.each([[false], [undefined]])('and not otherwise (%s)', async (answer) => {
        await page(answer);
        expect(document.querySelector('#reports-tab-harness')).not.toBeNull();
        expect(tab()).toBeNull();
    });
});
