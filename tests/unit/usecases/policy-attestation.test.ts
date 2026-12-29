/* eslint-disable @typescript-eslint/no-explicit-any -- test mocks. */
/**
 * Unit tests for policy attestation (Audit S4, 2026-05-22).
 *
 * `attestPolicy`, `getPolicyAttestation`, `requirePolicyAcknowledgement`,
 * `getPolicyAcknowledgementRoster` — the operational surface on top of
 * the previously-dormant `PolicyAcknowledgement` model.
 */
const policyCalls: string[] = [];

// Each gate records that it ran AND enforces, by delegating to the real one.
// The previous mocks recorded without enforcing, so a "requires admin" test
// passed on whatever else happened to throw (a missing policy fixture), and
// could not tell a widened gate from an unchanged one.
jest.mock('@/app-layer/policies/common', () => {
    const actual = jest.requireActual('@/app-layer/policies/common');
    const recorded = (name: string, fn: (ctx: unknown) => void) =>
        jest.fn((ctx: unknown) => {
            policyCalls.push(name);
            return fn(ctx);
        });
    return {
        assertCanRead: recorded('read', actual.assertCanRead),
        assertCanWrite: recorded('write', actual.assertCanWrite),
        assertCanAdmin: recorded('admin', actual.assertCanAdmin),
        assertCanAudit: recorded('audit', actual.assertCanAudit),
    };
});

const policyRepoGetById = jest.fn();
jest.mock('@/app-layer/repositories/PolicyRepository', () => ({
    PolicyRepository: { getById: policyRepoGetById },
}));

jest.mock('@/app-layer/events/audit', () => ({ logEvent: jest.fn() }));

const tenantDb: any = {
    policyAcknowledgement: {
        findUnique: jest.fn(),
        findMany: jest.fn(),
        create: jest.fn(),
    },
    policyAcknowledgementAssignment: {
        createManyAndReturn: jest.fn(),
        findMany: jest.fn(),
    },
    policyVersion: { findMany: jest.fn() },
    tenantMembership: { findMany: jest.fn() },
    notification: { create: jest.fn() },
    user: { findMany: jest.fn() },
    tenant: { findUnique: jest.fn() },
};
jest.mock('@/lib/db-context', () => {
    const actual = jest.requireActual('@/lib/db-context');
    return {
        ...actual,
        runInTenantContext: jest.fn(async (_ctx: any, cb: any) => cb(tenantDb)),
    };
});

import {
    attestPolicy,
    getPolicyAttestation,
    requirePolicyAcknowledgement,
    getPolicyAcknowledgementRoster,
} from '@/app-layer/usecases/policy-attestation';
import { makeRequestContext } from '../../helpers/make-context';

beforeEach(() => {
    policyCalls.length = 0;
    policyRepoGetById.mockReset();
    tenantDb.policyAcknowledgement.findUnique.mockReset();
    tenantDb.policyAcknowledgement.findMany.mockReset();
    tenantDb.policyAcknowledgement.create.mockReset();
    tenantDb.policyAcknowledgementAssignment.createManyAndReturn.mockReset();
    tenantDb.policyAcknowledgementAssignment.findMany.mockReset();
    tenantDb.policyVersion.findMany.mockReset().mockResolvedValue([]);
    tenantDb.tenantMembership.findMany.mockReset();
    tenantDb.notification.create.mockReset().mockResolvedValue({ id: 'n1' });
    tenantDb.user.findMany.mockReset();
    tenantDb.tenant.findUnique.mockReset().mockResolvedValue({ slug: 'looked-up' });
});

const ctx = makeRequestContext('EDITOR');

describe('attestPolicy', () => {
    it('rejects attestation of a non-PUBLISHED policy', async () => {
        policyRepoGetById.mockResolvedValueOnce({
            id: 'p1',
            status: 'DRAFT',
            currentVersionId: 'v1',
        });
        await expect(attestPolicy(ctx, 'p1')).rejects.toThrow(
            /Only PUBLISHED policies/,
        );
    });

    it('rejects attestation when policy has no currentVersionId', async () => {
        policyRepoGetById.mockResolvedValueOnce({
            id: 'p1',
            status: 'PUBLISHED',
            currentVersionId: null,
        });
        await expect(attestPolicy(ctx, 'p1')).rejects.toThrow(
            /no currentVersionId/i,
        );
    });

    it('throws notFound when the policy is missing', async () => {
        policyRepoGetById.mockResolvedValueOnce(null);
        await expect(attestPolicy(ctx, 'missing')).rejects.toThrow(/not found/i);
    });

    it('creates a row on first attestation (created: true)', async () => {
        policyRepoGetById.mockResolvedValueOnce({
            id: 'p1',
            status: 'PUBLISHED',
            currentVersionId: 'v1',
        });
        tenantDb.policyAcknowledgement.findUnique.mockResolvedValueOnce(null);
        tenantDb.policyAcknowledgement.create.mockResolvedValueOnce({
            id: 'ack-1',
            policyVersionId: 'v1',
            userId: 'user-1',
            acknowledgedAt: new Date('2026-05-24'),
        });
        const out = await attestPolicy(ctx, 'p1');
        expect(out.created).toBe(true);
        expect(out.acknowledgementId).toBe('ack-1');
        expect(tenantDb.policyAcknowledgement.create).toHaveBeenCalledWith({
            data: { policyVersionId: 'v1', userId: 'user-1' },
        });
    });

    it('returns existing row idempotently (created: false) when user already attested', async () => {
        policyRepoGetById.mockResolvedValueOnce({
            id: 'p1',
            status: 'PUBLISHED',
            currentVersionId: 'v1',
        });
        const ackedAt = new Date('2026-04-01');
        tenantDb.policyAcknowledgement.findUnique.mockResolvedValueOnce({
            id: 'ack-existing',
            policyVersionId: 'v1',
            userId: 'user-1',
            acknowledgedAt: ackedAt,
        });
        const out = await attestPolicy(ctx, 'p1');
        expect(out.created).toBe(false);
        expect(out.acknowledgementId).toBe('ack-existing');
        expect(out.acknowledgedAt).toBe(ackedAt);
        expect(tenantDb.policyAcknowledgement.create).not.toHaveBeenCalled();
    });

    it('gates on canRead (not admin) — any tenant member can attest', async () => {
        policyRepoGetById.mockResolvedValueOnce({
            id: 'p1',
            status: 'PUBLISHED',
            currentVersionId: 'v1',
        });
        tenantDb.policyAcknowledgement.findUnique.mockResolvedValueOnce(null);
        tenantDb.policyAcknowledgement.create.mockResolvedValueOnce({
            id: 'ack-1',
            policyVersionId: 'v1',
            userId: 'user-1',
            acknowledgedAt: new Date(),
        });
        await attestPolicy(makeRequestContext('READER'), 'p1');
        expect(policyCalls).toEqual(['read']);
    });
});

describe('getPolicyAttestation', () => {
    it('returns null when policy has no currentVersionId', async () => {
        policyRepoGetById.mockResolvedValueOnce({
            id: 'p1',
            status: 'DRAFT',
            currentVersionId: null,
        });
        const out = await getPolicyAttestation(ctx, 'p1');
        expect(out).toBeNull();
    });

    it('looks up by (currentVersionId, callerUserId) by default', async () => {
        policyRepoGetById.mockResolvedValueOnce({
            id: 'p1',
            status: 'PUBLISHED',
            currentVersionId: 'v1',
        });
        tenantDb.policyAcknowledgement.findUnique.mockResolvedValueOnce({
            id: 'ack-1',
            policyVersionId: 'v1',
            userId: 'user-1',
        });
        const out = await getPolicyAttestation(ctx, 'p1');
        expect(out?.userId).toBe('user-1');
        expect(tenantDb.policyAcknowledgement.findUnique).toHaveBeenCalledWith({
            where: {
                policyVersionId_userId: {
                    policyVersionId: 'v1',
                    userId: 'user-1',
                },
            },
        });
    });

    it('requires admin to look up another user\'s attestation', async () => {
        // ctx = EDITOR; trying to look up another userId.
        await expect(
            getPolicyAttestation(makeRequestContext('EDITOR'), 'p1', 'other-user'),
        ).rejects.toThrow();
    });

    it('admin can look up another user\'s attestation', async () => {
        policyRepoGetById.mockResolvedValueOnce({
            id: 'p1',
            status: 'PUBLISHED',
            currentVersionId: 'v1',
        });
        tenantDb.policyAcknowledgement.findUnique.mockResolvedValueOnce(null);
        const out = await getPolicyAttestation(
            makeRequestContext('ADMIN'),
            'p1',
            'other-user',
        );
        expect(out).toBeNull();
        expect(policyCalls).toEqual(['read', 'admin']);
    });
});

describe('requirePolicyAcknowledgement (campaign)', () => {
    it('requires admin', async () => {
        await expect(
            requirePolicyAcknowledgement(makeRequestContext('EDITOR'), 'p1', { audience: { type: 'all' } }),
        ).rejects.toThrow(/administrative/);
    });

    it('stays admin-only: an AUDITOR, who may read the roster, may not request (#4128)', async () => {
        await expect(
            requirePolicyAcknowledgement(makeRequestContext('AUDITOR'), 'p1', { audience: { type: 'all' } }),
        ).rejects.toThrow(/administrative/);
        expect(policyRepoGetById).not.toHaveBeenCalled();
    });

    it('links each notification to the policy inside the workspace, not a bare /policies path (#4128)', async () => {
        policyRepoGetById.mockResolvedValueOnce({ id: 'p1', status: 'PUBLISHED', currentVersionId: 'v1', title: 'P' });
        tenantDb.tenantMembership.findMany.mockResolvedValueOnce([{ userId: 'u1' }]);
        tenantDb.policyAcknowledgementAssignment.createManyAndReturn.mockResolvedValueOnce([{ userId: 'u1' }]);
        await requirePolicyAcknowledgement(makeRequestContext('ADMIN'), 'p1', { audience: { type: 'all' } });
        const data = tenantDb.notification.create.mock.calls[0][0].data;
        expect(data.linkUrl).toBe('/t/acme/policies/p1');
        // The context carried the slug, so nothing was looked up.
        expect(tenantDb.tenant.findUnique).not.toHaveBeenCalled();
    });

    it('looks the slug up when the context carries none', async () => {
        policyRepoGetById.mockResolvedValueOnce({ id: 'p1', status: 'PUBLISHED', currentVersionId: 'v1', title: 'P' });
        tenantDb.tenantMembership.findMany.mockResolvedValueOnce([{ userId: 'u1' }]);
        tenantDb.policyAcknowledgementAssignment.createManyAndReturn.mockResolvedValueOnce([{ userId: 'u1' }]);
        await requirePolicyAcknowledgement(makeRequestContext('ADMIN', { tenantSlug: undefined }), 'p1', {
            audience: { type: 'all' },
        });
        expect(tenantDb.notification.create.mock.calls[0][0].data.linkUrl).toBe('/t/looked-up/policies/p1');
    });

    it('refuses a non-PUBLISHED policy', async () => {
        policyRepoGetById.mockResolvedValueOnce({ id: 'p1', status: 'DRAFT', currentVersionId: 'v1', title: 'P' });
        await expect(
            requirePolicyAcknowledgement(makeRequestContext('ADMIN'), 'p1', { audience: { type: 'all' } }),
        ).rejects.toThrow(/Only PUBLISHED/);
    });

    it('throws when the audience resolves to zero members', async () => {
        policyRepoGetById.mockResolvedValueOnce({ id: 'p1', status: 'PUBLISHED', currentVersionId: 'v1', title: 'P' });
        tenantDb.tenantMembership.findMany.mockResolvedValueOnce([]);
        await expect(
            requirePolicyAcknowledgement(makeRequestContext('ADMIN'), 'p1', { audience: { type: 'all' } }),
        ).rejects.toThrow(/zero active members/);
    });

    it('assigns the resolved audience, dedupes, and notifies each', async () => {
        policyRepoGetById.mockResolvedValueOnce({ id: 'p1', status: 'PUBLISHED', currentVersionId: 'v1', title: 'Acceptable Use' });
        tenantDb.tenantMembership.findMany.mockResolvedValueOnce([{ userId: 'u1' }, { userId: 'u2' }]);
        tenantDb.policyAcknowledgementAssignment.createManyAndReturn.mockResolvedValueOnce([{ userId: 'u1' }, { userId: 'u2' }]);
        const out = await requirePolicyAcknowledgement(makeRequestContext('ADMIN'), 'p1', { audience: { type: 'all' } });
        expect(out).toEqual({ policyVersionId: 'v1', assignedCount: 2 });
        const createManyArg = tenantDb.policyAcknowledgementAssignment.createManyAndReturn.mock.calls[0][0];
        expect(createManyArg.skipDuplicates).toBe(true);
        expect(createManyArg.data).toHaveLength(2);
        expect(createManyArg.data[0]).toMatchObject({ policyVersionId: 'v1', assignedById: 'user-1' });
        expect(tenantDb.notification.create).toHaveBeenCalledTimes(2);
    });

    it('notifies only the people it newly assigned', async () => {
        // u1 already holds an assignment on v1 (an earlier request, or a publish
        // that carried the campaign forward) and was told then.
        policyRepoGetById.mockResolvedValueOnce({ id: 'p1', status: 'PUBLISHED', currentVersionId: 'v1', title: 'P' });
        tenantDb.tenantMembership.findMany.mockResolvedValueOnce([{ userId: 'u1' }, { userId: 'u2' }]);
        tenantDb.policyAcknowledgementAssignment.createManyAndReturn.mockResolvedValueOnce([{ userId: 'u2' }]);
        const out = await requirePolicyAcknowledgement(makeRequestContext('ADMIN'), 'p1', { audience: { type: 'all' } });
        expect(out.assignedCount).toBe(2);
        expect(tenantDb.notification.create).toHaveBeenCalledTimes(1);
        expect(tenantDb.notification.create.mock.calls[0][0].data.userId).toBe('u2');
    });

    it('scopes a role audience to that role', async () => {
        policyRepoGetById.mockResolvedValueOnce({ id: 'p1', status: 'PUBLISHED', currentVersionId: 'v1', title: 'P' });
        tenantDb.tenantMembership.findMany.mockResolvedValueOnce([{ userId: 'u1' }]);
        tenantDb.policyAcknowledgementAssignment.createManyAndReturn.mockResolvedValueOnce([{ userId: 'u1' }]);
        await requirePolicyAcknowledgement(makeRequestContext('ADMIN'), 'p1', { audience: { type: 'role', role: 'EDITOR' as any } });
        const where = tenantDb.tenantMembership.findMany.mock.calls[0][0].where;
        expect(where.role).toEqual({ equals: 'EDITOR', notIn: ['EXTERNAL_AUDITOR', 'CLIENT', 'PROJECT_GUEST'] });
        expect(where.status).toBe('ACTIVE');
    });
});

describe('getPolicyAcknowledgementRoster', () => {
    // Owner decision (#4128): OWNER, ADMIN and AUDITOR may READ the roster and
    // its attestation log — acknowledgement evidence is what an auditor asks
    // for. It was `assertCanAdmin`, which refused the AUDITOR.
    it.each(['EDITOR', 'READER', 'AI_ADMIN'])('refuses %s', async (role) => {
        await expect(getPolicyAcknowledgementRoster(makeRequestContext(role), 'p1')).rejects.toThrow(
            /permission to perform audit actions/,
        );
        expect(policyRepoGetById).not.toHaveBeenCalled();
    });

    it.each(['OWNER', 'ADMIN', 'AUDITOR'])('lets %s read it', async (role) => {
        policyRepoGetById.mockResolvedValueOnce({ id: 'p1', status: 'PUBLISHED', currentVersionId: 'v1', title: 'P' });
        tenantDb.policyAcknowledgementAssignment.findMany.mockResolvedValueOnce([{ userId: 'u1' }]);
        tenantDb.policyAcknowledgement.findMany.mockResolvedValueOnce([{ userId: 'u1', acknowledgedAt: new Date('2026-06-01') }]);
        tenantDb.user.findMany.mockResolvedValueOnce([{ id: 'u1', name: 'One', email: 'one@x.com' }]);

        const roster = await getPolicyAcknowledgementRoster(makeRequestContext(role), 'p1');

        expect(policyCalls).toEqual(['audit', 'read']);
        expect(roster.acknowledgedCount).toBe(1);
        expect(roster.attestations.map((a) => a.userId)).toEqual(['u1']);
    });

    it('computes % complete from assignments vs acknowledgements', async () => {
        policyRepoGetById.mockResolvedValueOnce({ id: 'p1', status: 'PUBLISHED', currentVersionId: 'v1', title: 'P' });
        // u1 + u2 assigned; only u1 acknowledged → 50% complete.
        tenantDb.policyAcknowledgementAssignment.findMany.mockResolvedValueOnce([{ userId: 'u1' }, { userId: 'u2' }]);
        tenantDb.policyAcknowledgement.findMany.mockResolvedValueOnce([{ userId: 'u1', acknowledgedAt: new Date('2026-06-01') }]);
        tenantDb.user.findMany.mockResolvedValueOnce([
            { id: 'u1', name: 'One', email: 'one@x.com' },
            { id: 'u2', name: 'Two', email: 'two@x.com' },
        ]);
        const roster = await getPolicyAcknowledgementRoster(makeRequestContext('ADMIN'), 'p1');
        expect(roster.assignedCount).toBe(2);
        expect(roster.acknowledgedCount).toBe(1);
        expect(roster.pctComplete).toBe(50);
        // Outstanding (u2) sorts before acknowledged (u1).
        expect(roster.entries[0].userId).toBe('u2');
        expect(roster.entries[0].acknowledgedAt).toBeNull();
        expect(roster.entries.find((e) => e.userId === 'u1')?.acknowledgedAt).not.toBeNull();
    });

    it('returns an empty roster when the policy has no current version', async () => {
        policyRepoGetById.mockResolvedValueOnce({ id: 'p1', status: 'DRAFT', currentVersionId: null, title: 'P' });
        const roster = await getPolicyAcknowledgementRoster(makeRequestContext('ADMIN'), 'p1');
        expect(roster).toEqual({ policyVersionId: null, assignedCount: 0, acknowledgedCount: 0, pctComplete: 0, entries: [], attestations: [] });
    });

    it('marks a stale (superseded-version) ack as non-compliant, not acknowledged', async () => {
        policyRepoGetById.mockResolvedValueOnce({ id: 'p1', status: 'PUBLISHED', currentVersionId: 'v2', title: 'P' });
        // u1 assigned to current v2; has NOT acked v2 but DID ack the prior v1.
        tenantDb.policyVersion.findMany.mockResolvedValueOnce([{ id: 'v1' }, { id: 'v2' }]);
        tenantDb.policyAcknowledgementAssignment.findMany.mockResolvedValueOnce([{ userId: 'u1', assignedById: 'admin', assignedAt: new Date('2026-06-01') }]);
        tenantDb.policyAcknowledgement.findMany
            .mockResolvedValueOnce([]) // current version (v2) acks — none
            .mockResolvedValueOnce([{ userId: 'u1', acknowledgedAt: new Date('2026-05-01') }]); // prior (v1) acks
        tenantDb.user.findMany.mockResolvedValueOnce([{ id: 'u1', name: 'One', email: 'one@x.com' }]);

        const roster = await getPolicyAcknowledgementRoster(makeRequestContext('ADMIN'), 'p1');
        // Stale ack does NOT count toward completion.
        expect(roster.acknowledgedCount).toBe(0);
        expect(roster.pctComplete).toBe(0);
        const entry = roster.entries.find((e) => e.userId === 'u1');
        expect(entry?.status).toBe('ACKNOWLEDGED_SUPERSEDED');
        expect(entry?.acknowledgedAt).toBeNull();
        expect(entry?.supersededAckAt).not.toBeNull();
        expect(entry?.assignedByName).toBe(null); // 'admin' not in the user lookup here
    });
});

describe('an acknowledgement is a person’s statement', () => {
    it.each([
        ['an API key', { apiKeyId: 'key-1' }],
        ['an agent', { agentId: 'agent-1' }],
    ])('refuses %s acknowledging a policy in the person’s name', async (_l, extra) => {
        await expect(attestPolicy(makeRequestContext('EDITOR', extra), 'p1')).rejects.toMatchObject({
            status: 403,
            details: { reason: 'NOT_A_PERSON' },
        });
    });
});

describe('a missing policy or version', () => {
    it('getPolicyAttestation answers 404 for a policy the workspace does not hold', async () => {
        policyRepoGetById.mockResolvedValueOnce(null);
        await expect(getPolicyAttestation(ctx, 'p-x')).rejects.toMatchObject({ status: 404 });
        expect(tenantDb.policyAcknowledgement.findUnique).not.toHaveBeenCalled();
    });

    it('requirePolicyAcknowledgement answers 404 for a policy the workspace does not hold', async () => {
        policyRepoGetById.mockResolvedValueOnce(null);
        await expect(
            requirePolicyAcknowledgement(makeRequestContext('ADMIN'), 'p-x', { audience: { type: 'all' } }),
        ).rejects.toMatchObject({ status: 404 });
        expect(tenantDb.tenantMembership.findMany).not.toHaveBeenCalled();
    });

    it('requirePolicyAcknowledgement refuses a PUBLISHED policy with no current version', async () => {
        policyRepoGetById.mockResolvedValueOnce({ id: 'p1', status: 'PUBLISHED', currentVersionId: null, title: 'P' });
        await expect(
            requirePolicyAcknowledgement(makeRequestContext('ADMIN'), 'p1', { audience: { type: 'all' } }),
        ).rejects.toThrow(/no currentVersionId/);
        expect(tenantDb.tenantMembership.findMany).not.toHaveBeenCalled();
    });

    it('the roster answers 404 for a policy the workspace does not hold', async () => {
        policyRepoGetById.mockResolvedValueOnce(null);
        await expect(getPolicyAcknowledgementRoster(makeRequestContext('ADMIN'), 'p-x')).rejects.toMatchObject({
            status: 404,
        });
        expect(tenantDb.policyVersion.findMany).not.toHaveBeenCalled();
    });
});

describe('requirePolicyAcknowledgement audiences and notifications', () => {
    it('a named list is read only among active members, each named once', async () => {
        policyRepoGetById.mockResolvedValueOnce({ id: 'p1', status: 'PUBLISHED', currentVersionId: 'v1', title: 'P' });
        // Two memberships of one person collapse to one assignee.
        tenantDb.tenantMembership.findMany.mockResolvedValueOnce([{ userId: 'u1' }, { userId: 'u1' }]);
        tenantDb.policyAcknowledgementAssignment.createManyAndReturn.mockResolvedValueOnce([{ userId: 'u1' }]);

        const out = await requirePolicyAcknowledgement(makeRequestContext('ADMIN'), 'p1', {
            audience: { type: 'users', userIds: ['u1', 'stale-id'] },
        });

        expect(out).toEqual({ policyVersionId: 'v1', assignedCount: 1 });
        const where = tenantDb.tenantMembership.findMany.mock.calls[0][0].where;
        // No role is asked for; the roles that cannot open a policy are left out.
        expect(where).toEqual({
            tenantId: 'tenant-1',
            status: 'ACTIVE',
            role: { notIn: ['EXTERNAL_AUDITOR', 'CLIENT', 'PROJECT_GUEST'] },
            userId: { in: ['u1', 'stale-id'] },
        });
        expect(tenantDb.policyAcknowledgementAssignment.createManyAndReturn.mock.calls[0][0].data).toHaveLength(1);
    });

    it('a notification that cannot be written does not fail the assignment', async () => {
        policyRepoGetById.mockResolvedValueOnce({ id: 'p1', status: 'PUBLISHED', currentVersionId: 'v1', title: 'P' });
        tenantDb.tenantMembership.findMany.mockResolvedValueOnce([{ userId: 'u1' }, { userId: 'u2' }]);
        tenantDb.policyAcknowledgementAssignment.createManyAndReturn.mockResolvedValueOnce([{ userId: 'u1' }, { userId: 'u2' }]);
        tenantDb.notification.create
            .mockRejectedValueOnce(new Error('Unique constraint failed on dedupeKey'))
            .mockResolvedValueOnce({ id: 'n2' });

        const out = await requirePolicyAcknowledgement(makeRequestContext('ADMIN'), 'p1', { audience: { type: 'all' } });

        expect(out.assignedCount).toBe(2);
        // The second person is still told.
        expect(tenantDb.notification.create).toHaveBeenCalledTimes(2);
        expect(tenantDb.notification.create.mock.calls[1][0].data).toMatchObject({
            userId: 'u2',
            dedupeKey: 'POLICY_ACK_REQUIRED:v1:u2',
        });
    });
});

describe('getPolicyAcknowledgementRoster, the whole population', () => {
    const at = (day: number) => new Date(Date.UTC(2026, 5, day));

    it('reads every assignment and acknowledgement, a thousand at a time, after the last person read', async () => {
        policyRepoGetById.mockResolvedValueOnce({ id: 'p1', status: 'PUBLISHED', currentVersionId: 'v1', title: 'P' });
        const ids = Array.from({ length: 1001 }, (_, i) => `u${String(i).padStart(4, '0')}`);
        tenantDb.policyAcknowledgementAssignment.findMany
            .mockResolvedValueOnce(ids.slice(0, 1000).map((userId) => ({ userId, assignedById: 'admin', assignedAt: at(1) })))
            .mockResolvedValueOnce(ids.slice(1000).map((userId) => ({ userId, assignedById: 'admin', assignedAt: at(1) })));
        tenantDb.policyAcknowledgement.findMany
            .mockResolvedValueOnce(ids.slice(0, 1000).map((userId) => ({ userId, acknowledgedAt: at(2) })))
            .mockResolvedValueOnce([]);
        tenantDb.user.findMany.mockResolvedValueOnce([]);

        const roster = await getPolicyAcknowledgementRoster(makeRequestContext('ADMIN'), 'p1');

        expect(roster.assignedCount).toBe(1001);
        expect(roster.acknowledgedCount).toBe(1000);
        // 1000 of 1001, rounded.
        expect(roster.pctComplete).toBe(100);
        const assignmentCalls = tenantDb.policyAcknowledgementAssignment.findMany.mock.calls;
        expect(assignmentCalls).toHaveLength(2);
        expect(assignmentCalls[0][0].where).toEqual({ policyVersionId: 'v1' });
        expect(assignmentCalls[1][0].where).toEqual({ policyVersionId: 'v1', userId: { gt: 'u0999' } });
        expect(assignmentCalls[1][0].take).toBe(1000);
        const ackCalls = tenantDb.policyAcknowledgement.findMany.mock.calls;
        expect(ackCalls[1][0].where).toEqual({ policyVersionId: 'v1', userId: { gt: 'u0999' } });
        // The one outstanding person sorts first.
        expect(roster.entries[0]).toMatchObject({ userId: 'u1000', status: 'OUTSTANDING', name: null, email: null });
    });

    it('names voluntary acknowledgers and assigners, and lists attestations newest first', async () => {
        policyRepoGetById.mockResolvedValueOnce({ id: 'p1', status: 'PUBLISHED', currentVersionId: 'v1', title: 'P' });
        tenantDb.policyAcknowledgementAssignment.findMany.mockResolvedValueOnce([
            { userId: 'u-req', assignedById: 'u-admin', assignedAt: at(1) },
        ]);
        tenantDb.policyAcknowledgement.findMany.mockResolvedValueOnce([
            { userId: 'u-req', acknowledgedAt: at(3) },
            // Not asked, acknowledged anyway, and not known to the user table.
            { userId: 'u-vol', acknowledgedAt: at(5) },
        ]);
        tenantDb.user.findMany.mockResolvedValueOnce([
            { id: 'u-req', name: 'Required', email: 'req@example.test' },
            { id: 'u-admin', name: 'Admin', email: 'admin@example.test' },
        ]);

        const roster = await getPolicyAcknowledgementRoster(makeRequestContext('AUDITOR'), 'p1');

        // The assigners are looked up beside the people on the roster.
        expect(tenantDb.user.findMany.mock.calls[0][0].where.id.in.sort()).toEqual(['u-admin', 'u-req', 'u-vol']);
        expect(roster).toMatchObject({ assignedCount: 1, acknowledgedCount: 1, pctComplete: 100 });
        expect(roster.entries).toEqual([
            // Neither is outstanding, so they sort by address; no address sorts first.
            {
                userId: 'u-vol',
                name: null,
                email: null,
                required: false,
                acknowledgedAt: at(5),
                status: 'ACKNOWLEDGED',
                supersededAckAt: null,
                assignedById: null,
                assignedByName: null,
                assignedAt: null,
            },
            {
                userId: 'u-req',
                name: 'Required',
                email: 'req@example.test',
                required: true,
                acknowledgedAt: at(3),
                status: 'ACKNOWLEDGED',
                supersededAckAt: null,
                assignedById: 'u-admin',
                assignedByName: 'Admin',
                assignedAt: at(1),
            },
        ]);
        expect(roster.attestations).toEqual([
            { userId: 'u-vol', name: null, email: null, acknowledgedAt: at(5) },
            { userId: 'u-req', name: 'Required', email: 'req@example.test', acknowledgedAt: at(3) },
        ]);
    });

    it('with nobody assigned and nobody acknowledged, the roster is empty and reads no person', async () => {
        policyRepoGetById.mockResolvedValueOnce({ id: 'p1', status: 'PUBLISHED', currentVersionId: 'v1', title: 'P' });
        tenantDb.policyAcknowledgementAssignment.findMany.mockResolvedValueOnce([]);
        tenantDb.policyAcknowledgement.findMany.mockResolvedValueOnce([]);

        const roster = await getPolicyAcknowledgementRoster(makeRequestContext('ADMIN'), 'p1');

        expect(roster).toEqual({
            policyVersionId: 'v1',
            assignedCount: 0,
            acknowledgedCount: 0,
            pctComplete: 0,
            entries: [],
            attestations: [],
        });
        expect(tenantDb.user.findMany).not.toHaveBeenCalled();
    });

    it('asks earlier versions only about the people still outstanding, and keeps each one\'s latest', async () => {
        policyRepoGetById.mockResolvedValueOnce({ id: 'p1', status: 'PUBLISHED', currentVersionId: 'v3', title: 'P' });
        tenantDb.policyVersion.findMany.mockResolvedValueOnce([{ id: 'v1' }, { id: 'v2' }, { id: 'v3' }]);
        tenantDb.policyAcknowledgementAssignment.findMany.mockResolvedValueOnce([
            { userId: 'u-done', assignedById: 'admin', assignedAt: at(1) },
            { userId: 'u-stale', assignedById: 'admin', assignedAt: at(1) },
            { userId: 'u-never', assignedById: 'admin', assignedAt: at(1) },
        ]);
        tenantDb.policyAcknowledgement.findMany
            .mockResolvedValueOnce([{ userId: 'u-done', acknowledgedAt: at(9) }])
            .mockResolvedValueOnce([
                { userId: 'u-stale', acknowledgedAt: at(4) },
                // An older row for the same person must not replace the newer.
                { userId: 'u-stale', acknowledgedAt: at(2) },
            ]);
        tenantDb.user.findMany.mockResolvedValueOnce([
            { id: 'u-done', name: 'Done', email: 'c@example.test' },
            { id: 'u-stale', name: 'Stale', email: 'b@example.test' },
            { id: 'u-never', name: 'Never', email: 'a@example.test' },
        ]);

        const roster = await getPolicyAcknowledgementRoster(makeRequestContext('ADMIN'), 'p1');

        const priorRead = tenantDb.policyAcknowledgement.findMany.mock.calls[1][0];
        expect(priorRead.where).toEqual({ policyVersionId: { in: ['v1', 'v2'] }, userId: { in: ['u-stale', 'u-never'] } });
        expect(priorRead.take).toBe(2);
        expect(roster.entries.map((e) => [e.userId, e.status, e.supersededAckAt])).toEqual([
            // Outstanding first, each group by address.
            ['u-never', 'OUTSTANDING', null],
            ['u-stale', 'ACKNOWLEDGED_SUPERSEDED', at(4)],
            ['u-done', 'ACKNOWLEDGED', null],
        ]);
        expect(roster.pctComplete).toBe(33);
    });

    it('does not ask earlier versions when everyone asked has acknowledged', async () => {
        policyRepoGetById.mockResolvedValueOnce({ id: 'p1', status: 'PUBLISHED', currentVersionId: 'v2', title: 'P' });
        tenantDb.policyVersion.findMany.mockResolvedValueOnce([{ id: 'v1' }, { id: 'v2' }]);
        tenantDb.policyAcknowledgementAssignment.findMany.mockResolvedValueOnce([
            { userId: 'u1', assignedById: 'admin', assignedAt: at(1) },
        ]);
        tenantDb.policyAcknowledgement.findMany.mockResolvedValueOnce([{ userId: 'u1', acknowledgedAt: at(2) }]);
        tenantDb.user.findMany.mockResolvedValueOnce([]);

        await getPolicyAcknowledgementRoster(makeRequestContext('ADMIN'), 'p1');

        expect(tenantDb.policyAcknowledgement.findMany).toHaveBeenCalledTimes(1);
    });
});
