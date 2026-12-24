/**
 * The review-quality report over proposals with no agent on record: such a
 * group sorts first, its signals carry no subject, and the signal identity
 * names it with a dash; two bursts by one reviewer order by their size.
 */
import {
    computeReviewQuality,
    signalIdentity,
    type ReviewObservation,
} from '@/lib/agentic/automation-bias';

function obs(
    proposalId: string,
    agentId: string | null,
    reviewerUserId: string,
    decidedAtMs: number,
    approvalRung: ReviewObservation['approvalRung'],
): ReviewObservation {
    return {
        proposalId,
        agentId,
        reviewerUserId,
        proposedAtMs: decidedAtMs - 600_000,
        decidedAtMs,
        approved: true,
        approvalRung,
        distinctApprovers: 1,
    };
}

describe('computeReviewQuality with an unattributed agent group', () => {
    it('sorts the agentless group first and reports its shortfall with no subject', () => {
        const observations = [
            obs('p1', 'agent-b', 'user-maria', 1_000_000, 'SECOND_APPROVER'),
            obs('p2', null, 'user-maria', 2_000_000, 'SECOND_APPROVER'),
            obs('p3', 'agent-a', 'user-maria', 3_000_000, 'SECOND_APPROVER'),
        ];
        const report = computeReviewQuality(observations);
        expect(report.agents.map((a) => a.agentId)).toEqual([null, 'agent-a', 'agent-b']);
        const shortfalls = report.signals.filter((s) => s.code === 'SECOND_APPROVER_UNRECORDED');
        expect(shortfalls.map((s) => s.subjectId)).toEqual([null, 'agent-a', 'agent-b']);
        expect(signalIdentity(shortfalls)).toBe(
            'SECOND_APPROVER_UNRECORDED:-|SECOND_APPROVER_UNRECORDED:agent-a|SECOND_APPROVER_UNRECORDED:agent-b',
        );
    });

    it('orders two bursts by the same reviewer by their size', () => {
        const big = Array.from({ length: 6 }, (_, i) => obs(`b${i}`, 'agent-a', 'user-georgi', 10_000_000 + i * 1000, null));
        const small = Array.from({ length: 5 }, (_, i) => obs(`s${i}`, 'agent-a', 'user-georgi', 1_000_000 + i * 1000, null));
        const report = computeReviewQuality([...big, ...small]);
        const bursts = report.signals.filter((s) => s.code === 'BULK_APPROVAL_BURST');
        expect(bursts.map((s) => s.observed)).toEqual([5, 6]);
        expect(bursts.every((s) => s.subjectId === 'user-georgi')).toBe(true);
    });
});
