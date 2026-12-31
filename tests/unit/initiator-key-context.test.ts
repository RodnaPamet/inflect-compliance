/**
 * A job started with an API KEY runs as the key and its user, not as the user
 * alone (#4369): `resolveKeyInitiatorContext`, which a ZIP import asks when it
 * runs and again while it goes.
 *
 * The request was checked against the key's scopes. A worker that rebuilt its
 * context from the user's membership only did whatever the USER may, whatever
 * the key carried, and a key revoked while the job was queued still had it run.
 * So the key is read again through the tail a request runs
 * (`resolveApiKeyForJob`) and intersected with the user's membership.
 *
 * Only the key row and the membership row vary here. That an import asks it is
 * proved in tests/integration/archive-import.test.ts.
 */
import { gateFactsRow } from '../helpers/gate-facts';
import { strictMock } from '../helpers/strict-mock';

const prismaMock = {
    tenant: { findUnique: jest.fn() },
    tenantMembership: { findFirst: jest.fn(), findUnique: jest.fn() },
    tenantApiKey: { findUnique: jest.fn(), update: jest.fn() },
    // #5189 — the agent behind an agent-bound key is read on the job path too.
    registeredAgent: { findFirst: jest.fn() },
    // What the workspace and the person hold, asked in one statement.
    $queryRaw: async () => [gateFactsRow()],
};
jest.mock('@/lib/prisma', () => ({ __esModule: true, default: prismaMock, prisma: prismaMock }));

// #5189 — the kill read is the funnel's own, so it is mocked rather than
// reimplemented: the point of the fix is that both doors consult ONE reader.
const mockResolveKillState = jest.fn();
jest.mock('@/lib/agentic/kill-switch', () => ({
    ...jest.requireActual('@/lib/agentic/kill-switch'),
    resolveKillState: (...a: unknown[]) => mockResolveKillState(...a),
}));

// The denial an agent-bound key whose principal no longer resolves writes
// (`auditPrincipalUnresolved`).
const mockAppendAuditEntry = jest.fn(async (_entry: unknown) => undefined);
jest.mock('@/lib/audit', () =>
    strictMock('@/lib/audit', jest.requireActual('@/lib/audit'), {
        appendAuditEntry: (entry: unknown) => mockAppendAuditEntry(entry),
    }),
);

import { resolveKeyInitiatorContext } from '@/app-layer/context-system';
import { getPermissionsForRole } from '@/lib/permissions';

const EDITOR = getPermissionsForRole('EDITOR');

/** A membership row as `resolveInitiatorContext` selects it. */
const builtIn = (role: string) => ({ role, status: 'ACTIVE', customRole: null });

/** A `TenantApiKey` row with its tenant, as the job's re-read loads it. */
function keyRow(overrides: Record<string, unknown> = {}) {
    return {
        id: 'key-1',
        tenantId: 'tenant-A',
        name: 'CI',
        keyPrefix: 'iflk_abcd',
        keyHash: 'h'.repeat(64),
        scopes: ['evidence:write', 'controls:write'],
        expiresAt: null,
        revokedAt: null,
        lastUsedAt: null,
        lastUsedIp: null,
        createdById: 'initiator-1',
        agentId: null,
        maxAutonomyLevel: null,
        createdAt: new Date('2026-01-01'),
        updatedAt: new Date('2026-01-01'),
        tenant: { id: 'tenant-A', slug: 'acme', deletedAt: null },
        ...overrides,
    };
}


const resolve = () => resolveKeyInitiatorContext({ tenantId: 'tenant-A', userId: 'initiator-1', apiKeyId: 'key-1', requestId: 'req-1' });
const refused = (reason: string) => ({ ok: false, reason });
async function context() {
    const resolved = await resolve();
    if (!resolved.ok) throw new Error(`refused: ${resolved.reason}`);
    return resolved.ctx;
}

beforeEach(() => {
    jest.resetAllMocks();
    // The user is an OWNER, so every refusal below is the KEY's: the user
    // alone may do all of it.
    prismaMock.tenantMembership.findFirst.mockResolvedValue(builtIn('OWNER'));
    prismaMock.tenantApiKey.findUnique.mockResolvedValue(keyRow());
    // Default: no kill, and any agent read resolves ACTIVE.
    mockResolveKillState.mockResolvedValue(null);
    prismaMock.registeredAgent.findFirst.mockResolvedValue({ status: 'ACTIVE' });
});

/**
 * #5189 — A STOPPED AGENT'S KEY DOES NOT RUN A QUEUED JOB.
 *
 * The re-read once checked revoked, expired and tenant_deleted and nothing
 * about the AGENT, so a kill engaged while an import sat in the queue did not
 * stop it, while the same key at REST got a 403.
 */
describe('the agent bounds the job too: a killed or suspended agent stops its key (#5189)', () => {
    beforeEach(() => {
        prismaMock.tenantApiKey.findUnique.mockResolvedValue(keyRow({ agentId: 'agent-1' }));
        // An agent-bound key resolves its PRINCIPAL first (the tenant and the
        // membership), ahead of the agent gate this block is about.
        prismaMock.tenant.findUnique.mockResolvedValue({ id: 'tenant-A', slug: 'acme', deletedAt: null });
        prismaMock.tenantMembership.findUnique.mockResolvedValue(builtIn('OWNER'));
    });

    it('refuses when a kill is in force', async () => {
        mockResolveKillState.mockResolvedValue({ scope: 'AGENT', switchId: 'ks-1' });
        expect(await resolve()).toEqual(refused('agent_killed'));
    });

    it('refuses when the agent is not ACTIVE, or no longer resolves at all', async () => {
        prismaMock.registeredAgent.findFirst.mockResolvedValue({ status: 'SUSPENDED' });
        expect(await resolve()).toEqual(refused('agent_not_active'));
        // An allowlist, not a denylist: anything that is not ACTIVE refuses.
        prismaMock.registeredAgent.findFirst.mockResolvedValue(null);
        expect(await resolve()).toEqual(refused('agent_not_active'));
    });

    it('POSITIVE CONTROL: an ACTIVE, un-killed agent runs the job', async () => {
        expect((await context()).appPermissions.evidence.upload).toBe(true);
    });

    it('a key bound to NO agent never reaches the agent read', async () => {
        prismaMock.tenantApiKey.findUnique.mockResolvedValue(keyRow());
        await context();
        expect(prismaMock.registeredAgent.findFirst).not.toHaveBeenCalled();
        expect(mockResolveKillState).not.toHaveBeenCalled();
    });
});

describe('the key bounds the job: a scope the key lacks is refused, whatever the user holds', () => {
    it.each([
        [['evidence:read'], { upload: false, link: false }],
        [['evidence:write'], { upload: true, link: false }],
        [['evidence:write', 'controls:write'], { upload: true, link: true }],
    ])('%j', async (scopes, may) => {
        prismaMock.tenantApiKey.findUnique.mockResolvedValue(keyRow({ scopes }));
        const { appPermissions } = await context();
        expect({ upload: appPermissions.evidence.upload, link: appPermissions.controls.edit }).toEqual(may);
    });
});

describe('the user bounds the job too: a key never carries its job past its user', () => {
    it('holds a `*` key to a custom role that withholds evidence.upload', async () => {
        prismaMock.tenantApiKey.findUnique.mockResolvedValue(keyRow({ scopes: ['*'] }));
        prismaMock.tenantMembership.findFirst.mockResolvedValue({
            role: 'EDITOR',
            customRole: { baseRole: 'EDITOR', permissionsJson: { evidence: { ...EDITOR.evidence, upload: false } } },
        });
        expect((await context()).appPermissions.evidence.upload).toBe(false);
    });

    it('refuses a key whose user has no ACTIVE membership, by name', async () => {
        prismaMock.tenantMembership.findFirst.mockResolvedValue(null);
        expect(await resolve()).toEqual(refused('initiator_not_a_member'));
    });

    it("takes the lower of the two roles: an OWNER's evidence-and-controls key runs as an EDITOR", async () => {
        const ctx = await context();
        expect(ctx).toMatchObject({
            requestId: 'req-1', userId: 'initiator-1', tenantId: 'tenant-A', role: 'EDITOR', apiKeyId: 'key-1', apiKeyScopes: ['evidence:write', 'controls:write'],
        });
        expect(ctx.permissions.canAdmin).toBe(false);
        expect(ctx.appPermissions.admin.manage).toBe(false);
        // The request stamped the key's last use; the job's re-read is not one.
        expect(prismaMock.tenantApiKey.update).not.toHaveBeenCalled();
    });
});

describe('a key that no longer authorises a request no longer runs its queued job', () => {
    it.each([
        ['revoked', keyRow({ revokedAt: new Date('2026-10-01') })],
        ['expired', keyRow({ expiresAt: new Date('2020-01-01') })],
        ['not_found', null],
        ['tenant_deleted', keyRow({ tenant: { id: 'tenant-A', slug: 'acme', deletedAt: new Date('2026-10-01') } })],
        ['other_tenant', keyRow({ tenantId: 'tenant-B', tenant: { id: 'tenant-B', slug: 'other', deletedAt: null } })],
        ['other_user', keyRow({ createdById: 'someone-else' })],
    ])('refused as %s, before the membership is asked', async (reason, row) => {
        prismaMock.tenantApiKey.findUnique.mockResolvedValue(row);
        expect(await resolve()).toEqual(refused(reason));
        expect(prismaMock.tenantApiKey.findUnique).toHaveBeenCalledWith({ where: { id: 'key-1' }, include: { tenant: true } });
        expect(prismaMock.tenantMembership.findFirst).not.toHaveBeenCalled();
    });

    it('an agent-bound key whose principal left: refused by name, with the denial a request writes', async () => {
        prismaMock.tenantApiKey.findUnique.mockResolvedValue(keyRow({ agentId: 'agent-1' }));
        prismaMock.tenant.findUnique.mockResolvedValue({ id: 'tenant-A', slug: 'acme', deletedAt: null });
        prismaMock.tenantMembership.findUnique.mockResolvedValue(null);

        expect(await resolve()).toEqual(refused('principal_unresolved'));
        expect(mockAppendAuditEntry).toHaveBeenCalledWith(
            expect.objectContaining({
                action: 'AUTHZ_DENIED',
                entityId: 'key-1',
                detailsJson: expect.objectContaining({ gate: 'agent_principal', agentId: 'agent-1' }),
            }),
        );
    });

    it('a key of another tenant is refused before its agent principal is resolved there', async () => {
        prismaMock.tenantApiKey.findUnique.mockResolvedValue(
            keyRow({ tenantId: 'tenant-B', agentId: 'agent-1', tenant: { id: 'tenant-B', slug: 'other', deletedAt: null } }),
        );
        expect(await resolve()).toEqual(refused('other_tenant'));
        expect(prismaMock.tenant.findUnique).not.toHaveBeenCalled();
        expect(mockAppendAuditEntry).not.toHaveBeenCalled();
    });
});
