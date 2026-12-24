/**
 * The principal side of agent authority: what happens when the human a
 * credential speaks for no longer resolves, and the one audit row that says so.
 *
 * `resolveAgentAuthority` refuses a credential whose principal the shared
 * resolver rejects, and names WHY in the vocabulary an operator acts on: the
 * person left, was switched off, was removed, or the tenant itself is gone. A
 * resolver failure that is not a product refusal (a dropped connection, a bug)
 * must NOT be dressed up as a principal refusal — it propagates, so the outage
 * is seen as an outage. `auditPrincipalUnresolved` writes the refusal row with
 * the surface it happened on, or says plainly that none was known, and never
 * lets a failed audit write turn the 403 into a 500.
 */

const mockResolve = jest.fn();
const mockMembership = jest.fn();
const mockAppend = jest.fn();
const mockWarn = jest.fn();

jest.mock('@/lib/tenant-context', () => ({
    ...jest.requireActual('@/lib/tenant-context'),
    resolveTenantContext: (...args: unknown[]) => mockResolve(...args),
}));
jest.mock('@/lib/prisma', () => {
    const client = {
        tenantMembership: { findUnique: (...a: unknown[]) => mockMembership(...a) },
    };
    return { __esModule: true, default: client, prisma: client };
});
jest.mock('@/lib/audit', () => {
    const { strictMock } = jest.requireActual('../../helpers/strict-mock');
    return strictMock('@/lib/audit', jest.requireActual('@/lib/audit'), {
        appendAuditEntry: (entry: unknown) => mockAppend(entry),
    });
});
jest.mock('@/lib/observability/logger', () => ({
    logger: { warn: (...a: unknown[]) => mockWarn(...a) },
}));

import {
    auditPrincipalUnresolved,
    intersectPermissionSets,
    PrincipalUnresolvedError,
    resolveAgentAuthority,
} from '@/lib/agentic/agent-authority';
import { NotFoundError } from '@/lib/errors/types';
import { getPermissionsForRole, type PermissionSet } from '@/lib/permissions';
import { computePermissions } from '@/lib/tenant-context';
import { makeRequestContext } from '../../helpers/make-context';

const keyCtx = makeRequestContext('EDITOR', {
    userId: 'principal-1',
    tenantId: 'tenant-1',
    apiKeyId: 'key-1',
    agentId: 'agent-1',
});

beforeEach(() => {
    mockResolve.mockReset();
    mockMembership.mockReset();
    mockAppend.mockReset();
    mockWarn.mockReset();
});

describe('intersectPermissionSets — the first side missing a domain', () => {
    it('denies a domain the FIRST set does not mention, whatever the second grants', () => {
        const partial = { controls: { view: true } } as unknown as PermissionSet;
        const owner = getPermissionsForRole('OWNER');
        const out = intersectPermissionSets(partial, owner);
        expect(out.risks.view).toBe(false);
        expect(out.controls.view).toBe(true);
        expect(out.controls.create).toBe(false);
    });
});

describe('resolveAgentAuthority — a principal that resolves', () => {
    it('narrows to the principal on every axis and keeps the principal view unnarrowed', async () => {
        mockResolve.mockResolvedValue({
            role: 'READER',
            appPermissions: getPermissionsForRole('READER'),
            permissions: computePermissions('READER'),
        });

        const { ctx, principal } = await resolveAgentAuthority(keyCtx);

        expect(mockResolve).toHaveBeenCalledWith({ tenantId: 'tenant-1' }, 'principal-1');
        expect(ctx.role).toBe('READER');
        expect(ctx.permissions.canWrite).toBe(false);
        expect(ctx.appPermissions.risks.create).toBe(false);
        // The rest of the key's context rides through untouched.
        expect(ctx.apiKeyId).toBe('key-1');
        expect(ctx.agentId).toBe('agent-1');
        expect(principal).toEqual({
            userId: 'principal-1',
            role: 'READER',
            appPermissions: getPermissionsForRole('READER'),
            permissions: computePermissions('READER'),
        });
    });
});

describe('resolveAgentAuthority — a principal that does not resolve', () => {
    async function refusalFor(membership: unknown): Promise<PrincipalUnresolvedError> {
        mockResolve.mockRejectedValue(new NotFoundError('not a member'));
        if (membership instanceof Error) mockMembership.mockRejectedValue(membership);
        else mockMembership.mockResolvedValue(membership);
        const err = await resolveAgentAuthority(keyCtx).catch((e: unknown) => e);
        expect(err).toBeInstanceOf(PrincipalUnresolvedError);
        return err as PrincipalUnresolvedError;
    }

    it('names a person with no membership row as not a member', async () => {
        const err = await refusalFor(null);
        expect(err.reason).toBe('principal_not_a_member');
        expect(err.name).toBe('PrincipalUnresolvedError');
        expect(err.message).toBe('Agent principal could not be resolved: principal_not_a_member');
        expect(mockMembership).toHaveBeenCalledWith({
            where: { tenantId_userId: { tenantId: 'tenant-1', userId: 'principal-1' } },
            select: { status: true },
        });
    });

    it('names a switched-off membership as deactivated', async () => {
        expect((await refusalFor({ status: 'DEACTIVATED' })).reason).toBe('principal_deactivated');
    });

    it('names a removed membership as removed', async () => {
        expect((await refusalFor({ status: 'REMOVED' })).reason).toBe('principal_removed');
    });

    it('names an invited person, who has not joined, as not a member', async () => {
        expect((await refusalFor({ status: 'INVITED' })).reason).toBe('principal_not_a_member');
    });

    it('blames the tenant when the membership is still live', async () => {
        // The resolver refused a person whose membership reads ACTIVE: the
        // person is fine, the tenant (soft-deleted) is not.
        expect((await refusalFor({ status: 'ACTIVE' })).reason).toBe(
            'principal_tenant_unavailable',
        );
    });

    it('blames the tenant when the diagnostic read itself fails', async () => {
        expect((await refusalFor(new Error('db down'))).reason).toBe(
            'principal_tenant_unavailable',
        );
    });

    it('lets a failure that is not a product refusal propagate as itself', async () => {
        const outage = new Error('connection reset');
        mockResolve.mockRejectedValue(outage);
        await expect(resolveAgentAuthority(keyCtx)).rejects.toBe(outage);
        // No diagnostic read: there is no refusal to classify.
        expect(mockMembership).not.toHaveBeenCalled();
    });
});

describe('auditPrincipalUnresolved', () => {
    it('records the surface the refusal happened on', async () => {
        mockAppend.mockResolvedValue(undefined);
        await auditPrincipalUnresolved(keyCtx, 'principal_removed', {
            method: 'GET',
            path: '/api/t/acme/risks',
        });

        expect(mockAppend).toHaveBeenCalledTimes(1);
        const entry = mockAppend.mock.calls[0][0];
        expect(entry).toMatchObject({
            tenantId: 'tenant-1',
            userId: 'principal-1',
            actorType: 'API_KEY',
            entity: 'TenantApiKey',
            entityId: 'key-1',
            action: 'AUTHZ_DENIED',
            details: 'Agent principal unresolved for GET /api/t/acme/risks',
            requestId: 'req-test',
            metadataJson: { apiKeyId: 'key-1', reason: 'principal_removed' },
        });
        expect(entry.detailsJson).toEqual({
            category: 'access',
            event: 'authz_denied',
            gate: 'agent_principal',
            reason: 'principal_removed',
            apiKeyId: 'key-1',
            agentId: 'agent-1',
            method: 'GET',
            path: '/api/t/acme/risks',
        });
    });

    it('says no surface was known, and records no key or agent it was not given', async () => {
        mockAppend.mockResolvedValue(undefined);
        const bare = makeRequestContext('EDITOR', { userId: 'principal-1' });
        await auditPrincipalUnresolved(bare, 'principal_not_a_member');

        const entry = mockAppend.mock.calls[0][0];
        expect(entry.entityId).toBe('unknown-api-key');
        expect(entry.details).toBe('Agent principal unresolved for credential verification');
        expect(entry.detailsJson).toMatchObject({
            apiKeyId: null,
            agentId: null,
            method: null,
            path: null,
        });
        expect(entry.metadataJson).toEqual({ apiKeyId: null, reason: 'principal_not_a_member' });
    });

    it('logs a failed write with its message and does not throw', async () => {
        mockAppend.mockRejectedValue(new Error('chain locked'));
        await expect(
            auditPrincipalUnresolved(keyCtx, 'principal_deactivated'),
        ).resolves.toBeUndefined();
        expect(mockWarn).toHaveBeenCalledWith(
            'audit: failed to record agent-principal AUTHZ_DENIED',
            { requestId: 'req-test', tenantId: 'tenant-1', error: 'chain locked' },
        );
    });

    it('logs a failed write that threw a non-Error as its string form', async () => {
        mockAppend.mockRejectedValue('quota');
        await auditPrincipalUnresolved(keyCtx, 'principal_deactivated');
        expect(mockWarn.mock.calls[0][1].error).toBe('quota');
    });
});
