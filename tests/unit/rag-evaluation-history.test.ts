/**
 * WHO READS THE RAGAS FIGURES ON /agents/reports (Ragas 3.3,
 * docs/ai-architecture/ragas.md). They measure this deployment, not the
 * workspace, so both of these are asked:
 *
 *   1. the page's own gate, the agent-inventory read;
 *   2. the workspace's organization is one of the operator's
 *      (`EVALS_SWITCH_ORG_SLUGS`), read by the workspace's own id. Unset names
 *      nobody, without a query.
 *
 * Asked at both ends: the usecase refuses, and the page neither offers the tab
 * nor starts the read, but answers with the pack.
 */
import * as React from 'react';

const mockFindTenant = jest.fn();
jest.mock('@/lib/prisma', () => {
    const client = { tenant: { findUnique: (a: unknown) => mockFindTenant(a) } };
    return { __esModule: true, default: client, prisma: client };
});
const mockReadHistory = jest.fn();
jest.mock('@/lib/ai/evals/rag-history', () => ({ readRagHistory: (...a: unknown[]) => mockReadHistory(...a) }));

const mockGetTenantCtx = jest.fn();
jest.mock('@/lib/agentic/viewer-agent-memory', () => ({
    viewerAgentMemoryAffordances: async () => ({ canRead: false, canManage: false }),
}));
jest.mock('@/app-layer/context', () => ({ getTenantCtx: (...a: unknown[]) => mockGetTenantCtx(...a) }));
jest.mock('next-intl/server', () => ({ getTranslations: async () => (key: string) => key }));
const mockPack = jest.fn(async (..._a: unknown[]) => ({ reports: 'pack' }));
jest.mock('@/app-layer/usecases/agent-governance-reports', () => ({ buildAgentGovernancePack: (...a: unknown[]) => mockPack(...a) }));
jest.mock('@/app-layer/usecases/agent-registry', () => ({ getAgentGovernanceStatus: async () => ({ enforcing: true }) }));
jest.mock('@/app/t/[tenantSlug]/(app)/agents/reports/ReportsClient', () => ({ ReportsClient: () => null }));
// The other tabs' reads: none of them is this file's subject, and none runs.
jest.mock('@/app-layer/usecases/agent-registration-intake', () => ({}));
jest.mock('@/app-layer/usecases/agent-harness-matrix', () => ({}));
jest.mock('@/app-layer/usecases/agent-harness-estates', () => ({}));
jest.mock('@/app-layer/usecases/third-party-app-scans', () => ({}));
jest.mock('@/app-layer/usecases/agent-rule-scans', () => ({}));
jest.mock('@/app-layer/usecases/probe-runs', () => ({}));
jest.mock('@/app-layer/usecases/agent-prober-keys', () => ({}));
jest.mock('@/app-layer/usecases/probe-approver-keys', () => ({}));
jest.mock('@/app-layer/usecases/agent-behaviour-fingerprint-read', () => ({}));

import AgentReportsPage from '@/app/t/[tenantSlug]/(app)/agents/reports/page';
import { ReportsClient } from '@/app/t/[tenantSlug]/(app)/agents/reports/ReportsClient';
import { getRagEvaluationHistory, mayReadRagEvaluationHistory } from '@/app-layer/usecases/rag-evaluation-history';
import { ForbiddenPage } from '@/components/ForbiddenPage';
import { isEvalOperatorOrg } from '@/lib/evals/eval-switch-access';
import { makeRequestContext } from '../helpers/make-context';

const HISTORY = { runs: [], olderRuns: 0, moduleRuns: 0, unreadable: [], figures: [], minTrendRuns: 3 };
const ORIGINAL = process.env.EVALS_SWITCH_ORG_SLUGS;

/** The workspace's organization, by slug; null for a workspace with none. */
const inOrganization = (slug: string | null) =>
    mockFindTenant.mockImplementation(async (a: { where: { id: string } }) =>
        a.where.id === 'tenant-1' ? { organization: slug === null ? null : { slug } } : null,
    );

beforeEach(() => {
    jest.clearAllMocks();
    process.env.EVALS_SWITCH_ORG_SLUGS = 'inflect-ops, platform';
    inOrganization('inflect-ops');
    mockReadHistory.mockReturnValue(HISTORY);
});
afterAll(() => {
    if (ORIGINAL === undefined) delete process.env.EVALS_SWITCH_ORG_SLUGS;
    else process.env.EVALS_SWITCH_ORG_SLUGS = ORIGINAL;
});

describe('the operator organizations', () => {
    it('are matched whole, and no organization is not one', () => {
        expect(isEvalOperatorOrg('platform', 'inflect-ops, platform')).toBe(true);
        expect(isEvalOperatorOrg('plat', 'inflect-ops, platform')).toBe(false);
        for (const slug of [null, undefined, '']) expect(isEvalOperatorOrg(slug, 'inflect-ops,,')).toBe(false);
        for (const list of [undefined, null, '', ' , ']) expect(isEvalOperatorOrg('platform', list)).toBe(false);
    });
});

describe('the usecase', () => {
    it.each(['OWNER', 'ADMIN', 'AUDITOR', 'AI_ADMIN'])('a %s of an operator workspace reads the figures', async (role) => {
        await expect(getRagEvaluationHistory(makeRequestContext(role))).resolves.toEqual(HISTORY);
    });

    it.each(['EDITOR', 'READER'])('a %s does not hold the page, so not this either, and nothing is asked for them', async (role) => {
        await expect(getRagEvaluationHistory(makeRequestContext(role))).rejects.toMatchObject({ status: 403 });
        expect(mockFindTenant).not.toHaveBeenCalled();
    });

    it.each([
        ['another organization', 'customer'],
        ['no organization', null],
    ])('the owner of a workspace of %s is refused', async (_what, slug) => {
        inOrganization(slug);
        await expect(getRagEvaluationHistory(makeRequestContext('OWNER'))).rejects.toMatchObject({ status: 403 });
    });

    it('with no operator organization named, everybody is refused without a query', async () => {
        for (const unset of [undefined, '', ' , ']) {
            if (unset === undefined) delete process.env.EVALS_SWITCH_ORG_SLUGS;
            else process.env.EVALS_SWITCH_ORG_SLUGS = unset;
            expect(await mayReadRagEvaluationHistory(makeRequestContext('OWNER'))).toBe(false);
        }
        expect(mockFindTenant).not.toHaveBeenCalled();
    });
});

describe('the page', () => {
    async function open(tab: string | undefined, role = 'OWNER') {
        mockGetTenantCtx.mockResolvedValue(makeRequestContext(role));
        const element = (await AgentReportsPage({
            params: Promise.resolve({ tenantSlug: 'acme' }),
            searchParams: Promise.resolve(tab === undefined ? {} : { tab }),
        })) as React.ReactElement<Record<string, unknown>>;
        return element;
    }

    it('offers the tab on the pack, and reads it only when it is asked for', async () => {
        const pack = await open(undefined);
        expect(pack.type).toBe(ReportsClient);
        expect(pack.props.canReadEvaluations).toBe(true);
        expect(pack.props.evaluations).toBeUndefined();

        const tab = await open('evaluations');
        expect(tab.props).toMatchObject({ tab: 'evaluations', evaluations: HISTORY, canReadEvaluations: true });
    });

    it('to a workspace that is not the operator’s, offers nothing and answers the tab with the pack', async () => {
        inOrganization('customer');
        for (const asked of [undefined, 'evaluations']) {
            const page = await open(asked);
            expect(page.type).toBe(ReportsClient);
            expect(page.props.canReadEvaluations).toBe(false);
            expect(page.props.evaluations).toBeUndefined();
            expect(page.props.pack).toEqual({ reports: 'pack' });
        }
    });

    it('refuses a member who may not open the page, before asking whose workspace it is', async () => {
        const page = await open('evaluations', 'READER');
        expect(page.type).toBe(ForbiddenPage);
        expect(mockFindTenant).not.toHaveBeenCalled();
        expect(mockPack).not.toHaveBeenCalled();
    });
});
