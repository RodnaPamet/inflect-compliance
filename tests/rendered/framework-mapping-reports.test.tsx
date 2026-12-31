/**
 * The framework page's two mapping reports, rendered:
 *
 *   - a requirement's Traceability sheet (`RequirementTraceabilitySheet`);
 *   - "Compare with another framework" (`FrameworkComparePanel`).
 *
 * Each shows the depth notice WHEN AND ONLY WHEN the report says the walk
 * stopped at its depth bound with a mapping one hop further (`depthLimited`),
 * naming the depth; names a cut read with its bound; reads an empty result as
 * nothing to trace or compare (never a percentage); asks for the right
 * report; and passes axe.
 */
import * as React from 'react';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { axe } from 'jest-axe';

jest.mock('next-intl', () => {
    const en = require('../../messages/en.json');
    const make = (ns: string) => {
        const dict = ns.split('.').reduce<unknown>(
            (o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined),
            en,
        ) ?? {};
        const t = (key: string, values?: Record<string, string | number>) => {
            const v = key.split('.').reduce<unknown>(
                (o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined),
                dict,
            );
            if (typeof v !== 'string') return key;
            if (!values) return v;
            return v
                .replace(/\{(\w+), plural, one \{([^}]*)\} other \{([^}]*)\}\}/g, (_m, name, one, other) =>
                    (Number(values[name]) === 1 ? one : other).replace('#', String(values[name])),
                )
                .replace(/\{(\w+)(?:, number)?\}/g, (m, name) => (name in values ? String(values[name]) : m));
        };
        t.rich = t;
        return t;
    };
    return { useTranslations: (ns: string) => make(ns), useLocale: () => 'en' };
});
jest.mock('@/lib/content-i18n/use-content-text', () => ({ useContentText: () => (s: string) => s }));

const responses = new Map<string, unknown>();
const requestedPaths: (string | null)[] = [];
const requestedOptions = new Map<string, unknown>();
const failures = new Map<string, Error>();
const mockMutate = jest.fn();
jest.mock('@/lib/hooks/use-tenant-swr', () => ({
    useTenantSWR: (path: string | null, options?: unknown) => {
        requestedPaths.push(path);
        if (path) requestedOptions.set(path, options);
        const data = path ? responses.get(path) : undefined;
        const error = path ? failures.get(path) : undefined;
        return { data, error, isLoading: path !== null && data === undefined && !error, mutate: () => mockMutate(path) };
    },
}));

import {
    RequirementTraceabilitySheet,
    TraceBody,
    type RequirementTracePayload,
} from '@/components/frameworks/RequirementTraceabilitySheet';
import {
    ComparisonBody,
    FrameworkComparePanel,
    type FrameworkComparisonPayload,
} from '@/components/frameworks/FrameworkComparePanel';

const en = require('../../messages/en.json');
const depthSentence = (depth: number) =>
    (en.frameworks.detail.mappingDepth.depthLimited as string).replace('{depth}', String(depth));

const TRACE_PATH = '/frameworks/AIUC-1?action=traceability&requirement=E015';
const COMPARE_PATH = '/frameworks/AIUC-1?action=gap-analysis&against=ISO42001-2023';

function trace(over: Partial<RequirementTracePayload> = {}): RequirementTracePayload {
    return {
        framework: { key: 'AIUC-1', name: 'AIUC-1' },
        requirement: { code: 'E015', title: 'Log AI system activity' },
        findings: [
            {
                frameworkKey: 'ISO42001-2023',
                frameworkName: 'ISO/IEC 42001:2023',
                requirementCode: 'A.6.2.8',
                requirementTitle: 'Event logs',
                strength: 'INTERSECT',
                confidence: 'OVERLAP',
                isDirect: true,
                depth: 1,
                controls: [{ id: 'c-log', code: 'LOG-1', name: 'Event logging', status: 'IMPLEMENTED' }],
            },
            {
                frameworkKey: 'ISO27001-2022',
                frameworkName: 'ISO/IEC 27001:2022',
                requirementCode: 'A.8.15',
                requirementTitle: 'Logging',
                strength: 'RELATED',
                confidence: 'INFORMATIONAL',
                isDirect: false,
                depth: 2,
                controls: [],
            },
        ],
        frameworks: [
            { key: 'ISO42001-2023', name: 'ISO/IEC 42001:2023', findings: 1 },
            { key: 'ISO27001-2022', name: 'ISO/IEC 27001:2022', findings: 1 },
        ],
        maxDepth: 3,
        depthLimited: false,
        truncated: false,
        truncatedBy: [],
        ...over,
    };
}

function comparison(over: Partial<FrameworkComparisonPayload> = {}): FrameworkComparisonPayload {
    return {
        framework: { key: 'AIUC-1', name: 'AIUC-1' },
        against: { key: 'ISO42001-2023', name: 'ISO/IEC 42001:2023' },
        total: 2,
        summary: { covered: 1, partiallyCovered: 0, reviewNeeded: 0, notCovered: 1 },
        entries: [
            { code: 'A.9.9', title: 'Something only ISO asks', status: 'NOT_COVERED', bestSource: null, controls: [] },
            {
                code: 'A.6.2.8',
                title: 'Event logs',
                status: 'COVERED',
                bestSource: { code: 'E015', strength: 'EQUAL', isDirect: true, depth: 1 },
                controls: [{ id: 'c-log', code: 'LOG-1', name: 'Event logging', status: 'IMPLEMENTED' }],
            },
        ],
        maxDepth: 3,
        depthLimited: false,
        truncated: false,
        truncatedBy: [],
        ...over,
    };
}

beforeEach(() => {
    responses.clear();
    failures.clear();
    requestedOptions.clear();
    mockMutate.mockClear();
    requestedPaths.length = 0;
});

describe('Traceability sheet', () => {
    it('reads nothing while closed, and asks for this requirement\u2019s trace when open', () => {
        const { rerender } = render(
            <RequirementTraceabilitySheet tenantSlug="acme" frameworkKey="AIUC-1" requirementCode={null} onClose={jest.fn()} />,
        );
        expect(requestedPaths.every((p) => p === null)).toBe(true);
        expect(screen.queryByTestId('requirement-traceability-sheet')).toBeNull();

        responses.set(TRACE_PATH, trace());
        rerender(
            <RequirementTraceabilitySheet tenantSlug="acme" frameworkKey="AIUC-1" requirementCode="E015" onClose={jest.fn()} />,
        );
        expect(requestedPaths).toContain(TRACE_PATH);
        const sheet = screen.getByTestId('requirement-traceability-sheet');
        expect(within(sheet).getAllByText('A.6.2.8').length).toBeGreaterThan(0);
        expect(within(sheet).getAllByText('LOG-1 · Event logging').length).toBeGreaterThan(0);
    });

    it('shows the depth notice only when the walk was cut at its depth', () => {
        const { unmount } = render(<TraceBody tenantSlug="acme" report={trace()} />);
        expect(screen.queryByTestId('requirement-traceability-depth-limited')).toBeNull();
        expect(screen.queryByText(depthSentence(3))).toBeNull();
        unmount();

        render(<TraceBody tenantSlug="acme" report={trace({ depthLimited: true })} />);
        const notice = screen.getByTestId('requirement-traceability-depth-limited');
        expect(within(notice).getByText(depthSentence(3))).toBeTruthy();
    });

    it('words a mapping as what the requirement in the title does for the one on the row', () => {
        // The row is the OTHER requirement, so "Broader" there read as if that
        // one asked for more, when SUPERSET says this one covers it.
        const [first, second] = trace().findings;
        render(<TraceBody
            tenantSlug="acme"
            report={trace({ findings: [{ ...first, strength: 'SUPERSET' }, { ...second, strength: 'SUBSET' }] })}
        />);
        expect(screen.getAllByText('Fully covers it').length).toBeGreaterThan(0);
        expect(screen.getAllByText('Partly covers it').length).toBeGreaterThan(0);
        expect(screen.queryByText('Broader')).toBeNull();
        expect(screen.queryByText('Narrower')).toBeNull();
    });

    it('does not run the walk again when the tab regains focus', () => {
        responses.set(TRACE_PATH, trace());
        render(
            <RequirementTraceabilitySheet tenantSlug="acme" frameworkKey="AIUC-1" requirementCode="E015" onClose={jest.fn()} />,
        );
        expect(requestedOptions.get(TRACE_PATH)).toMatchObject({ revalidateOnFocus: false });
    });

    it('names a cut finding list with its bound', () => {
        render(<TraceBody tenantSlug="acme" report={trace({ truncated: true, truncatedBy: ['FINDINGS'] })} />);
        const banner = screen.getByTestId('requirement-traceability-cut-FINDINGS');
        expect(within(banner).getByText(en.frameworks.detail.mappingDepth.truncatedBy.FINDINGS)).toBeTruthy();
    });

    it('reads as nothing to trace when no mapping leads anywhere, and still says when the walk was cut', () => {
        render(<TraceBody tenantSlug="acme" report={trace({ findings: [], frameworks: [], depthLimited: true })} />);
        expect(screen.getByText(en.frameworks.detail.trace.emptyTitle)).toBeTruthy();
        expect(screen.getByTestId('requirement-traceability-depth-limited')).toBeTruthy();
    });

    it('passes axe with the depth notice shown', async () => {
        const { container } = render(<TraceBody tenantSlug="acme" report={trace({ depthLimited: true })} />);
        expect(await axe(container)).toHaveNoViolations();
    });
});

describe('Compare with another framework', () => {
    it('reads nothing until a framework is chosen, and offers every framework but this one', async () => {
        const user = userEvent.setup();
        responses.set('/frameworks', [
            { key: 'AIUC-1', name: 'AIUC-1' },
            { key: 'ISO42001-2023', name: 'ISO/IEC 42001:2023' },
        ]);
        render(<FrameworkComparePanel tenantSlug="acme" frameworkKey="AIUC-1" />);

        expect(requestedPaths.filter((p) => p?.includes('gap-analysis'))).toEqual([]);
        expect(screen.getByText(en.frameworks.detail.compare.chooseHint)).toBeTruthy();

        await user.click(screen.getByRole('combobox', { name: en.frameworks.detail.compare.choose }));
        expect(screen.queryByRole('option', { name: 'AIUC-1' })).toBeNull();
        responses.set(COMPARE_PATH, comparison({ depthLimited: true }));
        await user.click(screen.getByRole('option', { name: 'ISO/IEC 42001:2023' }));

        expect(requestedPaths).toContain(COMPARE_PATH);
        expect(screen.getByTestId('framework-compare-depth-limited')).toBeTruthy();
        expect(requestedOptions.get(COMPARE_PATH)).toMatchObject({ revalidateOnFocus: false });
    });

    it('says the framework list failed, with a retry, instead of a picker that spins', async () => {
        const user = userEvent.setup();
        failures.set('/frameworks', new Error('offline'));
        const { rerender } = render(<FrameworkComparePanel tenantSlug="acme" frameworkKey="AIUC-1" />);
        expect(screen.getByText(en.frameworks.detail.compare.errorList)).toBeTruthy();
        expect(screen.queryByRole('combobox')).toBeNull();
        await user.click(screen.getByRole('button', { name: en.frameworks.detail.mappingDepth.retry }));
        expect(mockMutate).toHaveBeenCalledWith('/frameworks');

        // A list already on the page stays usable when a later refresh fails.
        responses.set('/frameworks', [{ key: 'ISO42001-2023', name: 'ISO/IEC 42001:2023' }]);
        rerender(<FrameworkComparePanel tenantSlug="acme" frameworkKey="AIUC-1" />);
        expect(screen.getByRole('combobox', { name: en.frameworks.detail.compare.choose })).toBeTruthy();
        expect(screen.queryByText(en.frameworks.detail.compare.errorList)).toBeNull();
    });

    it('says how many mappings an indirect route went through, and marks a direct one', () => {
        const [adds, reached] = comparison().entries;
        const bestSource = { code: 'E016', strength: 'RELATED' as const, isDirect: false, depth: 3 };
        render(<ComparisonBody
            tenantSlug="acme"
            report={comparison({ entries: [{ ...adds, status: 'REVIEW_NEEDED', bestSource }, reached] })}
        />);
        expect(screen.getAllByText('Related · Through 3 mappings').length).toBeGreaterThan(0);
        expect(screen.getAllByText('Equivalent · Direct').length).toBeGreaterThan(0);
    });

    it('shows what the other framework adds, with no percentage', () => {
        render(<ComparisonBody tenantSlug="acme" report={comparison()} />);
        const result = screen.getByTestId('framework-compare-result');
        expect(within(result).getAllByText('Something only ISO asks').length).toBeGreaterThan(0);
        expect(within(result).getByText(en.frameworks.detail.compare.countAdds)).toBeTruthy();
        expect(result.textContent).not.toMatch(/%/);
    });

    it('shows the depth notice only when the walk was cut at its depth', () => {
        const { unmount } = render(<ComparisonBody tenantSlug="acme" report={comparison()} />);
        expect(screen.queryByTestId('framework-compare-depth-limited')).toBeNull();
        unmount();

        render(<ComparisonBody tenantSlug="acme" report={comparison({ depthLimited: true })} />);
        const notice = screen.getByTestId('framework-compare-depth-limited');
        expect(within(notice).getByText(depthSentence(3))).toBeTruthy();
    });

    it('names a cut requirement read with its bound', () => {
        render(<ComparisonBody tenantSlug="acme" report={comparison({ truncated: true, truncatedBy: ['REQUIREMENTS'] })} />);
        const banner = screen.getByTestId('framework-compare-cut-REQUIREMENTS');
        expect(within(banner).getByText(en.frameworks.detail.mappingDepth.truncatedBy.REQUIREMENTS)).toBeTruthy();
    });

    it('reads as nothing to compare over no requirements, never as fully reached', () => {
        render(
            <ComparisonBody
                tenantSlug="acme"
                report={comparison({ total: 0, entries: [], summary: { covered: 0, partiallyCovered: 0, reviewNeeded: 0, notCovered: 0 } })}
            />,
        );
        expect(screen.getByText(en.frameworks.detail.compare.emptyTitle)).toBeTruthy();
        expect(screen.queryByText(en.frameworks.detail.compare.countCovered)).toBeNull();
    });

    it('passes axe with the depth notice shown', async () => {
        const { container } = render(<ComparisonBody tenantSlug="acme" report={comparison({ depthLimited: true })} />);
        expect(await axe(container)).toHaveNoViolations();
    });
});
