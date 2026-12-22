/**
 * A queued workflow run is rebuilt with its principal's CUSTOM role (#4362).
 *
 * `rebuildRunContext` re-reads the principal's membership so a revoked one
 * stops the run, and then built the run's authority from
 * `getPermissionsForRole(membership.role)` — so a custom role was ignored by
 * every segment the worker executed. A request from that principal is built
 * from the custom role, and so is the run that request started, which is the
 * principal's term of every tool call's intersection.
 */
const db = {
    tenantMembership: { findFirst: jest.fn() },
    tenantApiKey: { findFirst: jest.fn() },
};
jest.mock('@/lib/db/rls-middleware', () => ({
    ...jest.requireActual('@/lib/db/rls-middleware'),
    runInGlobalContext: (fn: (d: unknown) => unknown) => fn(db),
}));
const mockHeld = jest.fn(async (..._args: unknown[]): Promise<string[]> => []);
jest.mock('@/lib/server/module-grants.server', () => ({
    ...jest.requireActual('@/lib/server/module-grants.server'),
    readHeldModules: (...args: unknown[]) => mockHeld(...args),
}));

import { rebuildRunContext } from '@/app-layer/usecases/workflow-runs';
import { computePermissions } from '@/lib/tenant-context';
import { getPermissionsForRole, withHeldModules } from '@/lib/permissions';

const EDITOR = getPermissionsForRole('EDITOR');

// `agentInvokeDepth` is REQUIRED on the row (#5716) rather than optional, so a
// future caller cannot forget the recursion counter silently — which is the
// failure the column exists to fix. `null` here: no rule invoked these runs.
const RUN = {
    id: 'run-1', workflowKey: 'risk-review', tenantId: 'tenant-A', startedByUserId: 'user-1', triggeredViaKeyId: null,
    agentId: 'agent-1', agentInvokeDepth: null, inboundPeerId: null, inboundHostConsumerId: null,
};

beforeEach(() => jest.clearAllMocks());

describe('the run carries the custom role a request from its principal carries', () => {
    it('a custom role withholding risks.edit withholds it from the run', async () => {
        db.tenantMembership.findFirst.mockResolvedValue({
            role: 'EDITOR',
            customRole: { baseRole: 'EDITOR', permissionsJson: { risks: { ...EDITOR.risks, edit: false } } },
        });

        const ctx = await rebuildRunContext(RUN);

        expect(ctx?.appPermissions.risks.edit).toBe(false);
        expect(ctx?.appPermissions.risks.view).toBe(true);
        expect(ctx?.role).toBe('EDITOR');
        expect(ctx?.permissions).toEqual(computePermissions('EDITOR'));
        expect(ctx?.agentId).toBe('agent-1');
    });

    it('an ADMIN membership carrying a READER-based custom role runs as that READER base', async () => {
        db.tenantMembership.findFirst.mockResolvedValue({
            role: 'ADMIN',
            customRole: { baseRole: 'READER', permissionsJson: {} },
        });

        const ctx = await rebuildRunContext(RUN);

        expect(ctx?.role).toBe('READER');
        // The workspace here holds no module, so a request switches every module key off.
        expect(ctx?.appPermissions).toEqual(withHeldModules(getPermissionsForRole('READER'), []));
        expect(ctx?.permissions).toEqual(computePermissions('READER'));
    });
});

describe('the rebuilt context names its run (#5318)', () => {
    it('two runs the same person started get different requestIds', async () => {
        db.tenantMembership.findFirst.mockResolvedValue({ role: 'EDITOR', customRole: null });
        const a = await rebuildRunContext(RUN);
        const b = await rebuildRunContext({ ...RUN, id: 'run-2' });
        expect(a?.requestId).toBe('agent-run-run-1');
        expect(b?.requestId).toBe('agent-run-run-2');
    });
});

/**
 * #5716. The worker rebuilds a continuation's authority FROM THE ROW, so the
 * recursion counter has to come from there too. A depth that lived only in the
 * first job's payload would be lost at exactly the hop a human approval
 * introduces — a run parked at a deferral, resumed by a later job, going on to
 * cause events that carry no depth and restart the next lap at 1.
 */
describe('a resumed run carries its recursion depth from the row', () => {
    it('puts the row depth on the rebuilt context', async () => {
        const ctx = await rebuildRunContext({ ...RUN, agentInvokeDepth: 3 });
        expect(ctx?.agentInvokeDepth).toBe(3);
    });

    it('leaves it absent when no rule invoked the run', async () => {
        const ctx = await rebuildRunContext({ ...RUN, agentInvokeDepth: null });
        expect(ctx?.agentInvokeDepth).toBeUndefined();
    });
});

describe('a built-in role is rebuilt as a request resolves it', () => {
    it('EDITOR gets exactly what a request from it gets', async () => {
        db.tenantMembership.findFirst.mockResolvedValue({ role: 'EDITOR', customRole: null });

        const ctx = await rebuildRunContext(RUN);

        expect(ctx).toEqual({
            // The run's own id, never tenant + starter (#5318).
            requestId: 'agent-run-run-1',
            userId: 'user-1',
            tenantId: 'tenant-A',
            role: 'EDITOR',
            // A request's coarse flags (owner decision, 2026-10-26): the run
            // used to project them from the granular set, which gave EDITOR a
            // `canAudit` its own request does not hold.
            permissions: computePermissions('EDITOR'),
            // No module is held here, so a request has every module key off.
            appPermissions: withHeldModules(EDITOR, []),
            agentId: 'agent-1',
        });
    });
});

describe('the refusals are unchanged', () => {
    it('no ACTIVE membership, no context', async () => {
        db.tenantMembership.findFirst.mockResolvedValue(null);
        await expect(rebuildRunContext(RUN)).resolves.toBeNull();
        expect(db.tenantMembership.findFirst).toHaveBeenCalledWith(
            expect.objectContaining({ where: { tenantId: 'tenant-A', userId: 'user-1', status: 'ACTIVE' } }),
        );
    });

    it('a revoked or lapsed key, no context', async () => {
        db.tenantMembership.findFirst.mockResolvedValue({ role: 'EDITOR', customRole: null });
        db.tenantApiKey.findFirst.mockResolvedValue(null);
        await expect(rebuildRunContext({ ...RUN, triggeredViaKeyId: 'key-1' })).resolves.toBeNull();
    });
});

/**
 * A run a KEY started is narrowed by that key, not merely tagged with it
 * (#4386).
 *
 * `rebuildRunContext` already re-read the key and failed closed on a revoked or
 * lapsed one — that half was right. What it did not do was make the scopes
 * AUTHORITY: role, coarse flags and granular set all came from the membership,
 * and `apiKeyScopes` rode along on the context. So the key bound only where
 * something happened to read that array, and a step calling a usecase directly
 * ran with everything the member may do.
 */
describe('a run started with a key holds the key AND the membership', () => {
    const KEY_RUN = { ...RUN, triggeredViaKeyId: 'key-1' };
    const liveKey = (scopes: string[]) => ({ scopes });

    it('withholds what the KEY does not carry, though the member does', async () => {
        db.tenantMembership.findFirst.mockResolvedValue({ role: 'EDITOR', customRole: null });
        db.tenantApiKey.findFirst.mockResolvedValue(liveKey(['risks:read']));

        const ctx = await rebuildRunContext(KEY_RUN);

        // The member is a full EDITOR and may edit risks; this key may not.
        expect(EDITOR.risks.edit).toBe(true);
        expect(ctx?.appPermissions.risks.edit).toBe(false);
        expect(ctx?.appPermissions.risks.view).toBe(true);
        // A read-only key implies READER, which is lower than EDITOR.
        expect(ctx?.role).toBe('READER');
        expect(ctx?.permissions.canWrite).toBe(false);
        // Still says which key, as it did before.
        expect(ctx?.apiKeyId).toBe('key-1');
        expect(ctx?.apiKeyScopes).toEqual(['risks:read']);
    });

    it('withholds what the MEMBER does not carry, though the key is wide open', async () => {
        db.tenantMembership.findFirst.mockResolvedValue({
            role: 'EDITOR',
            customRole: { baseRole: 'EDITOR', permissionsJson: { risks: { ...EDITOR.risks, edit: false } } },
        });
        db.tenantApiKey.findFirst.mockResolvedValue(liveKey(['*']));

        const ctx = await rebuildRunContext(KEY_RUN);

        expect(ctx?.appPermissions.risks.edit).toBe(false);
    });

    it('keeps what BOTH carry', async () => {
        db.tenantMembership.findFirst.mockResolvedValue({ role: 'EDITOR', customRole: null });
        db.tenantApiKey.findFirst.mockResolvedValue(liveKey(['risks:write']));

        const ctx = await rebuildRunContext(KEY_RUN);

        expect(ctx?.appPermissions.risks.edit).toBe(true);
        expect(ctx?.role).toBe('EDITOR');
    });

    it('treats malformed scopes as none, so a bad value narrows rather than widens', async () => {
        db.tenantMembership.findFirst.mockResolvedValue({ role: 'ADMIN', customRole: null });
        db.tenantApiKey.findFirst.mockResolvedValue({ scopes: 'not-an-array' });

        const ctx = await rebuildRunContext(KEY_RUN);

        expect(ctx?.apiKeyScopes).toEqual([]);
        expect(ctx?.role).toBe('READER');
        expect(ctx?.appPermissions.risks.view).toBe(false);
    });

    it('requires the key\'s TENANT to be live, which the query did not check', async () => {
        db.tenantMembership.findFirst.mockResolvedValue({ role: 'EDITOR', customRole: null });
        db.tenantApiKey.findFirst.mockResolvedValue(liveKey(['risks:write']));

        await rebuildRunContext(KEY_RUN);

        // A soft-deleted tenant does NOT revoke its keys, so the predicate is
        // the only thing standing between an offboarded customer and a queued
        // run resuming on their credential.
        expect(db.tenantApiKey.findFirst).toHaveBeenCalledWith(
            expect.objectContaining({
                where: expect.objectContaining({ tenant: { deletedAt: null } }),
            }),
        );
    });

    it('leaves a run with no key exactly as it was', async () => {
        db.tenantMembership.findFirst.mockResolvedValue({ role: 'EDITOR', customRole: null });

        const ctx = await rebuildRunContext(RUN);

        expect(db.tenantApiKey.findFirst).not.toHaveBeenCalled();
        expect(ctx?.appPermissions).toEqual(withHeldModules(EDITOR, []));
        expect(ctx).not.toHaveProperty('apiKeyId');
    });
});

/**
 * A run executed by the worker holds the modules its starting request held
 * (P20.2b). Without them every module key is off, so the same agent that read
 * CRM or ERP in a request could not on an engine that runs in the worker.
 */
describe('the run holds the modules its starter held', () => {
    const MEMBERSHIP = {
        role: 'EDITOR',
        customRole: null,
        restrictedAccess: ['erp.bank_view'],
        tenant: { slug: 'acme', organizationId: 'org-1' },
    };
    beforeEach(() => {
        db.tenantMembership.findFirst.mockResolvedValue(MEMBERSHIP);
        mockHeld.mockResolvedValue(['ERP']);
    });
    afterEach(() => mockHeld.mockResolvedValue([]));

    it('a person’s run reads the module as that person, with the restricted key an OWNER gave them', async () => {
        const ctx = await rebuildRunContext(RUN);
        expect(mockHeld).toHaveBeenCalledWith({ id: 'tenant-A', slug: 'acme', organizationId: 'org-1' }, { userId: 'user-1' });
        expect(ctx?.heldModules).toEqual(['ERP']);
        expect(ctx?.appPermissions.erp_accounting.view).toBe(true);
        expect(ctx?.appPermissions.erp.bank_view).toBe(true);
    });

    it('a member without the grant holds the module and not the restricted key', async () => {
        db.tenantMembership.findFirst.mockResolvedValue({ ...MEMBERSHIP, role: 'OWNER', restrictedAccess: [] });
        const ctx = await rebuildRunContext(RUN);
        expect(ctx?.appPermissions.erp_accounting.view).toBe(true);
        expect(ctx?.appPermissions.erp.bank_view).toBe(false);
    });

    it.each([[['mcp:read', 'erp_accounting:read']], [['*']]])('a key scoped %j never carries its creator’s restricted key', async (scopes) => {
        db.tenantApiKey.findFirst.mockResolvedValue({ scopes });
        const ctx = await rebuildRunContext({ ...RUN, triggeredViaKeyId: 'key-1' });
        expect(ctx?.heldModules).toEqual(['ERP']);
        expect(ctx?.appPermissions.erp_accounting.view).toBe(true);
        expect(ctx?.appPermissions.erp.bank_view).toBe(false);
    });

    it.each([
        ['an automation rule', { agentInvokeDepth: 1 }],
        ['a peer of another organisation', { inboundPeerId: 'peer-1' }],
        ['an agent host', { inboundHostConsumerId: 'host-1' }],
        ['the scheduled audit narrative', { workflowKey: 'audit-narrative' }],
    ])('a run %s set off holds no module, so its owner’s bank key never travels with it', async (_who, over) => {
        const ctx = await rebuildRunContext({ ...RUN, ...over });
        expect(mockHeld).not.toHaveBeenCalled();
        expect(ctx?.heldModules).toBeUndefined();
        expect(ctx?.appPermissions.erp_accounting.view).toBe(false);
        expect(ctx?.appPermissions.erp.bank_view).toBe(false);
    });
});
