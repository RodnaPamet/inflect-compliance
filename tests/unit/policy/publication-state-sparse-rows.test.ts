/**
 * The policy publication rules read rows the API may return sparsely: absent
 * version or approval lists, a published pointer to a version not in the list,
 * approvals with missing or unreadable times, and approvals naming no version.
 * Each must resolve to "nothing to act on" rather than a wrong target.
 */
import {
    isApprovalDecidable,
    isRevisionOfLiveVersion,
    liveVersion,
    publishableVersionId,
    type PublicationPolicy,
} from '@/lib/policy/publication-state';

const v1 = { id: 'v1', versionNumber: 1 };
const v2 = { id: 'v2', versionNumber: 2 };

describe('liveVersion with a sparse row', () => {
    it('is null when the policy carries no version list at all', () => {
        expect(liveVersion({ status: 'PUBLISHED', currentVersionId: 'v1', versions: null })).toBeNull();
        expect(liveVersion({ status: 'PUBLISHED', currentVersionId: 'v1' })).toBeNull();
    });

    it('is null when the published pointer names a version not in the list', () => {
        expect(liveVersion({ status: 'PUBLISHED', currentVersionId: 'v9', versions: [v1, v2] })).toBeNull();
    });
});

describe('isRevisionOfLiveVersion with a sparse row', () => {
    const published: PublicationPolicy = { status: 'PUBLISHED', currentVersionId: 'v1', versions: [v1, v2] };

    it('is false for no version id', () => {
        expect(isRevisionOfLiveVersion(published, null)).toBe(false);
        expect(isRevisionOfLiveVersion(published, '')).toBe(false);
    });

    it('is false when the policy lists no versions, so the candidate cannot be found', () => {
        expect(isRevisionOfLiveVersion({ status: 'PUBLISHED', currentVersionId: 'v1' }, 'v2')).toBe(false);
    });
});

describe('publishableVersionId with a sparse row', () => {
    it('APPROVED with no approval list publishes nothing', () => {
        expect(publishableVersionId({ status: 'APPROVED', versions: [v1] })).toBeNull();
    });

    it('APPROVED: an approval naming no version publishes nothing', () => {
        expect(
            publishableVersionId({
                status: 'APPROVED',
                approvals: [{ status: 'APPROVED', policyVersionId: null, decidedAt: '2026-01-02T00:00:00Z' }],
            }),
        ).toBeNull();
    });

    it('APPROVED: an undecided or unreadable time counts as the oldest, so a dated decision wins', () => {
        expect(
            publishableVersionId({
                status: 'APPROVED',
                approvals: [
                    { status: 'APPROVED', policyVersionId: 'v1', decidedAt: 'not a date' },
                    { status: 'APPROVED', policyVersionId: 'v2', decidedAt: '2026-01-02T00:00:00Z' },
                    { status: 'APPROVED', policyVersionId: 'v1', decidedAt: null },
                ],
            }),
        ).toBe('v2');
    });

    it('PUBLISHED: falls back to the decision time when an approval has no request time', () => {
        const p: PublicationPolicy = {
            status: 'PUBLISHED',
            currentVersionId: 'v1',
            versions: [v1, v2],
            approvals: [
                { status: 'REJECTED', policyVersionId: 'v2', decidedAt: '2026-01-01T00:00:00Z' },
                { status: 'APPROVED', policyVersionId: 'v2', decidedAt: '2026-01-03T00:00:00Z' },
            ],
        };
        expect(publishableVersionId(p)).toBe('v2');
    });

    it('PUBLISHED with no approvals publishes nothing', () => {
        expect(publishableVersionId({ status: 'PUBLISHED', currentVersionId: 'v1', versions: [v1, v2] })).toBeNull();
    });

    it('PUBLISHED: the latest approval approving the live version itself is no revision to publish', () => {
        expect(
            publishableVersionId({
                status: 'PUBLISHED',
                currentVersionId: 'v2',
                versions: [v1, v2],
                approvals: [{ status: 'APPROVED', policyVersionId: 'v2', createdAt: '2026-01-02T00:00:00Z' }],
            }),
        ).toBeNull();
    });
});

describe('isApprovalDecidable with a sparse row', () => {
    it('a PENDING row on a PUBLISHED policy naming no version is stale', () => {
        expect(
            isApprovalDecidable({ status: 'PUBLISHED', currentVersionId: 'v1', versions: [v1, v2] }, { status: 'PENDING' }),
        ).toBe(false);
    });
});
