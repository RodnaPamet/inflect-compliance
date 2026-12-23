/* eslint-disable @typescript-eslint/no-explicit-any -- standard
 * test-mock pattern; per-line typing has poor cost/benefit ratio. */

/**
 * Branch-level tests for `src/app-layer/usecases/policy.ts`, beside
 * `policy-usecase.test.ts`, `usecases/policy.test.ts` and the integration
 * suites (which cover the main paths).
 *
 * The arms here are the ones a policy's life takes when a value is left out
 * or a step meets an unusual row:
 *   - the KPI counts and category reads;
 *   - creating from a template whose title slugifies to nothing, with a
 *     review cadence and evidence to retain;
 *   - a review stamped on a reminder task's close;
 *   - an external-link version's text being sanitised;
 *   - an approval asked of a revision while the policy stays published, and
 *     the notification fallbacks for people with no name or address;
 *   - a decision on another workspace's request, on a revision, by the
 *     version's author, and one that loses the claim;
 *   - publishing an APPROVED policy with no approval record, and carrying an
 *     acknowledgement campaign of more than one page forward;
 *   - every refusal and fallback of a rollback.
 */

const mockDb = {
    tenantMembership: { findFirst: jest.fn(), findMany: jest.fn() },
    user: { findUnique: jest.fn() },
    policyEvidenceItem: { createMany: jest.fn() },
    policyVersion: { findFirst: jest.fn() },
    policyAcknowledgementAssignment: { findMany: jest.fn(), createMany: jest.fn() },
    policy: { update: jest.fn() },
    notification: { create: jest.fn() },
} as any;

jest.mock('@/lib/db-context', () => ({
    runInTenantContext: jest.fn(async (_ctx: any, fn: (db: any) => any) => fn(mockDb)),
}));

jest.mock('@/app-layer/repositories/PolicyRepository', () => ({
    PolicyRepository: {
        kpiCounts: jest.fn(),
        distinctCategories: jest.fn(),
        getBySlug: jest.fn(),
        getById: jest.fn(),
        create: jest.fn(),
        setCurrentVersion: jest.fn(),
        updateStatus: jest.fn(),
        updateMetadata: jest.fn(),
    },
}));

jest.mock('@/app-layer/repositories/PolicyVersionRepository', () => ({
    PolicyVersionRepository: { create: jest.fn(), getById: jest.fn() },
}));

jest.mock('@/app-layer/repositories/PolicyApprovalRepository', () => ({
    PolicyApprovalRepository: {
        findPending: jest.fn(),
        request: jest.fn(),
        getById: jest.fn(),
        decide: jest.fn(),
        latestApproved: jest.fn(),
        supersedePending: jest.fn(),
    },
}));

jest.mock('@/app-layer/repositories/PolicyTemplateRepository', () => ({
    PolicyTemplateRepository: { getById: jest.fn() },
}));

jest.mock('@/app-layer/events/audit', () => ({ logEvent: jest.fn() }));
jest.mock('@/app-layer/notifications/enqueue', () => ({ enqueueEmail: jest.fn() }));
jest.mock('@/app-layer/notifications/tenant-link', () => ({
    resolveTenantSlugForLinks: jest.fn(async () => 'acme'),
    tenantPageLink: jest.fn((slug: string, path: string) => `/t/${slug}${path}`),
}));
jest.mock('@/lib/cache/list-cache', () => ({ bumpTenantCacheVersion: jest.fn() }));

const mockWarn = jest.fn();
jest.mock('@/lib/observability/logger', () => ({
    logger: { warn: (...a: unknown[]) => mockWarn(...a), error: jest.fn(), info: jest.fn(), debug: jest.fn() },
}));

const mockEdgeError = jest.fn();
jest.mock('@/lib/observability/edge-logger', () => ({
    edgeLogger: { error: (...a: unknown[]) => mockEdgeError(...a), warn: jest.fn(), info: jest.fn() },
}));

jest.mock('@/lib/observability/business-metrics', () => ({ recordPolicyPublished: jest.fn() }));
jest.mock('@/app-layer/jobs/knowledge-index-enqueue', () => ({
    enqueueKnowledgeIndex: jest.fn(),
    enqueueKnowledgeIndexForPolicies: jest.fn(),
}));

const mockPushToSharePoint = jest.fn();
jest.mock('@/app-layer/usecases/policy-sharepoint-sync', () => ({
    pushPolicyToSharePoint: (...a: unknown[]) => mockPushToSharePoint(...a),
}));

import { PolicyRepository } from '@/app-layer/repositories/PolicyRepository';
import { PolicyVersionRepository } from '@/app-layer/repositories/PolicyVersionRepository';
import { PolicyApprovalRepository } from '@/app-layer/repositories/PolicyApprovalRepository';
import { PolicyTemplateRepository } from '@/app-layer/repositories/PolicyTemplateRepository';
import { logEvent } from '@/app-layer/events/audit';
import { enqueueEmail } from '@/app-layer/notifications/enqueue';
import { enqueueKnowledgeIndex } from '@/app-layer/jobs/knowledge-index-enqueue';
import {
    listPolicyKpiCounts,
    listPolicyCategories,
    createPolicy,
    createPolicyFromTemplate,
    applyPolicyReviewed,
    createPolicyVersion,
    updatePolicyMetadata,
    requestPolicyApproval,
    decidePolicyApproval,
    publishPolicy,
    rollbackPolicy,
} from '@/app-layer/usecases/policy';
import { makeRequestContext } from '../helpers/make-context';

const repo = PolicyRepository as jest.Mocked<typeof PolicyRepository>;
const versions = PolicyVersionRepository as jest.Mocked<typeof PolicyVersionRepository>;
const approvals = PolicyApprovalRepository as jest.Mocked<typeof PolicyApprovalRepository>;
const templates = PolicyTemplateRepository as jest.Mocked<typeof PolicyTemplateRepository>;
const audit = logEvent as jest.MockedFunction<typeof logEvent>;
const email = enqueueEmail as jest.MockedFunction<typeof enqueueEmail>;

const ctx = makeRequestContext('ADMIN');

function auditActions(): string[] {
    return audit.mock.calls.map((c) => (c[2] as { action: string }).action);
}

function auditOf(action: string): any {
    const call = audit.mock.calls.find((c) => (c[2] as { action: string }).action === action);
    return call?.[2];
}

beforeEach(() => {
    jest.clearAllMocks();
    mockPushToSharePoint.mockResolvedValue(undefined);
    approvals.supersedePending.mockResolvedValue({ count: 0 } as any);
    mockDb.notification.create.mockResolvedValue({});
});

describe('listPolicyKpiCounts and listPolicyCategories', () => {
    it('counts in the database, with the filters it was given', async () => {
        repo.kpiCounts.mockResolvedValue({ total: 4, published: 2 } as any);
        const filters = { status: 'PUBLISHED' } as any;

        await expect(listPolicyKpiCounts(ctx, filters)).resolves.toEqual({ total: 4, published: 2 });
        expect(repo.kpiCounts).toHaveBeenCalledWith(mockDb, ctx, filters);
    });

    it('lists every category in use in the workspace', async () => {
        repo.distinctCategories.mockResolvedValue(['Access', 'HR'] as any);

        await expect(listPolicyCategories(ctx)).resolves.toEqual(['Access', 'HR']);
        expect(repo.distinctCategories).toHaveBeenCalledWith(mockDb, ctx);
    });
});

describe('createPolicy', () => {
    it('writes the first version in the editor mode it was asked for', async () => {
        repo.getBySlug.mockResolvedValue(null);
        repo.create.mockResolvedValue({ id: 'p1', title: 'Access', slug: 'access' } as any);
        versions.create.mockResolvedValue({ id: 'v1' } as any);

        await createPolicy(ctx, { title: 'Access', content: '<p>Rules</p>', contentType: 'HTML' });

        expect(versions.create).toHaveBeenCalledWith(
            mockDb,
            ctx,
            'p1',
            expect.objectContaining({ contentType: 'HTML', changeSummary: 'Initial version' }),
        );
        expect(repo.setCurrentVersion).toHaveBeenCalledWith(mockDb, ctx, 'p1', 'v1');
    });
});

describe('createPolicyFromTemplate', () => {
    const template = {
        id: 'tpl-1',
        title: 'Access Control Policy',
        category: 'Access',
        language: 'en',
        contentType: 'MARKDOWN',
        contentText: [
            '# Access Control Policy',
            '',
            '## Document Control',
            'This policy is reviewed annually.',
            '',
            '## Evidence to Retain',
            '- Signed access review',
            '- <b>Training</b> records',
            '',
        ].join('\n'),
    };

    beforeEach(() => {
        templates.getById.mockResolvedValue(template as any);
        repo.getBySlug.mockResolvedValue(null);
        repo.create.mockImplementation(async (_db, _ctx, data: any) => ({ id: 'p9', ...data }));
        versions.create.mockResolvedValue({ id: 'v9' } as any);
    });

    it('falls back to the slug "policy" for a title with no letters or digits', async () => {
        mockDb.tenantMembership.findFirst.mockResolvedValue({ userId: 'owner-9' });

        await createPolicyFromTemplate(ctx, 'tpl-1', { title: '!!! ???', ownerUserId: 'owner-9' });

        expect(repo.getBySlug).toHaveBeenCalledWith(mockDb, ctx, 'policy');
        expect(repo.create).toHaveBeenCalledWith(
            mockDb,
            ctx,
            expect.objectContaining({ slug: 'policy', title: '!!! ???', ownerUserId: 'owner-9' }),
        );
    });

    it('takes the review cadence from the template and schedules the first review', async () => {
        const before = Date.now();
        await createPolicyFromTemplate(ctx, 'tpl-1');

        const data = repo.create.mock.calls[0][2] as any;
        expect(data.reviewFrequencyDays).toBe(365);
        expect(data.ownerUserId).toBe(ctx.userId);
        const due = (data.nextReviewAt as Date).getTime();
        expect(due).toBeGreaterThanOrEqual(before + 365 * 86_400_000);
        expect(due).toBeLessThanOrEqual(Date.now() + 365 * 86_400_000);
    });

    it('turns "Evidence to Retain" into ordered, sanitised checklist items', async () => {
        await createPolicyFromTemplate(ctx, 'tpl-1');

        expect(mockDb.policyEvidenceItem.createMany).toHaveBeenCalledTimes(1);
        const rows = mockDb.policyEvidenceItem.createMany.mock.calls[0][0].data;
        expect(rows).toHaveLength(2);
        expect(rows[0]).toEqual({
            tenantId: ctx.tenantId,
            policyId: 'p9',
            label: 'Signed access review',
            sortOrder: 0,
        });
        expect(rows[1].sortOrder).toBe(1);
        expect(rows[1].label).not.toContain('<b>');
        expect(rows[1].label).toContain('Training');
        expect(auditOf('POLICY_CREATED').detailsJson.after.evidenceItemCount).toBe(2);
    });

    it('writes no checklist and no schedule for a template with neither section', async () => {
        templates.getById.mockResolvedValue({ ...template, contentText: '# Plain\n\nNo sections.' } as any);

        await createPolicyFromTemplate(ctx, 'tpl-1');

        expect(mockDb.policyEvidenceItem.createMany).not.toHaveBeenCalled();
        const data = repo.create.mock.calls[0][2] as any;
        expect(data.reviewFrequencyDays).toBeNull();
        expect(data.nextReviewAt).toBeNull();
    });
});

describe('applyPolicyReviewed on a reminder task\'s close', () => {
    it('words the audit row for the task and names it', async () => {
        await applyPolicyReviewed(
            mockDb,
            ctx,
            { id: 'p1', reviewFrequencyDays: null, nextReviewAt: null },
            { trigger: 'reminder_task_close', taskId: 'task-7' },
        );

        const row = auditOf('POLICY_REVIEWED');
        expect(row.details).toBe('Policy review cycle advanced on reminder-task close');
        expect(row.detailsJson.summary).toBe('Policy marked reviewed on reminder-task close');
        expect(row.detailsJson.after.nextReviewAt).toBeNull();
        expect(row.metadata).toEqual({ taskId: 'task-7', policyId: 'p1' });
    });

    it('keeps a manually set review date when the policy has no cadence', async () => {
        const manual = new Date('2027-03-01T00:00:00Z');
        const out = await applyPolicyReviewed(
            mockDb,
            ctx,
            { id: 'p1', reviewFrequencyDays: null, nextReviewAt: manual },
            { trigger: 'manual' },
        );

        expect(out.nextReviewAt).toBe(manual);
        const row = auditOf('POLICY_REVIEWED');
        expect(row.details).toBe('Policy reviewed; next review 2027-03-01');
        expect(row.metadata).toBeUndefined();
    });
});

describe('createPolicyVersion', () => {
    it('sanitises the text that rides beside an external link', async () => {
        repo.getById.mockResolvedValue({ id: 'p1', status: 'DRAFT' } as any);
        versions.create.mockResolvedValue({ id: 'v2', versionNumber: 2 } as any);

        await createPolicyVersion(ctx, 'p1', {
            contentType: 'EXTERNAL_LINK',
            externalUrl: 'https://docs.example.com/policy',
            contentText: 'See <script>alert(1)</script>the linked document',
        });

        const data = versions.create.mock.calls[0][3] as any;
        expect(data.externalUrl).toBe('https://docs.example.com/policy');
        expect(data.contentText).not.toContain('<script>');
        expect(data.contentText).toContain('the linked document');
    });
});

describe('updatePolicyMetadata and the owner check', () => {
    beforeEach(() => {
        repo.getById.mockResolvedValue({ id: 'p1', status: 'DRAFT' } as any);
    });

    it('checks a named owner is an active member', async () => {
        mockDb.tenantMembership.findFirst.mockResolvedValue({ userId: 'u2' });

        await updatePolicyMetadata(ctx, 'p1', { ownerUserId: 'u2' });

        expect(mockDb.tenantMembership.findFirst).toHaveBeenCalledWith({
            where: { tenantId: ctx.tenantId, userId: 'u2', status: 'ACTIVE' },
            select: { userId: true },
        });
        expect(repo.updateMetadata).toHaveBeenCalledWith(mockDb, ctx, 'p1', { ownerUserId: 'u2' });
    });

    it('refuses an owner who is not an active member, writing nothing', async () => {
        mockDb.tenantMembership.findFirst.mockResolvedValue(null);

        await expect(updatePolicyMetadata(ctx, 'p1', { ownerUserId: 'gone' })).rejects.toMatchObject({
            status: 400,
            details: { reason: 'INVALID_OWNER' },
        });
        expect(repo.updateMetadata).not.toHaveBeenCalled();
    });

    it('clears the owner without asking about membership', async () => {
        await updatePolicyMetadata(ctx, 'p1', { ownerUserId: null });

        expect(mockDb.tenantMembership.findFirst).not.toHaveBeenCalled();
        expect(repo.updateMetadata).toHaveBeenCalledWith(mockDb, ctx, 'p1', { ownerUserId: null });
    });
});

describe('requestPolicyApproval', () => {
    const v2 = { id: 'v2', policyId: 'p1', versionNumber: 2 };

    it('refuses the live version of a published policy whose live version was not read', async () => {
        repo.getById.mockResolvedValue({
            id: 'p1',
            status: 'PUBLISHED',
            currentVersionId: 'v1',
            currentVersion: undefined,
        } as any);
        versions.getById.mockResolvedValue({ id: 'v1', policyId: 'p1', versionNumber: 1 } as any);

        await expect(requestPolicyApproval(ctx, 'p1', 'v1')).rejects.toThrow(/already published/);
        expect(approvals.request).not.toHaveBeenCalled();
    });

    it('refuses an archived policy', async () => {
        repo.getById.mockResolvedValue({ id: 'p1', status: 'ARCHIVED' } as any);
        versions.getById.mockResolvedValue(v2 as any);

        await expect(requestPolicyApproval(ctx, 'p1', 'v2')).rejects.toThrow(/archived/);
        expect(repo.updateStatus).not.toHaveBeenCalled();
    });

    it('asks about a revision while the policy stays published, and tells every owner and admin with an address', async () => {
        repo.getById.mockResolvedValue({
            id: 'p1',
            title: 'Access',
            status: 'PUBLISHED',
            currentVersionId: 'v1',
            currentVersion: { id: 'v1', versionNumber: 1 },
        } as any);
        versions.getById.mockResolvedValue(v2 as any);
        approvals.findPending.mockResolvedValue([]);
        approvals.request.mockResolvedValue({ id: 'ap-1' } as any);
        mockDb.user.findUnique.mockResolvedValue({ name: null });
        mockDb.tenantMembership.findMany.mockResolvedValue([
            { user: { email: null, name: 'No Address' } },
            { user: { email: 'owner@example.com', name: null } },
        ]);

        const noSlug = makeRequestContext('ADMIN', { tenantSlug: undefined });
        await requestPolicyApproval(noSlug, 'p1', 'v2');

        expect(repo.updateStatus).not.toHaveBeenCalled();
        const row = auditOf('POLICY_APPROVAL_REQUESTED');
        expect(row.detailsJson.toStatus).toBe('PUBLISHED');
        expect(row.detailsJson.reason).toBe(
            'Approval requested for version 2, a revision of published version 1',
        );
        expect(row.metadata).toEqual({ versionId: 'v2', approvalId: 'ap-1', revisionOfVersionId: 'v1' });

        expect(email).toHaveBeenCalledTimes(1);
        const sent = email.mock.calls[0][1] as any;
        expect(sent.toEmail).toBe('owner@example.com');
        expect(sent.payload).toMatchObject({
            requesterName: 'A team member',
            approverName: 'owner@example.com',
            tenantSlug: '',
        });
    });

    it('keeps the request when the notification read fails', async () => {
        repo.getById.mockResolvedValue({ id: 'p1', title: 'Access', status: 'DRAFT' } as any);
        versions.getById.mockResolvedValue(v2 as any);
        approvals.findPending.mockResolvedValue([]);
        approvals.request.mockResolvedValue({ id: 'ap-2' } as any);
        mockDb.user.findUnique.mockRejectedValue(new Error('db down'));

        await expect(requestPolicyApproval(ctx, 'p1', 'v2')).resolves.toEqual({ id: 'ap-2' });
        expect(repo.updateStatus).toHaveBeenCalledWith(mockDb, ctx, 'p1', 'IN_REVIEW');
        expect(mockWarn).toHaveBeenCalledWith('failed to enqueue policy approval email', {
            component: 'notifications',
        });
    });
});

describe('decidePolicyApproval', () => {
    const revisionApproval = {
        id: 'ap-1',
        policyId: 'p1',
        policyVersionId: 'v2',
        status: 'PENDING',
        requestedByUserId: 'requester-1',
        policyVersion: { versionNumber: 2 },
        policy: {
            tenantId: 'tenant-1',
            title: 'Access',
            status: 'PUBLISHED',
            currentVersion: { id: 'v1', versionNumber: 1 },
        },
    };

    it('refuses an approval belonging to another workspace', async () => {
        approvals.getById.mockResolvedValue({
            ...revisionApproval,
            policy: { ...revisionApproval.policy, tenantId: 'tenant-other' },
        } as any);

        await expect(
            decidePolicyApproval(ctx, 'p1', 'ap-1', { decision: 'APPROVED' }),
        ).rejects.toMatchObject({ status: 403 });
        expect(approvals.decide).not.toHaveBeenCalled();
    });

    it('treats a published policy whose versions were not read as no longer asking', async () => {
        approvals.getById.mockResolvedValue({
            ...revisionApproval,
            policyVersion: undefined,
            policy: { ...revisionApproval.policy, currentVersion: undefined },
        } as any);

        await expect(
            decidePolicyApproval(ctx, 'p1', 'ap-1', { decision: 'REJECTED' }),
        ).rejects.toThrow(/no longer current — the policy has since moved to PUBLISHED/);
    });

    it('refuses the author of the version, even when somebody else asked', async () => {
        approvals.getById.mockResolvedValue(revisionApproval as any);
        mockDb.policyVersion.findFirst.mockResolvedValue({ createdById: ctx.userId });

        await expect(
            decidePolicyApproval(ctx, 'p1', 'ap-1', { decision: 'APPROVED' }),
        ).rejects.toThrow(/a policy version you authored/);
        expect(approvals.decide).not.toHaveBeenCalled();
    });

    it('reports a claim lost to a concurrent decision', async () => {
        approvals.getById.mockResolvedValue(revisionApproval as any);
        mockDb.policyVersion.findFirst.mockResolvedValue({ createdById: 'author-2' });
        approvals.decide.mockResolvedValue(null as any);

        await expect(
            decidePolicyApproval(ctx, 'p1', 'ap-1', { decision: 'APPROVED' }),
        ).rejects.toThrow(/decided by someone else just now/);
        expect(audit).not.toHaveBeenCalled();
    });

    it('approves a revision without moving the policy, telling the requester by address', async () => {
        approvals.getById.mockResolvedValue(revisionApproval as any);
        mockDb.policyVersion.findFirst.mockResolvedValue({ createdById: 'author-2' });
        approvals.decide.mockResolvedValue({ id: 'ap-1', policyVersionId: 'v2' } as any);
        mockDb.tenantMembership.findFirst.mockResolvedValue({ user: { email: 'req@example.com', name: null } });
        mockDb.user.findUnique.mockResolvedValue({ name: null });

        const noSlug = makeRequestContext('ADMIN', { tenantSlug: undefined });
        await decidePolicyApproval(noSlug, 'p1', 'ap-1', { decision: 'APPROVED' });

        expect(repo.updateStatus).not.toHaveBeenCalled();
        const row = auditOf('POLICY_APPROVED');
        expect(row.detailsJson).toMatchObject({ fromStatus: 'PUBLISHED', toStatus: 'PUBLISHED' });
        expect(row.metadata).toMatchObject({ revisionReview: true, comment: null });

        const sent = email.mock.calls[0][1] as any;
        expect(sent.type).toBe('POLICY_APPROVED');
        expect(sent.payload).toMatchObject({
            deciderName: 'An administrator',
            requesterName: 'req@example.com',
            tenantSlug: '',
        });
        expect(enqueueKnowledgeIndex).toHaveBeenCalledWith(
            expect.objectContaining({ sourceModel: 'PolicyVersion', sourceId: 'v2' }),
        );
    });

    it('sends nothing to a requester with no address', async () => {
        approvals.getById.mockResolvedValue({
            ...revisionApproval,
            policy: { ...revisionApproval.policy, status: 'IN_REVIEW' },
        } as any);
        approvals.decide.mockResolvedValue({ id: 'ap-1', policyVersionId: 'v2' } as any);
        mockDb.tenantMembership.findFirst.mockResolvedValue({ user: { email: null, name: 'Nameless' } });

        await decidePolicyApproval(ctx, 'p1', 'ap-1', { decision: 'REJECTED', comment: '  ' });

        expect(repo.updateStatus).toHaveBeenCalledWith(mockDb, ctx, 'p1', 'DRAFT');
        expect(auditActions()).toContain('POLICY_REJECTED');
        expect(email).not.toHaveBeenCalled();
        expect(enqueueKnowledgeIndex).not.toHaveBeenCalled();
    });
});

describe('publishPolicy', () => {
    it('refuses an APPROVED policy that carries no approval record', async () => {
        repo.getById.mockResolvedValue({ id: 'p1', status: 'APPROVED', currentVersionId: null } as any);
        versions.getById.mockResolvedValue({ id: 'v1', policyId: 'p1', versionNumber: 1 } as any);
        approvals.latestApproved.mockResolvedValue(null as any);

        await expect(publishPolicy(ctx, 'p1', 'v1')).rejects.toThrow(
            /carries no approval record to publish against/,
        );
        expect(repo.setCurrentVersion).not.toHaveBeenCalled();
    });

    it('carries a campaign of more than one page forward, keeping each original assigner', async () => {
        repo.getById
            .mockResolvedValueOnce({
                id: 'p1',
                title: 'Access',
                status: 'APPROVED',
                currentVersionId: 'v1',
                currentVersion: { id: 'v1', versionNumber: 1, changeSummary: null },
                lifecycleVersion: 1,
                lifecycleHistoryJson: null,
            } as any)
            .mockResolvedValueOnce({ id: 'p1', status: 'PUBLISHED' } as any);
        versions.getById.mockResolvedValue({ id: 'v2', policyId: 'p1', versionNumber: 2 } as any);
        approvals.latestApproved.mockResolvedValue({ policyVersionId: 'v2' } as any);

        const firstPage = Array.from({ length: 1000 }, (_, i) => ({
            userId: `u${String(i).padStart(4, '0')}`,
            assignedById: i === 0 ? null : 'assigner-1',
        }));
        mockDb.policyAcknowledgementAssignment.findMany
            .mockResolvedValueOnce(firstPage)
            .mockResolvedValueOnce([{ userId: 'u1000', assignedById: 'assigner-2' }]);
        // Everybody is still a member but the last person of the first page, so
        // the walk must go on from them all the same.
        mockDb.tenantMembership.findMany.mockImplementation(async ({ where }: any) =>
            where.userId.in.filter((id: string) => id !== 'u0999').map((userId: string) => ({ userId })),
        );
        mockDb.notification.create.mockRejectedValueOnce(new Error('duplicate'));
        mockPushToSharePoint.mockRejectedValue('sharepoint offline');

        await expect(publishPolicy(ctx, 'p1', 'v2')).resolves.toEqual({ id: 'p1', status: 'PUBLISHED' });

        const pages = mockDb.policyAcknowledgementAssignment.findMany.mock.calls;
        expect(pages).toHaveLength(2);
        expect(pages[0][0].where).toEqual({ policyVersionId: 'v1' });
        expect(pages[1][0].where).toEqual({ policyVersionId: 'v1', userId: { gt: 'u0999' } });

        const carried = mockDb.policyAcknowledgementAssignment.createMany.mock.calls[0][0].data;
        expect(carried).toHaveLength(1000);
        expect(carried.map((a: { userId: string }) => a.userId)).not.toContain('u0999');
        expect(carried[0]).toEqual({ policyVersionId: 'v2', userId: 'u0000', assignedById: ctx.userId });
        expect(carried[1].assignedById).toBe('assigner-1');
        expect(carried[999]).toEqual({ policyVersionId: 'v2', userId: 'u1000', assignedById: 'assigner-2' });

        // One refused notification does not stop the others.
        expect(mockDb.notification.create).toHaveBeenCalledTimes(1000);
        expect(mockEdgeError).toHaveBeenCalledWith('Policy publish: SharePoint push failed', {
            component: 'sharepoint',
            policyId: 'p1',
            error: 'sharepoint offline',
        });
    });
});

describe('rollbackPolicy', () => {
    const snapshot = {
        version: 2,
        versionId: 'v1',
        versionNumber: 1,
        changeSummary: null,
        supersededAt: '2026-12-01T00:00:00.000Z',
        supersededByUserId: 'u-old',
    };

    it('refuses a policy that does not exist', async () => {
        repo.getById.mockResolvedValue(null as any);

        await expect(rollbackPolicy(ctx, 'missing')).rejects.toMatchObject({ status: 404 });
    });

    it('refuses a policy with no recorded history', async () => {
        repo.getById.mockResolvedValue({ id: 'p1', status: 'PUBLISHED', lifecycleHistoryJson: null } as any);

        await expect(rollbackPolicy(ctx, 'p1')).rejects.toThrow(/No previous published version/);
    });

    it.each([
        ['no longer exists', null],
        ['belongs to another policy', { id: 'v1', policyId: 'p-other', versionNumber: 1 }],
    ])('refuses a target version that %s', async (_label, target) => {
        repo.getById.mockResolvedValue({
            id: 'p1',
            status: 'PUBLISHED',
            lifecycleHistoryJson: [snapshot],
        } as any);
        versions.getById.mockResolvedValue(target as any);

        await expect(rollbackPolicy(ctx, 'p1')).rejects.toThrow(/no longer exists/);
        expect(repo.setCurrentVersion).not.toHaveBeenCalled();
    });

    it('rolls back to the version already live without recording it twice', async () => {
        repo.getById
            .mockResolvedValueOnce({
                id: 'p1',
                title: 'Access',
                status: 'PUBLISHED',
                currentVersionId: 'v1',
                currentVersion: { id: 'v1', versionNumber: 1 },
                lifecycleVersion: 3,
                lifecycleHistoryJson: [snapshot],
            } as any)
            .mockResolvedValueOnce({ id: 'p1', lifecycleVersion: 4 } as any);
        versions.getById.mockResolvedValue({ id: 'v1', policyId: 'p1', versionNumber: 1 } as any);

        await rollbackPolicy(ctx, 'p1');

        expect(mockDb.policy.update).toHaveBeenCalledWith({
            where: { id: 'p1' },
            data: { lifecycleVersion: 4, lifecycleHistoryJson: [] },
        });
        // Nothing to carry from a version onto itself, so nobody is told.
        expect(mockDb.policyAcknowledgementAssignment.findMany).not.toHaveBeenCalled();
        expect(mockDb.notification.create).not.toHaveBeenCalled();
    });

    it('tells the carried assignees under a fallback key when the re-read misses', async () => {
        repo.getById
            .mockResolvedValueOnce({
                id: 'p1',
                title: 'Access',
                status: 'PUBLISHED',
                currentVersionId: 'v2',
                currentVersion: { id: 'v2', versionNumber: 2, changeSummary: 'Tightened' },
                lifecycleVersion: 3,
                lifecycleHistoryJson: [snapshot],
                versions: [
                    { id: 'v1', versionNumber: 1 },
                    { id: 'v2', versionNumber: 2 },
                ],
            } as any)
            .mockResolvedValueOnce(null as any);
        versions.getById.mockResolvedValue({ id: 'v1', policyId: 'p1', versionNumber: 1 } as any);
        mockDb.policyAcknowledgementAssignment.findMany.mockResolvedValueOnce([
            { userId: 'u1', assignedById: 'a1' },
            { userId: 'u2', assignedById: 'a1' },
        ]);
        mockDb.tenantMembership.findMany.mockResolvedValueOnce([{ userId: 'u1' }, { userId: 'u2' }]);
        mockDb.notification.create.mockRejectedValueOnce(new Error('duplicate'));
        mockPushToSharePoint.mockRejectedValue('sharepoint offline');

        await expect(rollbackPolicy(ctx, 'p1')).resolves.toBeNull();

        expect(approvals.supersedePending).toHaveBeenCalledWith(
            mockDb,
            ctx,
            'p1',
            'Superseded — the policy was rolled back.',
            ['v1'],
        );
        const history = mockDb.policy.update.mock.calls[0][0].data.lifecycleHistoryJson;
        expect(history).toEqual([
            expect.objectContaining({ version: 3, versionId: 'v2', versionNumber: 2, changeSummary: 'Tightened' }),
        ]);

        const keys = mockDb.notification.create.mock.calls.map((c: any[]) => c[0].data.dedupeKey);
        const ackKey = expect.stringMatching(/^POLICY_ACK_REQUIRED:v1:rollback-t\d+:u[12]$/);
        expect(keys).toEqual([ackKey, ackKey]);
        expect(mockEdgeError).toHaveBeenCalledWith('Policy rollback: SharePoint push failed', {
            component: 'sharepoint',
            policyId: 'p1',
            error: 'sharepoint offline',
        });
    });
});
