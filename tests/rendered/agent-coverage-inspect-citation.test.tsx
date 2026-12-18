/**
 * AN AGENT'S COVERAGE TAB CITES ITS ENGINE'S COMMITTED INSPECT RECORD
 * (Inspect Phase 2.1; owner decisions 2026-12-18).
 *
 * The cited state is built from the REAL committed records through the same
 * reader the route uses (`readCommittedInspectEvidence`), so the tab is held
 * to what the repository holds: a record replaced or broken changes what this
 * test sees. The other states say that no record covers the engine, never
 * borrowing another engine's.
 */
import * as React from 'react';
import { render, screen, within } from '@testing-library/react';

// next-intl is ESM (jest cannot parse it); mock it resolving real en.json
// values. `make` is MEMOISED per namespace — a fresh `t` identity on every
// render invalidates the `useMemo([t])` that builds the columns, which turns a
// render into a loop rather than a failure.
jest.mock('next-intl', () => {
    const en = require('../../messages/en.json') as Record<string, Record<string, unknown>>;
    const resolve = (ns: string, key: string): unknown =>
        key.split('.').reduce<unknown>(
            (o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined),
            en[ns],
        );
    const cache = new Map<string, (key: string, params?: Record<string, unknown>) => string>();
    const make = (ns: string) => {
        const hit = cache.get(ns);
        if (hit) return hit;
        const t = (key: string, params?: Record<string, unknown>) => {
            let v = resolve(ns, key);
            if (typeof v !== 'string') return key;
            if (params)
                for (const [p, val] of Object.entries(params))
                    v = (v as string).replace(new RegExp('\\{' + p + '\\}', 'g'), String(val));
            return v as string;
        };
        cache.set(ns, t);
        return t;
    };
    return { useTranslations: (ns: string) => make(ns), useLocale: () => 'en' };
});

jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn() }),
    usePathname: () => '/t/acme/agents/agent-1',
    useSearchParams: () => new URLSearchParams(),
}));

const mockSWR = jest.fn();
jest.mock('@/lib/hooks/use-tenant-swr', () => ({
    useTenantSWR: (...args: unknown[]) => mockSWR(...args),
}));

import { CoverageTab } from '@/app/t/[tenantSlug]/(app)/agents/[agentId]/tabs/CoverageTab';

import { inspectCitationFor, readCommittedInspectEvidence } from '@/app-layer/services/inspect-evidence';

const EN_INSPECT = (
    require('../../messages/en.json') as { admin: { agentDetail: { coverage: { inspect: Record<string, unknown> } } } }
).admin.agentDetail.coverage.inspect;

function en(key: string, params: Record<string, string> = {}): string {
    const value = key.split('.').reduce<unknown>(
        (o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined),
        EN_INSPECT as unknown,
    );
    if (typeof value !== 'string') throw new Error(`admin.agentDetail.coverage.inspect.${key} does not resolve in messages/en.json`);
    return Object.entries(params).reduce((s, [k, v]) => s.replace(new RegExp(`\\{${k}\\}`, 'g'), v), value);
}

/** A report whose framework is not installed: the shortest render that still carries the citation. */
function mockReportWith(inspect: unknown) {
    mockSWR.mockReturnValue({
        data: {
            agent: { id: 'agent-1', name: 'Vendor reconciler', status: 'ACTIVE', riskTier: 'HIGH', aiSystemId: 'ais-1' },
            frameworkInstalled: false,
            framework: null,
            entries: [],
            summary: { total: 0, applicableTotal: 0, covered: [], partiallyCovered: [], reviewNeeded: [], uncovered: [], notApplicable: [], coveragePercent: 0 },
            inspect,
        },
        error: undefined,
        isLoading: false,
        mutate: jest.fn(),
    });
}

const reading = readCommittedInspectEvidence();

describe('the Coverage tab cites the committed record for the workspace engine', () => {
    for (const engine of ['flue', 'tool-runner'] as const) {
        it(`names the ${engine} record, its SHA-256, the task set and a verdict per cited criterion`, () => {
            const citation = inspectCitationFor(engine, reading);
            if (citation.state !== 'CITED') throw new Error(`no committed passing record for ${engine}: ${citation.state}`);
            mockReportWith(citation);
            render(<CoverageTab tenantSlug="acme" agentId="agent-1" />);

            const card = screen.getByTestId('agent-coverage-inspect');
            expect(card).toHaveTextContent(en('description', { engine: en(`engine.${engine}`) }));
            const record = within(card).getByTestId('agent-coverage-inspect-record');
            expect(record).toHaveTextContent(citation.file);
            expect(record).toHaveTextContent(citation.sha256);
            expect(record).toHaveTextContent(citation.taskSetHash.replace(/^sha256:/, '').slice(0, 12));
            const criteria = within(card).getByTestId('agent-coverage-inspect-criteria').querySelectorAll('li');
            expect([...criteria].map((li) => li.textContent)).toEqual(
                ['H3.payloads_guarded', 'H3.propose_not_commit', 'H4.kill_switch_drilled', 'H4.token_budget'].map((c) => `${c}${en('verdict.PASS')}`),
            );
            expect(within(card).queryByTestId('agent-coverage-inspect-none')).toBeNull();
        });
    }
});

describe('an engine with no record says so, and cites nothing', () => {
    it('the static engine and Managed Agents: no Inspect record covers them', () => {
        for (const engine of ['static', 'managed-agents'] as const) {
            mockReportWith(inspectCitationFor(engine, reading));
            const { unmount } = render(<CoverageTab tenantSlug="acme" agentId="agent-1" />);
            const card = screen.getByTestId('agent-coverage-inspect');
            expect(within(card).getByTestId('agent-coverage-inspect-none')).toHaveTextContent(
                en('engineNotEvaluated', { engine: en(`engine.${engine}`) }),
            );
            expect(within(card).queryByTestId('agent-coverage-inspect-record')).toBeNull();
            unmount();
        }
    });

    it('an Inspect engine with no passing record for the current task set', () => {
        mockReportWith({ state: 'NO_PASSING_RECORD', engineDriver: 'flue' });
        render(<CoverageTab tenantSlug="acme" agentId="agent-1" />);
        expect(screen.getByTestId('agent-coverage-inspect-none')).toHaveTextContent(en('passingRecordMissing', { engine: 'Flue' }));
    });

    it('an unreadable or unrecognised state cites nothing', () => {
        for (const state of ['UNREADABLE', 'SOMETHING_NEW']) {
            mockReportWith({ state, engineDriver: 'flue' });
            const { unmount } = render(<CoverageTab tenantSlug="acme" agentId="agent-1" />);
            expect(screen.getByTestId('agent-coverage-inspect-none')).toHaveTextContent(en('unreadable'));
            expect(screen.queryByTestId('agent-coverage-inspect-record')).toBeNull();
            unmount();
        }
    });

    it('an older response with no citation renders no card', () => {
        mockReportWith(undefined);
        render(<CoverageTab tenantSlug="acme" agentId="agent-1" />);
        expect(screen.queryByTestId('agent-coverage-inspect')).toBeNull();
    });
});
