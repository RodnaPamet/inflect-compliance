/**
 * The daily posture summary and Infleqt Audit, against the real database.
 *
 * Infleqt Audit has no AI. The summary's input is a client's framework names
 * and counts, and on a deployment with an external posture provider it was
 * posted out for an audit firm's clients too. Here the provider factory is a
 * stand-in for that external provider: an audit workspace never reaches it,
 * by the daily job or on demand, and every other workspace still does.
 */
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'crypto';

import { prismaTestClient } from '../helpers/db';
import { deleteAuditRowsForTenants, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { makeRequestContext } from '../helpers/make-context';
import { runCompliancePostureDispatch } from '@/app-layer/jobs/compliance-posture-summary';
import { generateCompliancePostureSummary } from '@/app-layer/usecases/compliance-posture';

const mockExternal = jest.fn(async () => ({
    postureLabel: 'DEVELOPING',
    maturityScore: 40,
    summaryText: 'Synthetic.',
    advice: [],
    provider: 'external',
}));
jest.mock('@/app-layer/ai/compliance-posture/provider', () => ({
    getCompliancePostureProvider: () => ({ providerName: 'external', generate: () => mockExternal() }),
}));
const mockEnqueued: string[] = [];
jest.mock('@/app-layer/jobs/queue', () => ({
    ...jest.requireActual('@/app-layer/jobs/queue'),
    enqueue: jest.fn(async (_name: string, payload: { tenantId: string }) => {
        mockEnqueued.push(payload.tenantId);
        return { id: 'synthetic' };
    }),
}));

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const SUITE = randomUUID().slice(0, 8);
const T = {
    audit: `posture-audit-${SUITE}`,
    compliance: `posture-compliance-${SUITE}`,
    alone: `posture-alone-${SUITE}`,
};
const orgIds: string[] = [];

beforeAll(async () => {
    for (const [tenant, productEdition] of [
        [T.audit, 'AUDIT'],
        [T.compliance, 'COMPLIANCE'],
    ] as const) {
        const org = await prisma.organization.create({ data: { name: `${tenant}-org`, slug: `${tenant}-org`, productEdition } });
        orgIds.push(org.id);
        await prisma.tenant.create({ data: { id: tenant, name: tenant, slug: tenant, organizationId: org.id } });
    }
    await prisma.tenant.create({ data: { id: T.alone, name: T.alone, slug: T.alone } });
});

afterAll(async () => {
    const tenantId = { in: Object.values(T) };
    await prisma.compliancePostureSummary.deleteMany({ where: { tenantId } });
    await deleteAuditRowsForTenants(prisma, Object.values(T));
    await prisma.tenant.deleteMany({ where: { id: tenantId } });
    await deleteOrgAuditRowsForOrganizations(prisma, orgIds);
    await prisma.organization.deleteMany({ where: { id: { in: orgIds } } });
    await prisma.$disconnect();
});

beforeEach(() => mockExternal.mockClear());

it("the daily job is sent for every workspace but an audit firm's client", async () => {
    mockEnqueued.length = 0;
    await runCompliancePostureDispatch({});
    const mine = mockEnqueued.filter((id) => Object.values<string>(T).includes(id));
    expect(mine.sort()).toEqual([T.alone, T.compliance].sort());
});

it('an audit workspace is summarised by the local stub, and nothing leaves', async () => {
    const ctx = makeRequestContext('ADMIN', { tenantId: T.audit, tenantSlug: T.audit });
    const result = await generateCompliancePostureSummary(ctx);
    expect(mockExternal).not.toHaveBeenCalled();
    expect(result.provider).toBe('stub');
    const row = await prisma.compliancePostureSummary.findUnique({ where: { tenantId: T.audit } });
    expect(row?.provider).toBe('stub');
});

it.each(['compliance', 'alone'] as const)('a %s workspace keeps the configured provider', async (key) => {
    const ctx = makeRequestContext('ADMIN', { tenantId: T[key], tenantSlug: T[key] });
    expect((await generateCompliancePostureSummary(ctx)).provider).toBe('external');
    expect(mockExternal).toHaveBeenCalledTimes(1);
});
