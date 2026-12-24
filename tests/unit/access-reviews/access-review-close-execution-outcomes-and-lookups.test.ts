/**
 * What a member access-review close records for each decision when the write
 * itself fails (last-OWNER trigger, any other failure, a stale subject), what
 * its evidence falls back to when a row is missing, and how the campaign
 * lookups refuse a campaign or decision that is not there.
 */
jest.mock('@/lib/db-context', () => ({ runInTenantContext: jest.fn() }));
jest.mock('@/app-layer/events/audit', () => ({ logEvent: jest.fn().mockResolvedValue(undefined) }));
jest.mock('@/lib/observability/logger', () => ({
    logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));
const mockWrite = jest.fn();
jest.mock('@/lib/storage', () => ({
    getStorageProvider: jest.fn(() => ({ name: 'local', write: mockWrite })),
    buildTenantObjectKey: jest.fn((t: string, d: string, f: string) => `${t}/${d}/${f}`),
}));
const mockGeneratePdf = jest.fn();
jest.mock('@/app-layer/reports/pdf/accessReview', () => ({
    generateAccessReviewPdf: (input: unknown) => mockGeneratePdf(input),
}));
jest.mock('@/app-layer/reports/pdf/collect-buffer', () => ({
    collectPdfBuffer: jest.fn(async () => Buffer.from('%PDF-1.4 test')),
}));

import { makeRequestContext } from '../../helpers/make-context';
import { runInTenantContext } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { logger } from '@/lib/observability/logger';
import type { RequestContext } from '@/app-layer/types';
import {
    closeAccessReview,
    createAccessReview,
    getAccessReview,
    getAccessReviewWithActivity,
    narrowAgentSubjects,
    regenerateAccessReviewEvidence,
    submitDecision,
    UNRECORDED_OUTCOME,
    updateAccessReviewSettings,
} from '@/app-layer/usecases/access-review';

const mockRunInTx = runInTenantContext as unknown as jest.Mock;
const admin = () => makeRequestContext('ADMIN', { tenantId: 'tenant-1', userId: 'admin-1' });

function withDb(db: unknown) {
    mockRunInTx.mockImplementation(async (_ctx: unknown, fn: (tx: unknown) => unknown) => fn(db));
}

const auditOf = (action: string) =>
    (logEvent as jest.Mock).mock.calls.filter((c) => c[2].action === action).map((c) => c[2]);

interface MembershipRow {
    id: string;
    userId: string;
    role: string;
    status: string;
    customRoleId: string | null;
}

function decisionRow(
    id: string,
    decision: 'CONFIRM' | 'REVOKE' | 'MODIFY',
    membership: MembershipRow | null,
) {
    return {
        id,
        membershipId: membership?.id ?? null,
        subjectUserId: `u-${id}`,
        snapshotRole: 'EDITOR',
        snapshotMembershipStatus: 'ACTIVE',
        decision,
        modifiedToRole: decision === 'MODIFY' ? 'READER' : null,
        modifiedToCustomRoleId: null,
        executedAt: null,
        decidedAt: new Date('2026-10-19T09:00:00.000Z'),
        decidedByUserId: 'reviewer-1',
        notes: null,
        membership,
        subjectUser: { id: `u-${id}`, email: `${id}@example.test`, name: null },
    };
}

const member = (id: string, customRoleId: string | null = null): MembershipRow => ({
    id,
    userId: `user-${id}`,
    role: 'EDITOR',
    status: 'ACTIVE',
    customRoleId,
});

function closeDb(
    decisions: unknown[],
    opts: {
        update?: jest.Mock;
        tenant?: { name: string } | null;
        closer?: { email: string } | null;
        review?: Record<string, unknown>;
    } = {},
) {
    const db = {
        $executeRawUnsafe: jest.fn().mockResolvedValue(0),
        accessReview: {
            findFirst: jest.fn().mockResolvedValue({
                id: 'ar-1',
                tenantId: 'tenant-1',
                name: 'Q4 review',
                description: 'Quarterly look at who holds what',
                scope: 'ALL_USERS',
                status: 'IN_REVIEW',
                deletedAt: null,
                periodStartAt: new Date('2026-07-01T00:00:00.000Z'),
                periodEndAt: new Date('2026-09-30T00:00:00.000Z'),
                reviewer: { email: 'reviewer@example.test' },
                createdBy: { email: 'creator@example.test' },
                ...opts.review,
            }),
            updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        },
        accessReviewDecision: {
            findMany: jest.fn().mockResolvedValue(decisions),
            updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        },
        tenantMembership: {
            findMany: jest.fn().mockResolvedValue([{ id: 'm-owner', userId: 'owner-1' }]),
            update: opts.update ?? jest.fn().mockResolvedValue({}),
        },
        tenant: { findUnique: jest.fn().mockResolvedValue(opts.tenant === undefined ? { name: 'Acme' } : opts.tenant) },
        user: {
            findUnique: jest
                .fn()
                .mockResolvedValue(opts.closer === undefined ? { email: 'closer@example.test' } : opts.closer),
        },
        fileRecord: { create: jest.fn().mockResolvedValue({ id: 'file-1' }) },
    };
    withDb(db);
    return db;
}

beforeEach(() => {
    jest.clearAllMocks();
    mockWrite.mockResolvedValue({ sizeBytes: 2048, sha256: 'ab'.repeat(32) });
    mockGeneratePdf.mockReturnValue({});
});

describe('closeAccessReview — the outcome recorded when the write cannot be made', () => {
    it('a REVOKE and a MODIFY the last-OWNER trigger refuses are recorded SKIPPED_LAST_OWNER, and the campaign still closes', async () => {
        const update = jest.fn().mockRejectedValue(new Error('P0001: tenant would have no ACTIVE OWNER'));
        closeDb([decisionRow('d-1', 'REVOKE', member('m-1')), decisionRow('d-2', 'MODIFY', member('m-2'))], { update });

        const result = await closeAccessReview(admin(), 'ar-1');

        expect(result.executions.map((e) => [e.decisionId, e.outcome])).toEqual([
            ['d-1', 'SKIPPED_LAST_OWNER'],
            ['d-2', 'SKIPPED_LAST_OWNER'],
        ]);
        expect(result.counts).toEqual({ total: 2, executed: 0, confirmed: 0, skipped: 2 });
        const executed = auditOf('ACCESS_REVIEW_DECISION_EXECUTED').map((a) => a.detailsJson.after);
        expect(executed[0]).toEqual({ accessReviewId: 'ar-1', decision: 'REVOKE', outcome: 'SKIPPED_LAST_OWNER', membershipId: 'm-1' });
        expect(executed[1]).toEqual({ accessReviewId: 'ar-1', decision: 'MODIFY', outcome: 'SKIPPED_LAST_OWNER', membershipId: 'm-2' });
    });

    it.each([
        ['REVOKE', new Error('connection reset')],
        ['MODIFY', new Error('connection reset')],
        ['REVOKE', 'not an error object'],
        ['MODIFY', 'not an error object'],
    ] as const)('any other failure of a %s write is rethrown, and nothing is marked executed', async (decision, failure) => {
        const update = jest.fn().mockRejectedValue(failure);
        const db = closeDb([decisionRow('d-1', decision, member('m-1'))], { update });

        await expect(closeAccessReview(admin(), 'ar-1')).rejects.toBe(failure);
        expect(db.accessReviewDecision.updateMany).not.toHaveBeenCalled();
        expect(auditOf('ACCESS_REVIEW_CLOSED')).toEqual([]);
    });

    it('a decision whose membership is gone is SKIPPED_STALE and names no membership; no write is attempted', async () => {
        const db = closeDb([decisionRow('d-1', 'REVOKE', null), decisionRow('d-2', 'MODIFY', null)]);

        const result = await closeAccessReview(admin(), 'ar-1');

        expect(result.executions.map((e) => e.outcome)).toEqual(['SKIPPED_STALE', 'SKIPPED_STALE']);
        expect(db.tenantMembership.update).not.toHaveBeenCalled();
        expect(auditOf('ACCESS_REVIEW_DECISION_EXECUTED').map((a) => a.detailsJson.after.membershipId)).toEqual([null, null]);
    });

    it('a MODIFY of a member carrying a custom role clears it, and the audit row names the role it cleared', async () => {
        const db = closeDb([decisionRow('d-1', 'MODIFY', member('m-1', 'cr-auditors'))]);

        await closeAccessReview(admin(), 'ar-1');

        expect(db.tenantMembership.update).toHaveBeenCalledWith({
            where: { id: 'm-1' },
            data: { role: 'READER', customRoleId: null },
        });
        expect(auditOf('ACCESS_REVIEW_DECISION_EXECUTED')[0].detailsJson.after).toEqual({
            accessReviewId: 'ar-1',
            decision: 'MODIFY',
            outcome: 'EXECUTED',
            membershipId: 'm-1',
            fromRole: 'EDITOR',
            toRole: 'READER',
            clearedCustomRoleId: 'cr-auditors',
        });
    });
});

describe('closeAccessReview — the evidence PDF', () => {
    it('carries the description and period, and falls back to "Tenant" and "(unknown)" when those rows are missing', async () => {
        closeDb([decisionRow('d-1', 'CONFIRM', member('m-1'))], { tenant: null, closer: null });

        await closeAccessReview(admin(), 'ar-1');

        expect(mockGeneratePdf.mock.calls[0][0]).toMatchObject({
            tenantName: 'Tenant',
            closedByEmail: '(unknown)',
            campaignDescription: 'Quarterly look at who holds what',
            periodStartIso: '2026-07-01T00:00:00.000Z',
            periodEndIso: '2026-09-30T00:00:00.000Z',
        });
    });

    it('a PDF failure that is not an Error is logged as text, and the close still returns with no evidence', async () => {
        closeDb([decisionRow('d-1', 'CONFIRM', member('m-1'))]);
        mockGeneratePdf.mockImplementation(() => {
            throw 'renderer gave up';
        });

        const result = await closeAccessReview(admin(), 'ar-1');

        expect(result.evidenceFileRecordId).toBeNull();
        expect(result.counts).toEqual({ total: 1, executed: 0, confirmed: 1, skipped: 0 });
        expect(logger.error).toHaveBeenCalledWith(
            'access-review.closeout.pdf_generation_failed',
            expect.objectContaining({ accessReviewId: 'ar-1', error: 'renderer gave up' }),
        );
    });
});

describe('regenerateAccessReviewEvidence — what an unreadable record falls back to', () => {
    function regenerateDb(executed: unknown[], tenant: { name: string } | null, review: Record<string, unknown> | null) {
        withDb({
            accessReview: {
                findFirst: jest.fn().mockResolvedValue(
                    review === null
                        ? null
                        : {
                              id: 'ar-1',
                              tenantId: 'tenant-1',
                              name: 'Q4 review',
                              description: null,
                              scope: 'ALL_USERS',
                              status: 'CLOSED',
                              deletedAt: null,
                              periodStartAt: null,
                              periodEndAt: null,
                              closedAt: new Date('2026-10-20T10:00:00.000Z'),
                              evidenceFileRecordId: null,
                              reviewer: { email: 'reviewer@example.test' },
                              createdBy: { email: 'creator@example.test' },
                              closedBy: null,
                              ...review,
                          },
                ),
                updateMany: jest.fn().mockResolvedValue({ count: 1 }),
            },
            accessReviewDecision: {
                findMany: jest
                    .fn()
                    .mockResolvedValue([
                        decisionRow('d-1', 'CONFIRM', member('m-1')),
                        decisionRow('d-2', 'REVOKE', member('m-2')),
                        decisionRow('d-3', 'REVOKE', member('m-3')),
                    ]),
            },
            auditLog: { findMany: jest.fn().mockResolvedValue(executed) },
            tenant: { findUnique: jest.fn().mockResolvedValue(tenant) },
            fileRecord: { create: jest.fn().mockResolvedValue({ id: 'file-new' }) },
        });
    }

    it('an audit row with no details, no after, or a non-text outcome leaves the decision unrecorded', async () => {
        regenerateDb(
            [
                { entityId: 'd-1', detailsJson: null },
                { entityId: 'd-2', detailsJson: { category: 'access' } },
                { entityId: 'd-3', detailsJson: { after: { outcome: 7 } } },
            ],
            null,
            {},
        );

        await regenerateAccessReviewEvidence(admin(), 'ar-1');

        const input = mockGeneratePdf.mock.calls[0][0];
        expect(input.tenantName).toBe('Tenant');
        expect(input.closedByEmail).toBe('(unknown)');
        expect(input.decisions.map((d: { executionOutcome: string }) => d.executionOutcome)).toEqual([
            UNRECORDED_OUTCOME,
            UNRECORDED_OUTCOME,
            UNRECORDED_OUTCOME,
        ]);
    });

    it.each([
        ['missing', null],
        ['deleted', { deletedAt: new Date('2026-10-21T00:00:00.000Z') }],
    ] as const)('a %s campaign is not found', async (_label, review) => {
        regenerateDb([], { name: 'Acme' }, review);
        await expect(regenerateAccessReviewEvidence(admin(), 'ar-1')).rejects.toMatchObject({
            status: 404,
            message: 'Access review not found',
        });
        expect(mockWrite).not.toHaveBeenCalled();
    });
});

describe('the campaign lookups refuse what is not there', () => {
    it('getAccessReview and getAccessReviewWithActivity answer 404 for a campaign the tenant does not hold', async () => {
        withDb({ accessReview: { findFirst: jest.fn().mockResolvedValue(null) } });
        await expect(getAccessReview(admin(), 'ar-x')).rejects.toMatchObject({ status: 404, message: 'Access review not found' });
        await expect(getAccessReviewWithActivity(admin(), 'ar-x')).rejects.toMatchObject({
            status: 404,
            message: 'Access review not found',
        });
    });

    it('updateAccessReviewSettings answers 404 and writes nothing', async () => {
        const updateMany = jest.fn();
        withDb({ accessReview: { findFirst: jest.fn().mockResolvedValue(null), updateMany } });
        await expect(updateAccessReviewSettings(admin(), 'ar-x', { dueAt: null })).rejects.toMatchObject({
            status: 404,
            message: 'Access review not found',
        });
        expect(updateMany).not.toHaveBeenCalled();
    });
});

describe('submitDecision — a decision or campaign that is not there', () => {
    function decisionDb(found: unknown, updateCount = 1) {
        const db = {
            accessReviewDecision: {
                findFirst: jest.fn().mockResolvedValue(found),
                updateMany: jest.fn().mockResolvedValue({ count: updateCount }),
            },
            accessReview: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
        };
        withDb(db);
        return db;
    }
    const pending = (accessReview: unknown) => ({
        id: 'd-1',
        decision: null,
        subjectUserId: 'u-1',
        snapshotRole: 'EDITOR',
        accessReview,
    });
    const liveReview = { id: 'ar-1', tenantId: 'tenant-1', status: 'IN_REVIEW', reviewerUserId: 'admin-1', deletedAt: null };

    it('an unknown decision is 404 "Decision not found"', async () => {
        const db = decisionDb(null);
        await expect(submitDecision(admin(), 'd-1', { decision: 'CONFIRM' })).rejects.toMatchObject({
            status: 404,
            message: 'Decision not found',
        });
        expect(db.accessReviewDecision.updateMany).not.toHaveBeenCalled();
    });

    it.each([
        ['has no campaign', null],
        ['belongs to a deleted campaign', { ...liveReview, deletedAt: new Date('2026-10-21T00:00:00.000Z') }],
    ] as const)('a decision that %s is 404 "Access review not found"', async (_label, review) => {
        const db = decisionDb(pending(review));
        await expect(submitDecision(admin(), 'd-1', { decision: 'CONFIRM' })).rejects.toMatchObject({
            status: 404,
            message: 'Access review not found',
        });
        expect(db.accessReviewDecision.updateMany).not.toHaveBeenCalled();
    });

    it('a write that matches no row (deleted meanwhile) is 404 "Decision not found", and the campaign does not move', async () => {
        const db = decisionDb(pending(liveReview), 0);
        await expect(submitDecision(admin(), 'd-1', { decision: 'CONFIRM', notes: 'Still needed' })).rejects.toMatchObject({
            status: 404,
            message: 'Decision not found',
        });
        expect(db.accessReviewDecision.updateMany.mock.calls[0][0].data).toMatchObject({ notes: 'Still needed' });
        expect(db.accessReview.updateMany).not.toHaveBeenCalled();
        expect(auditOf('ACCESS_REVIEW_DECISION_SUBMITTED')).toEqual([]);
    });
});

describe('createAccessReview — a CUSTOM scope naming ids it cannot snapshot', () => {
    it('refuses, naming exactly the ids that are not eligible, and creates nothing', async () => {
        const create = jest.fn();
        withDb({
            tenantMembership: {
                findFirst: jest.fn().mockResolvedValue({ id: 'm-reviewer' }),
                findMany: jest.fn().mockResolvedValue([
                    { id: 'm-1', userId: 'u-1', role: 'EDITOR', status: 'ACTIVE', customRoleId: null },
                ]),
            },
            accessReview: { create },
        });

        await expect(
            createAccessReview(admin(), {
                name: 'Contractors',
                scope: 'CUSTOM',
                reviewerUserId: 'reviewer-1',
                customMembershipIds: ['m-1', 'm-gone', 'm-other'],
            }),
        ).rejects.toMatchObject({
            status: 400,
            message: 'Some membership ids are not eligible (deactivated, removed, or not in this tenant): m-gone, m-other',
        });
        expect(create).not.toHaveBeenCalled();
    });

    it('stores a description it was given, sanitised', async () => {
        const create = jest.fn().mockResolvedValue({ id: 'ar-new', name: 'Contractors' });
        withDb({
            tenantMembership: {
                findFirst: jest.fn().mockResolvedValue({ id: 'm-reviewer' }),
                findMany: jest.fn().mockResolvedValue([
                    { id: 'm-1', userId: 'u-1', role: 'EDITOR', status: 'ACTIVE', customRoleId: null },
                ]),
            },
            accessReview: { create },
            accessReviewDecision: { createMany: jest.fn().mockResolvedValue({ count: 1 }) },
        });

        const result = await createAccessReview(admin(), {
            name: 'Contractors',
            description: 'Contract staff <b>only</b>',
            scope: 'CUSTOM',
            reviewerUserId: 'reviewer-1',
            customMembershipIds: ['m-1'],
        });

        expect(result).toEqual({ accessReviewId: 'ar-new', snapshotCount: 1 });
        expect(create.mock.calls[0][0].data.description).toBe('Contract staff only');
    });
});

describe('narrowAgentSubjects — a caller with no admin permissions recorded', () => {
    const agentReview = {
        scope: 'AGENT',
        reviewerUserId: 'reviewer-1',
        connectedDecisions: [{ snapshotJson: { agent: 'a-1' }, subjectRef: 'agent:a-1', notes: 'kept' }],
    };

    it.each([
        ['no appPermissions at all', undefined],
        ['appPermissions without an admin block', {}],
    ] as const)('reads %s as not holding the register: the subjects are withheld', (_label, appPermissions) => {
        const ctx = { ...admin(), appPermissions } as unknown as RequestContext;
        const narrowed = narrowAgentSubjects(ctx, agentReview);
        expect(narrowed.subjectsRestricted).toBe(true);
        expect(narrowed.connectedDecisions).toEqual([{ snapshotJson: null, subjectRef: 'agent', notes: null }]);
    });

    it('an AGENT campaign read without its subjects is not marked restricted', () => {
        const ctx = { ...admin(), appPermissions: undefined } as unknown as RequestContext;
        const { connectedDecisions: _omitted, ...withoutSubjects } = agentReview;
        expect(narrowAgentSubjects(ctx, withoutSubjects).subjectsRestricted).toBe(false);
    });
});
