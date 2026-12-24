/**
 * Internal audit's sampled-workpaper reviews, against a mocked database: who
 * sees which rows and why a row is not answerable, the read-only overview, the
 * reviewer's refusals by reason, the once-only answer and its dissent raise,
 * and the sampling-rate refusals asked again under the lock.
 */
jest.mock('@/lib/db-context', () => ({
    runInTenantContext: (_ctx: unknown, fn: (db: unknown) => unknown) => fn(mockDb),
}));
jest.mock('@/lib/audit', () => {
    const { strictMock } = jest.requireActual('../helpers/strict-mock');
    return strictMock('@/lib/audit', jest.requireActual('@/lib/audit'), {
        appendAuditEntry: (entry: unknown) => mockAppend(entry),
    });
});
jest.mock('@/lib/observability/logger', () => ({
    logger: { info: jest.fn(), warn: (...a: unknown[]) => mockWarn(...a), error: jest.fn(), debug: jest.fn() },
}));
jest.mock('@/app-layer/repositories/AuditWorkpaperRepository', () => ({
    AuditWorkpaperRepository: { getById: (...a: unknown[]) => mockGetWorkpaper(...a) },
}));
jest.mock('@/app-layer/usecases/audit-workpaper-narrative', () => ({
    narrativeOfWorkpaper: () => Promise.resolve(null),
}));
jest.mock('@/app-layer/usecases/agent-proposals', () => ({
    createAgentProposal: (...a: unknown[]) => mockCreateProposal(...a),
}));
jest.mock('@/app-layer/usecases/audit-workpaper', () => ({
    stampWorkpaperReviewedInTx: () => Promise.resolve(true),
}));

import {
    getWorkpaperReview,
    listWorkpaperReviews,
    raiseDissentFindingProposal,
    recordWorkpaperReview,
    setWorkpaperReviewSamplePercent,
} from '@/app-layer/usecases/audit-workpaper-sample-review';
import { makeRequestContext } from '../helpers/make-context';

const mockDb = {
    $executeRawUnsafe: jest.fn(),
    tenantMembership: { findFirst: jest.fn(), findMany: jest.fn() },
    registeredAgent: { findMany: jest.fn(), findFirst: jest.fn() },
    auditWorkpaper: { findFirst: jest.fn() },
    tenantSecuritySettings: { findFirst: jest.fn(), upsert: jest.fn() },
    auditWorkpaperSampleReview: { findMany: jest.fn(), findFirst: jest.fn(), updateMany: jest.fn() },
    agentProposal: { findFirst: jest.fn() },
};
const mockAppend = jest.fn();
const mockWarn = jest.fn();
const mockGetWorkpaper = jest.fn();
const mockCreateProposal = jest.fn();

const MARIA = 'user-1';
const THIRD = { userId: MARIA, status: 'ACTIVE', lineOfDefence: 'THIRD' };

function listRow(overrides: Record<string, unknown>) {
    return {
        id: 'rev-1',
        workpaperId: 'wp-1',
        samplingEpoch: 'audit-workpaper-review@2026-11',
        samplePercent: 100,
        sampledAt: new Date('2026-11-01T00:00:00Z'),
        assignedToUserId: MARIA,
        unassignedReason: null,
        assignedAt: new Date('2026-11-01T00:00:00Z'),
        outcome: 'PENDING',
        dissentCodes: [],
        reviewedAt: null,
        findingProposalId: null,
        workpaper: { auditorAgentId: 'agent-auditor' },
        ...overrides,
    };
}

function reviewRow(overrides: Record<string, unknown> = {}) {
    return {
        ...listRow({}),
        seedFingerprint: 'seed-1',
        reviewedByUserId: null,
        ...overrides,
    };
}

/** No auditor agent owned: the caller is internal audit when THIRD and ACTIVE. */
function standing(member: Record<string, unknown> | null) {
    mockDb.tenantMembership.findFirst.mockResolvedValueOnce(member);
    mockDb.registeredAgent.findMany.mockResolvedValueOnce([]);
}

function errorOf(promise: Promise<unknown>) {
    return promise.then(
        () => {
            throw new Error('expected a refusal');
        },
        (e: unknown) => e as { message: string; status?: number; details?: { reason?: string } },
    );
}

beforeEach(() => {
    jest.resetAllMocks();
    mockDb.$executeRawUnsafe.mockResolvedValue(1);
    mockAppend.mockResolvedValue(undefined);
    mockDb.tenantSecuritySettings.findFirst.mockResolvedValue({ workpaperReviewSamplePercent: 40 });
});

describe('who may ask at all', () => {
    it('refuses a person without audits.view', async () => {
        const base = makeRequestContext('ADMIN');
        const ctx = makeRequestContext('ADMIN', {
            appPermissions: { ...base.appPermissions, audits: { ...base.appPermissions.audits, view: false } },
        });

        await expect(listWorkpaperReviews(ctx)).rejects.toThrow('You do not have permission to review audit workpapers.');
    });
});

describe('listWorkpaperReviews', () => {
    it('gives a caller who is not a member no rows, naming why', async () => {
        standing(null);

        const result = await listWorkpaperReviews(makeRequestContext('ADMIN'));

        expect(result.reviewer).toEqual({ eligible: false, reason: 'REVIEWER_NOT_ACTIVE_MEMBER' });
        expect(result.sampleRate).toEqual({ percent: 40, canChange: false, refusal: 'REVIEWER_NOT_ACTIVE_MEMBER' });
        expect(result.rows).toEqual([]);
        expect(mockDb.auditWorkpaperSampleReview.findMany).not.toHaveBeenCalled();
    });

    it('names each row as the answer path would, for internal audit', async () => {
        standing(THIRD);
        mockDb.auditWorkpaperSampleReview.findMany.mockResolvedValue([
            listRow({ id: 'r-done', outcome: 'CONCURRED' }),
            listRow({ id: 'r-nobody', assignedToUserId: null, unassignedReason: 'NO_THIRD_LINE_MEMBER' }),
            listRow({ id: 'r-elena', assignedToUserId: 'user-elena' }),
            listRow({ id: 'r-georgi', assignedToUserId: 'user-georgi' }),
            listRow({ id: 'r-stranger', assignedToUserId: 'user-stranger' }),
            listRow({ id: 'r-lost-auditor', workpaper: { auditorAgentId: 'agent-gone' } }),
            listRow({ id: 'r-mine' }),
        ]);
        mockDb.registeredAgent.findMany.mockResolvedValueOnce([{ id: 'agent-auditor', ownerUserId: 'user-petar' }]);
        mockDb.tenantMembership.findMany.mockResolvedValue([
            { userId: 'user-elena', user: { name: null, email: 'elena@example.com' } },
            { userId: 'user-georgi', user: { name: null, email: null } },
        ]);

        const result = await listWorkpaperReviews(makeRequestContext('ADMIN'));

        expect(result.scope).toBe('ALL');
        const byId = Object.fromEntries(result.rows.map((r) => [r.id, r]));
        expect(byId['r-done'].refusal).toBe('ALREADY_REVIEWED');
        expect(byId['r-nobody'].refusal).toBe('UNASSIGNED');
        expect(byId['r-nobody'].assignee).toBeNull();
        expect(byId['r-elena'].refusal).toBe('NOT_ASSIGNED_REVIEWER');
        expect(byId['r-elena'].assignee).toEqual({ userId: 'user-elena', name: 'elena@example.com' });
        expect(byId['r-georgi'].assignee).toEqual({ userId: 'user-georgi', name: 'user-georgi' });
        expect(byId['r-stranger'].assignee).toEqual({ userId: 'user-stranger', name: 'user-stranger' });
        expect(byId['r-lost-auditor'].refusal).toBe('AUDITOR_OWNER_UNKNOWN');
        expect(byId['r-mine']).toEqual(expect.objectContaining({ mine: true, answerable: true, refusal: null }));
    });

    it('shows a third-line auditor owner only their own rows, never answerable', async () => {
        mockDb.tenantMembership.findFirst.mockResolvedValueOnce(THIRD);
        mockDb.registeredAgent.findMany
            .mockResolvedValueOnce([{ id: 'agent-auditor', isAuditor: true }])
            .mockResolvedValueOnce([{ id: 'agent-auditor', ownerUserId: MARIA }]);
        mockDb.auditWorkpaperSampleReview.findMany.mockResolvedValue([listRow({})]);
        mockDb.tenantMembership.findMany.mockResolvedValue([
            { userId: MARIA, user: { name: 'Maria', email: 'maria@example.com' } },
        ]);

        const result = await listWorkpaperReviews(makeRequestContext('ADMIN'));

        expect(result.scope).toBe('OWN');
        expect(result.sampleRate.refusal).toBe('REVIEWER_OWNS_AUDITOR');
        const where = (mockDb.auditWorkpaperSampleReview.findMany.mock.calls[0][0] as { where: unknown }).where;
        expect(where).toEqual({ tenantId: 'tenant-1', assignedToUserId: MARIA });
        expect(result.rows[0]).toEqual(
            expect.objectContaining({ refusal: 'REVIEWER_OWNS_AUDITOR', answerable: false }),
        );
        expect(result.rows[0].assignee).toEqual({ userId: MARIA, name: 'Maria' });
    });
});

describe('getWorkpaperReview — internal audit reads somebody else’s row', () => {
    function asInternalAudit(firstRead: Record<string, unknown>) {
        mockDb.auditWorkpaperSampleReview.findFirst.mockResolvedValueOnce(firstRead);
        standing(THIRD);
    }

    it('answers 404 when the row vanished between the two reads', async () => {
        asInternalAudit({ assignedToUserId: 'user-elena' });
        mockDb.auditWorkpaperSampleReview.findFirst.mockResolvedValueOnce(null);

        await expect(getWorkpaperReview(makeRequestContext('ADMIN'), 'rev-1')).rejects.toThrow(
            'Sampled workpaper not found',
        );
    });

    it('reads an answered row as ALREADY_REVIEWED and an unassigned one as UNASSIGNED', async () => {
        mockGetWorkpaper.mockResolvedValue({ id: 'wp-1', auditorAgentId: 'agent-auditor' });
        mockDb.registeredAgent.findFirst.mockResolvedValue({ id: 'agent-auditor', name: 'Auditor' });

        asInternalAudit({ assignedToUserId: 'user-elena' });
        mockDb.auditWorkpaperSampleReview.findFirst.mockResolvedValueOnce(reviewRow({ outcome: 'DISSENTED' }));
        const answered = await getWorkpaperReview(makeRequestContext('ADMIN'), 'rev-1');
        expect(answered.viewer).toEqual({ mine: false, answerable: false, refusal: 'ALREADY_REVIEWED' });
        expect(answered.auditorAgent).toEqual({ id: 'agent-auditor', name: 'Auditor' });

        asInternalAudit({ assignedToUserId: null });
        mockDb.auditWorkpaperSampleReview.findFirst.mockResolvedValueOnce(reviewRow({ assignedToUserId: null }));
        const unassigned = await getWorkpaperReview(makeRequestContext('ADMIN'), 'rev-1');
        expect(unassigned.viewer.refusal).toBe('UNASSIGNED');
    });
});

describe('getWorkpaperReview — the assignee', () => {
    function asAssignee(review: Record<string, unknown>, member: Record<string, unknown> | null, owner: string | null) {
        mockDb.auditWorkpaperSampleReview.findFirst
            .mockResolvedValueOnce({ assignedToUserId: review.assignedToUserId })
            .mockResolvedValueOnce(review);
        mockDb.tenantMembership.findFirst.mockResolvedValueOnce(member);
        mockDb.registeredAgent.findFirst.mockResolvedValueOnce(owner === null ? null : { ownerUserId: owner });
    }

    it('reads an answered row of their own as ALREADY_REVIEWED', async () => {
        asAssignee(reviewRow({ outcome: 'CONCURRED' }), THIRD, 'user-petar');
        mockGetWorkpaper.mockResolvedValue({ id: 'wp-1', auditorAgentId: 'agent-auditor' });
        mockDb.registeredAgent.findFirst.mockResolvedValueOnce(null);

        const result = await getWorkpaperReview(makeRequestContext('ADMIN'), 'rev-1');

        expect(result.viewer).toEqual({ mine: true, answerable: false, refusal: 'ALREADY_REVIEWED' });
        expect(result.auditorAgent).toBeNull();
    });

    it('answers 404 when the workpaper itself is gone, reading no agent for it', async () => {
        asAssignee(reviewRow(), THIRD, 'user-petar');
        mockGetWorkpaper.mockResolvedValue(null);

        await expect(getWorkpaperReview(makeRequestContext('ADMIN'), 'rev-1')).rejects.toThrow('Workpaper not found');
        expect(mockDb.registeredAgent.findFirst).toHaveBeenCalledTimes(1);
    });

    it('refuses a member who is no longer active, writing AUTHZ_DENIED', async () => {
        asAssignee(reviewRow(), { ...THIRD, status: 'DEACTIVATED' }, 'user-petar');

        const err = await errorOf(getWorkpaperReview(makeRequestContext('ADMIN'), 'rev-1'));

        expect(err.message).toBe('Only an active member of this workspace reviews a sampled workpaper.');
        expect(err.details?.reason).toBe('REVIEWER_NOT_ACTIVE_MEMBER');
        expect(mockAppend).toHaveBeenCalledWith(
            expect.objectContaining({
                action: 'AUTHZ_DENIED',
                detailsJson: expect.objectContaining({ reason: 'REVIEWER_NOT_ACTIVE_MEMBER', workpaperId: 'wp-1' }),
            }),
        );
    });

    it('refuses, without an authority row, a review whose auditor left the register', async () => {
        asAssignee(reviewRow(), THIRD, null);

        const err = await errorOf(getWorkpaperReview(makeRequestContext('ADMIN'), 'rev-1'));

        expect(err.details?.reason).toBe('AUDITOR_OWNER_UNKNOWN');
        expect(err.message).toMatch(/^The auditor agent that wrote this workpaper is no longer in the register/);
        expect(mockAppend).not.toHaveBeenCalled();
    });
});

describe('recordWorkpaperReview', () => {
    function loadsAs(review: Record<string, unknown>) {
        mockDb.auditWorkpaperSampleReview.findFirst.mockResolvedValueOnce(review);
        mockDb.tenantMembership.findFirst.mockResolvedValueOnce(THIRD);
        mockDb.registeredAgent.findFirst.mockResolvedValueOnce({ ownerUserId: 'user-petar' });
    }

    it('refuses an answer that lost the claim to another request', async () => {
        loadsAs(reviewRow());
        mockDb.auditWorkpaperSampleReview.updateMany.mockResolvedValue({ count: 0 });

        const err = await errorOf(
            recordWorkpaperReview(makeRequestContext('ADMIN'), 'rev-1', { outcome: 'CONCURRED' }),
        );

        expect(err.details?.reason).toBe('ALREADY_REVIEWED');
        expect(err.message).toBe(
            'This sampled workpaper was answered, or re-assigned, while this request was in flight.',
        );
    });

    it('writes no dissent codes for a concurrence and raises nothing', async () => {
        loadsAs(reviewRow());
        mockDb.auditWorkpaperSampleReview.updateMany.mockResolvedValue({ count: 1 });

        const result = await recordWorkpaperReview(makeRequestContext('ADMIN'), 'rev-1', { outcome: 'CONCURRED' });

        expect(result).toEqual({ id: 'rev-1', outcome: 'CONCURRED', workpaperStamped: true, findingProposal: null });
        const data = (mockDb.auditWorkpaperSampleReview.updateMany.mock.calls[0][0] as { data: { dissentCodes: unknown } })
            .data;
        expect(data.dissentCodes).toEqual([]);
    });

    it('reports a dissent as NOT_RAISED when the re-read no longer shows a dissent', async () => {
        loadsAs(reviewRow());
        mockDb.auditWorkpaperSampleReview.updateMany.mockResolvedValue({ count: 1 });
        mockDb.auditWorkpaperSampleReview.findFirst.mockResolvedValueOnce(null);

        const result = await recordWorkpaperReview(makeRequestContext('ADMIN'), 'rev-1', {
            outcome: 'DISSENTED',
            dissentCodes: ['SAMPLE_NOT_REPRODUCIBLE'],
        });

        expect(result.findingProposal).toEqual({ status: 'NOT_RAISED', proposalId: null });
        expect(mockCreateProposal).not.toHaveBeenCalled();
    });

    it('keeps the answer when the raise throws something that is not an Error', async () => {
        loadsAs(reviewRow());
        mockDb.auditWorkpaperSampleReview.updateMany.mockResolvedValue({ count: 1 });
        mockDb.$executeRawUnsafe.mockRejectedValue('lock lost');

        const result = await recordWorkpaperReview(makeRequestContext('ADMIN'), 'rev-1', {
            outcome: 'DISSENTED',
            dissentCodes: ['SAMPLE_NOT_REPRODUCIBLE'],
        });

        expect(result.outcome).toBe('DISSENTED');
        expect(result.findingProposal).toEqual({ status: 'NOT_RAISED', proposalId: null });
        expect(mockWarn).toHaveBeenCalledWith(
            'workpaper review: dissent finding proposal not raised; the next sweep raises it',
            expect.objectContaining({ error: 'unknown', reviewId: 'rev-1' }),
        );
    });
});

describe('raiseDissentFindingProposal', () => {
    it('returns the proposal an interrupted run raised, without writing an audit row when the link is already set', async () => {
        mockDb.auditWorkpaperSampleReview.findFirst.mockResolvedValueOnce({
            id: 'rev-1',
            outcome: 'DISSENTED',
            dissentCodes: ['SAMPLE_NOT_REPRODUCIBLE'],
            reviewedByUserId: MARIA,
            samplingEpoch: 'audit-workpaper-review@2026-11',
            findingProposalId: null,
            workpaper: {
                id: 'wp-1', procedureId: 'p1', catalogueVersion: 1, periodLabel: '2026-11',
                conclusion: 'PASS', conclusionBasis: 'OK', auditorAgentId: 'agent-auditor',
            },
        });
        mockDb.agentProposal.findFirst.mockResolvedValue({ id: 'prop-earlier' });
        mockDb.auditWorkpaperSampleReview.updateMany.mockResolvedValue({ count: 0 });

        const result = await raiseDissentFindingProposal(makeRequestContext('ADMIN'), 'rev-1');

        expect(result).toEqual({ proposalId: 'prop-earlier', raised: false });
        expect(mockCreateProposal).not.toHaveBeenCalled();
        expect(mockAppend).not.toHaveBeenCalled();
    });
});

describe('setWorkpaperReviewSamplePercent', () => {
    it('refuses a caller who is not an active member, with its own sentence', async () => {
        standing({ ...THIRD, status: 'DEACTIVATED' });

        const err = await errorOf(setWorkpaperReviewSamplePercent(makeRequestContext('ADMIN'), { samplePercent: 50 }));

        expect(err.details?.reason).toBe('REVIEWER_NOT_ACTIVE_MEMBER');
        expect(err.message).toBe('Only an active member of this workspace sets internal audit’s sampling rate.');
    });

    it('refuses when the standing asked again under the lock has changed', async () => {
        standing(THIRD);
        standing({ ...THIRD, lineOfDefence: 'SECOND' });

        const err = await errorOf(setWorkpaperReviewSamplePercent(makeRequestContext('ADMIN'), { samplePercent: 50 }));

        expect(err.details?.reason).toBe('REVIEWER_LINE_NOT_THIRD');
        expect(err.message).toBe(
            'Internal audit’s sampling rate is set by internal audit: your line of defence is not THIRD.',
        );
        expect(mockDb.tenantSecuritySettings.upsert).not.toHaveBeenCalled();
        expect(mockAppend).toHaveBeenCalledWith(
            expect.objectContaining({
                action: 'AUTHZ_DENIED',
                actorType: 'USER',
                detailsJson: expect.objectContaining({ reason: 'REVIEWER_LINE_NOT_THIRD' }),
            }),
        );
    });
});
