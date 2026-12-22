/**
 * Policy-template control suggestions over templates mapped to only one
 * framework (or to none), requirements and links that fall outside the
 * template's mapping, controls with no code, re-linking an already-linked
 * set, and the explicit unlink path with its refusals and audit row.
 */
const mockDb = {
    framework: { findMany: jest.fn() },
    frameworkRequirement: { findMany: jest.fn() },
    controlRequirementLink: { findMany: jest.fn() },
    policy: { findFirst: jest.fn() },
    control: { findMany: jest.fn() },
    policyControlLink: { findMany: jest.fn(), createMany: jest.fn(), deleteMany: jest.fn() },
};

jest.mock('@/lib/db-context', () => ({
    runInTenantContext: jest.fn(async (_ctx: unknown, fn: (db: unknown) => unknown) => fn(mockDb)),
}));
const mockLogEvent = jest.fn();
jest.mock('@/app-layer/events/audit', () => ({ logEvent: (...a: unknown[]) => mockLogEvent(...a) }));
const mockBump = jest.fn();
jest.mock('@/lib/cache/list-cache', () => ({ bumpTenantCacheVersion: (...a: unknown[]) => mockBump(...a) }));
jest.mock('../../prisma/fixtures/policy-template-framework-map.json', () => ({
    _meta: {},
    mappings: {
        'ISO-ONLY': { iso27001: [{ code: '5.1', provenance: 'curated' }] },
        'NIS2-ONLY': { nis2: [{ code: 'Art.20(1)', provenance: 'from_toolkit' }] },
        EMPTY: { iso27001: [], nis2: [] },
        BOTH: {
            iso27001: [{ code: '5.1', provenance: 'from_toolkit' }],
            nis2: [{ code: 'Art.21', provenance: 'curated' }],
        },
    },
}));

import {
    getMappedFrameworkKeys,
    getSuggestedControlLinks,
    getInstalledMappedFrameworks,
    linkPolicyControls,
    unlinkPolicyControls,
} from '@/app-layer/usecases/policy-template-mapping';
import { makeRequestContext } from '../helpers/make-context';

const ctx = makeRequestContext('ADMIN');

beforeEach(() => {
    jest.clearAllMocks();
});

describe('getMappedFrameworkKeys', () => {
    it('names only the framework a single-framework template is mapped to', () => {
        expect(getMappedFrameworkKeys('ISO-ONLY')).toEqual(['ISO27001']);
        expect(getMappedFrameworkKeys('NIS2-ONLY')).toEqual(['NIS2']);
        expect(getMappedFrameworkKeys('EMPTY')).toEqual([]);
        expect(getMappedFrameworkKeys(null)).toEqual([]);
    });
});

describe('getSuggestedControlLinks', () => {
    it('suggests nothing, without reading, for a template whose lists are all empty', async () => {
        const res = await getSuggestedControlLinks(ctx, 'EMPTY');
        expect(res).toEqual({ templateExternalRef: 'EMPTY', frameworks: [], totalSuggested: 0 });
        expect(mockDb.framework.findMany).not.toHaveBeenCalled();
    });

    it('asks only for the framework a NIS2-only template is mapped to', async () => {
        mockDb.framework.findMany.mockResolvedValue([]);
        await getSuggestedControlLinks(ctx, 'NIS2-ONLY');
        expect(mockDb.framework.findMany.mock.calls[0][0].where.key).toEqual({ in: ['NIS2'] });
    });

    it('suggests nothing when no mapped requirement exists in the installed frameworks', async () => {
        mockDb.framework.findMany.mockResolvedValue([{ key: 'ISO27001', name: 'ISO' }]);
        mockDb.frameworkRequirement.findMany.mockResolvedValue([]);
        const res = await getSuggestedControlLinks(ctx, 'BOTH');
        expect(res.totalSuggested).toBe(0);
        expect(mockDb.controlRequirementLink.findMany).not.toHaveBeenCalled();
    });

    it('drops links to unknown requirements and requirements outside the mapping, and orders by code or name', async () => {
        mockDb.framework.findMany.mockResolvedValue([
            { key: 'ISO27001', name: 'ISO 27001:2022' },
            { key: 'NIS2', name: 'NIS 2 Directive' },
        ]);
        mockDb.frameworkRequirement.findMany.mockResolvedValue([
            { id: 'r-iso', code: '5.1', title: 'Policies', framework: { key: 'ISO27001' } },
            // Same code as an ISO mapping, but in NIS2: not part of this template's NIS2 mapping.
            { id: 'r-nis-stray', code: '5.1', title: 'Stray', framework: { key: 'NIS2' } },
        ]);
        mockDb.controlRequirementLink.findMany.mockResolvedValue([
            { requirementId: 'r-iso', control: { id: 'c-zeta', name: 'Zeta', code: null } },
            { requirementId: 'r-iso', control: { id: 'c-alpha', name: 'Alpha', code: null } },
            { requirementId: 'r-nis-stray', control: { id: 'c-nis', name: 'Nis control', code: 'N-1' } },
            { requirementId: 'r-gone', control: { id: 'c-gone', name: 'Gone', code: 'G-1' } },
        ]);

        const res = await getSuggestedControlLinks(ctx, 'BOTH');
        // NIS2 is installed but nothing of its mapping is covered: no group for it.
        expect(res.frameworks.map((f) => f.frameworkKey)).toEqual(['ISO27001']);
        expect(res.frameworks[0].suggestions.map((s) => s.controlId)).toEqual(['c-alpha', 'c-zeta']);
        expect(res.totalSuggested).toBe(2);
    });
});

describe('getInstalledMappedFrameworks', () => {
    it('reads nothing when no template given is framework-aware', async () => {
        const res = await getInstalledMappedFrameworks(ctx, ['UNKNOWN', null, undefined, 'EMPTY']);
        expect(res).toEqual({});
        expect(mockDb.framework.findMany).not.toHaveBeenCalled();
    });
});

describe('linkPolicyControls', () => {
    it('writes and audits nothing when every control is already linked', async () => {
        mockDb.policy.findFirst.mockResolvedValue({ id: 'p1', title: 'Access' });
        mockDb.control.findMany.mockResolvedValue([{ id: 'c1' }]);
        mockDb.policyControlLink.findMany.mockResolvedValue([{ controlId: 'c1' }]);
        const res = await linkPolicyControls(ctx, 'p1', ['c1', 'c1']);
        expect(res).toEqual({ policyId: 'p1', created: 0, linkedControlIds: [], alreadyLinked: ['c1'] });
        expect(mockDb.policyControlLink.createMany).not.toHaveBeenCalled();
        expect(mockLogEvent).not.toHaveBeenCalled();
        expect(mockBump).toHaveBeenCalledWith(ctx.tenantId);
    });
});

describe('unlinkPolicyControls', () => {
    it('refuses an empty control list before reading', async () => {
        await expect(unlinkPolicyControls(ctx, 'p1', [])).rejects.toThrow('No controls specified');
        expect(mockDb.policy.findFirst).not.toHaveBeenCalled();
    });

    it('refuses a policy the tenant does not hold', async () => {
        mockDb.policy.findFirst.mockResolvedValue(null);
        await expect(unlinkPolicyControls(ctx, 'p-x', ['c1'])).rejects.toThrow('Policy not found');
        expect(mockDb.policyControlLink.deleteMany).not.toHaveBeenCalled();
        expect(mockBump).not.toHaveBeenCalled();
    });

    it('refuses a reader', async () => {
        await expect(unlinkPolicyControls(makeRequestContext('READER'), 'p1', ['c1'])).rejects.toThrow(/permission/i);
    });

    it('deletes the de-duplicated links in the tenant and audits the removal', async () => {
        mockDb.policy.findFirst.mockResolvedValue({ id: 'p1', title: 'Access' });
        mockDb.policyControlLink.deleteMany.mockResolvedValue({ count: 2 });
        const res = await unlinkPolicyControls(ctx, 'p1', ['c1', 'c2', 'c1']);
        expect(res).toEqual({ policyId: 'p1', removed: 2, unlinkedControlIds: ['c1', 'c2'] });
        expect(mockDb.policyControlLink.deleteMany).toHaveBeenCalledWith({
            where: { tenantId: ctx.tenantId, policyId: 'p1', controlId: { in: ['c1', 'c2'] } },
        });
        expect(mockLogEvent).toHaveBeenCalledTimes(1);
        const entry = mockLogEvent.mock.calls[0][2];
        expect(entry.action).toBe('POLICY_CONTROL_UNLINKED');
        expect(entry.metadata).toEqual({ controlIds: ['c1', 'c2'] });
        expect(mockBump).toHaveBeenCalledWith(ctx.tenantId);
    });

    it('is a no-op without an audit row when nothing was linked', async () => {
        mockDb.policy.findFirst.mockResolvedValue({ id: 'p1', title: 'Access' });
        mockDb.policyControlLink.deleteMany.mockResolvedValue({ count: 0 });
        const res = await unlinkPolicyControls(ctx, 'p1', ['c9']);
        expect(res.removed).toBe(0);
        expect(mockLogEvent).not.toHaveBeenCalled();
    });
});
