/**
 * #6034 — THE WORKPAPERS PAGE: the auditor agent's workpapers, list and one.
 *
 *   • the list words each code (procedure, conclusion) rather than printing it,
 *     shows the counts, says when it is cut off, and says when there is nothing;
 *   • a row opens the workpaper's page;
 *   • the page shows the record through the shared `WorkpaperRecord` (the facts,
 *     each unit, the exceptions), the narrative's absence, and the findings
 *     linked to it;
 *   • nothing on either page writes: no button that creates or changes one.
 */
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';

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

const push = jest.fn();
jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push, replace: jest.fn(), back: jest.fn(), refresh: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/audits/workpapers',
    useSearchParams: () => new URLSearchParams(),
}));

const swr = jest.fn();
jest.mock('@/lib/hooks/use-tenant-swr', () => ({
    useTenantSWR: (key: string | null) => swr(key),
}));
jest.mock('@/lib/tenant-context-provider', () => ({
    useTenantHref: () => (path: string) => `/t/acme${path}`,
    useTenantApiUrl: () => (path: string) => `/api/t/acme${path}`,
}));

import {
    WorkpapersClient,
    WORKPAPERS_ENDPOINT,
    type WorkpaperListPayload,
    type WorkpaperRow,
} from '@/app/t/[tenantSlug]/(app)/audits/workpapers/WorkpapersClient';
import {
    WorkpaperDetailClient,
    type WorkpaperDetailPayload,
} from '@/app/t/[tenantSlug]/(app)/audits/workpapers/[workpaperId]/WorkpaperDetailClient';

const EN = jest.requireActual('../../messages/en.json') as { audits: Record<string, Record<string, unknown>> };
const copy = (ns: 'workpapers' | 'workpaperReviews', path: string): string => {
    const v = path.split('.').reduce<unknown>(
        (o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined),
        EN.audits[ns],
    );
    if (typeof v !== 'string') throw new Error(`messages/en.json has no audits.${ns}.${path}`);
    return v;
};

function row(over: Partial<WorkpaperRow> = {}): WorkpaperRow {
    return {
        id: 'wp-1',
        procedureId: 'iam.leaver_timeliness',
        catalogueVersion: 1,
        periodLabel: '2026-09',
        populationCount: 4,
        sampleSize: 2,
        exceptionCount: 1,
        conclusion: 'FAIL',
        conclusionBasis: 'EXCEPTIONS_FOUND',
        auditorAgentId: 'agent-auditor',
        reviewedAt: null,
        createdAt: '2026-10-02T06:17:00.000Z',
        _count: { findingLinks: 1 },
        ...over,
    };
}

function detail(over: Partial<WorkpaperDetailPayload['workpaper']> = {}): WorkpaperDetailPayload {
    return {
        workpaper: {
            id: 'wp-1',
            procedureId: 'iam.leaver_timeliness',
            catalogueVersion: 1,
            periodLabel: '2026-09',
            populationDefinition: 'Employee rows with status TERMINATED and endDate inside the period',
            populationCount: 4,
            populationDigest: 'b'.repeat(64),
            sampleEpoch: 'iam.leaver_timeliness@2026-09',
            seedFingerprint: 'c'.repeat(64),
            sampleSize: 2,
            sampledUnitIds: ['emp_1', 'emp_2'],
            parametersJson: { leaverWindowHours: 24 },
            attributesTested: ['L1', 'L2'],
            itemOutcomesJson: [
                { unitId: 'emp_1', outcome: 'PASS', code: null },
                { unitId: 'emp_2', outcome: 'EXCEPTION', code: 'ACCOUNT_ACTIVE_AFTER_WINDOW' },
            ],
            exceptionsJson: [{ unitId: 'emp_2', code: 'ACCOUNT_ACTIVE_AFTER_WINDOW', proposalId: 'prop-9' }],
            conclusion: 'FAIL',
            conclusionBasis: 'EXCEPTIONS_FOUND',
            evidenceRefs: ['ev-1'],
            proposalIds: ['prop-9'],
            auditorAgentId: 'agent-auditor',
            controlTestRunId: 'run-1',
            createdAt: '2026-10-02T06:17:00.000Z',
            findingLinks: [{ findingId: 'find-7', createdAt: '2026-10-02T06:18:00.000Z' }],
            ...over,
        },
        narrative: null,
        auditorAgent: { id: 'agent-auditor', name: 'Access auditor' },
    };
}

function mockList(payload: WorkpaperListPayload) {
    swr.mockImplementation((key: string | null) =>
        key === WORKPAPERS_ENDPOINT
            ? { data: payload, error: undefined, isLoading: false, mutate: jest.fn() }
            : { data: undefined, error: undefined, isLoading: false, mutate: jest.fn() },
    );
}

function mockDetail(payload: WorkpaperDetailPayload) {
    swr.mockImplementation((key: string | null) =>
        key === `${WORKPAPERS_ENDPOINT}/wp-1`
            ? { data: payload, error: undefined, isLoading: false, mutate: jest.fn() }
            : { data: undefined, error: undefined, isLoading: false, mutate: jest.fn() },
    );
}

beforeEach(() => {
    swr.mockReset();
    push.mockReset();
});
afterEach(cleanup);

describe('the list', () => {
    it('words each workpaper’s procedure and conclusion, and shows its counts', async () => {
        mockList({ rows: [row(), row({ id: 'wp-2', conclusion: 'PASS', conclusionBasis: 'ALL_SAMPLED_UNITS_PASSED', exceptionCount: 0 })], truncated: false, cap: 200 });
        render(<WorkpapersClient tenantSlug="acme" />);
        const first = await screen.findByTestId('workpaper-row-wp-1');
        expect(first).toHaveTextContent(copy('workpaperReviews', 'procedureName.iam_leaver_timeliness'));
        expect(first).not.toHaveTextContent('iam.leaver_timeliness');
        const table = screen.getByTestId('workpapers-table');
        expect(table).toHaveTextContent(copy('workpaperReviews', 'conclusionLabel.FAIL'));
        expect(table).toHaveTextContent(copy('workpaperReviews', 'conclusionLabel.PASS'));
        expect(table).toHaveTextContent('2 of 4');
        expect(table).toHaveTextContent(copy('workpapers', 'notReviewed'));
        expect(screen.queryByTestId('workpapers-truncated')).not.toBeInTheDocument();
    });

    it('says when the list is cut off, never implying it is everything', async () => {
        mockList({ rows: [row()], truncated: true, cap: 200 });
        render(<WorkpapersClient tenantSlug="acme" />);
        expect(await screen.findByTestId('workpapers-truncated')).toBeInTheDocument();
    });

    it('says when there are no workpapers', async () => {
        mockList({ rows: [], truncated: false, cap: 200 });
        render(<WorkpapersClient tenantSlug="acme" />);
        expect(await screen.findByText(copy('workpapers', 'emptyTitle'))).toBeInTheDocument();
    });

    it('a row opens the workpaper’s page', async () => {
        mockList({ rows: [row()], truncated: false, cap: 200 });
        render(<WorkpapersClient tenantSlug="acme" />);
        fireEvent.click(await screen.findByTestId('workpaper-row-wp-1'));
        await waitFor(() => expect(push).toHaveBeenCalledWith('/t/acme/audits/workpapers/wp-1'));
    });

    it('offers no control that creates or changes a workpaper', async () => {
        mockList({ rows: [row()], truncated: false, cap: 200 });
        render(<WorkpapersClient tenantSlug="acme" />);
        await screen.findByTestId('workpaper-row-wp-1');
        const buttons = screen.queryAllByRole('button').map((b) => (b.textContent ?? '').trim().toLowerCase());
        for (const verb of ['new', 'create', 'edit', 'delete', 'record']) {
            expect(buttons.some((label) => label.startsWith(verb))).toBe(false);
        }
    });
});

describe('one workpaper', () => {
    it('shows the record: the facts, each unit, the exceptions, and the linked findings', async () => {
        mockDetail(detail());
        render(<WorkpaperDetailClient tenantSlug="acme" workpaperId="wp-1" />);
        const facts = await screen.findByTestId('workpaper-facts');
        expect(facts).toHaveTextContent('Employee rows with status TERMINATED');
        expect(facts).toHaveTextContent(copy('workpaperReviews', 'procedureName.iam_leaver_timeliness'));
        expect(screen.getByTestId('workpaper-auditor-link')).toHaveAttribute('href', '/t/acme/agents/agent-auditor');
        expect(screen.getByTestId('workpaper-outcomes')).toHaveTextContent('emp_2');
        expect(screen.getByTestId('workpaper-exceptions')).toHaveTextContent(copy('workpaperReviews', 'exceptionProposed'));
        const findings = screen.getByTestId('workpaper-findings');
        expect(findings).toHaveTextContent('find-7');
        expect(findings.querySelector('a')).toHaveAttribute('href', '/t/acme/findings?finding=find-7');
        expect(screen.getByText(copy('workpaperReviews', 'noNarrative'))).toBeInTheDocument();
    });

    it('says when no finding is linked', async () => {
        mockDetail(detail({ findingLinks: [] }));
        render(<WorkpaperDetailClient tenantSlug="acme" workpaperId="wp-1" />);
        expect(await screen.findByText(copy('workpapers', 'noFindings'))).toBeInTheDocument();
    });
});
