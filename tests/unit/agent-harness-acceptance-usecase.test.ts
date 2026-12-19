/**
 * The harness shortfall acceptance and its expiry, against a stubbed client.
 *
 * The integration suites drive the happy path through the ingest; this file
 * holds the refusals the usecase decides before it writes anything (the key,
 * the window, an unknown agent, each refusal of the shared acceptance rule),
 * the renewal that supersedes the acceptance in force, and every arm of the
 * nightly expiry: a renewal in force, an agent since at the bar, an agent since
 * classed an unregistered identity, a finding to reopen, a finding to create,
 * a claim another run took first.
 */
import type { PrismaClient } from '@prisma/client';

import { makeRequestContext } from '../helpers/make-context';

const mockLogEvent = jest.fn();
const mockAppend = jest.fn();

const mockDb = {
    discoveredAgent: { findFirst: jest.fn() },
    finding: { findMany: jest.fn(), findFirst: jest.fn(), update: jest.fn(), create: jest.fn() },
    agentHarnessAcceptance: {
        findFirst: jest.fn(),
        findMany: jest.fn(),
        update: jest.fn(),
        updateMany: jest.fn(),
        create: jest.fn(),
    },
};

jest.mock('@/lib/db-context', () => ({
    runInTenantContext: (_ctx: unknown, fn: (db: unknown) => unknown) => fn(mockDb),
}));
jest.mock('@/lib/audit', () => {
    const { strictMock } = jest.requireActual('../helpers/strict-mock');
    return strictMock('@/lib/audit', jest.requireActual('@/lib/audit'), {
        appendAuditEntry: (entry: unknown) => mockAppend(entry),
    });
});
jest.mock('@/app-layer/events/audit', () => ({ logEvent: (...a: unknown[]) => mockLogEvent(...a) }));

import {
    acceptHarnessShortfall,
    listHarnessAcceptances,
    MAX_ACCEPTANCE_DAYS,
    reopenExpiredHarnessAcceptances,
} from '@/app-layer/usecases/agent-harness-acceptance';

const DAY = 24 * 60 * 60 * 1000;
const OWNER = 'user-1';

function registryCtx(userId = OWNER) {
    const ctx = makeRequestContext('ADMIN', { userId });
    return { ...ctx, appPermissions: { ...ctx.appPermissions, admin: { ...ctx.appPermissions.admin, agent_registry: true } } };
}

function input(overrides: Partial<{ discoveredAgentId: string; justification: string; expiresAt: string }> = {}) {
    return {
        discoveredAgentId: 'da-1',
        justification: 'Compensating control: the agent only reads the sandbox.',
        expiresAt: new Date(Date.now() + 30 * DAY).toISOString(),
        ...overrides,
    };
}

function agentRow(overrides: Record<string, unknown> = {}) {
    return {
        id: 'da-1',
        discoveredId: 'scan:agent-1',
        lastLevel: 'H1',
        lastReach: 'WRITE_OR_EXTERNAL',
        registeredAgent: { id: 'ra-1', ownerUserId: OWNER, deletedAt: null },
        ...overrides,
    };
}

beforeEach(() => {
    jest.clearAllMocks();
    mockDb.agentHarnessAcceptance.create.mockImplementation(({ data }: { data: { expiresAt: Date; acceptedLevel: string } }) =>
        Promise.resolve({ id: 'acc-new', expiresAt: data.expiresAt, acceptedLevel: data.acceptedLevel }));
});

describe('acceptHarnessShortfall — refusals before any write', () => {
    it('refuses a caller without admin.agent_registry', async () => {
        const ctx = makeRequestContext('READER');
        await expect(acceptHarnessShortfall(ctx, input())).rejects.toThrow(/admin\.agent_registry/);
        expect(mockDb.discoveredAgent.findFirst).not.toHaveBeenCalled();
    });

    it('refuses an expiry that is not in the future', async () => {
        await expect(
            acceptHarnessShortfall(registryCtx(), input({ expiresAt: new Date(Date.now() - 1000).toISOString() })),
        ).rejects.toThrow('expiresAt must be in the future');
        expect(mockDb.discoveredAgent.findFirst).not.toHaveBeenCalled();
    });

    it('refuses an expiry past the longest an acceptance may run', async () => {
        const tooFar = new Date(Date.now() + (MAX_ACCEPTANCE_DAYS + 2) * DAY).toISOString();
        await expect(acceptHarnessShortfall(registryCtx(), input({ expiresAt: tooFar })))
            .rejects.toThrow(`at most ${MAX_ACCEPTANCE_DAYS} days`);
    });

    it('answers 404 for an agent the tenant does not hold', async () => {
        mockDb.discoveredAgent.findFirst.mockResolvedValue(null);
        await expect(acceptHarnessShortfall(registryCtx(), input())).rejects.toThrow('Discovered agent not found');
        expect(mockDb.discoveredAgent.findFirst).toHaveBeenCalledWith(
            expect.objectContaining({ where: { id: 'da-1', tenantId: 'tenant-1' } }),
        );
    });

    it('refuses an unregistered automated identity by the finding on record', async () => {
        mockDb.discoveredAgent.findFirst.mockResolvedValue(agentRow({ registeredAgent: null }));
        mockDb.finding.findMany.mockResolvedValue([
            { sourceRef: 'UNREGISTERED_IDENTITY:scan:agent-1', status: 'OPEN' },
        ]);
        await expect(acceptHarnessShortfall(registryCtx(), input())).rejects.toThrow(/held to no harness bar/);
        // The class is read only for an unlinked principal, and by both refs.
        expect(mockDb.finding.findMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({
                sourceKind: 'AGENT_HARNESS',
                sourceRef: { in: ['SHADOW_AGENT:scan:agent-1', 'UNREGISTERED_IDENTITY:scan:agent-1'] },
                status: { not: 'CLOSED' },
            }),
        }));
        expect(mockDb.agentHarnessAcceptance.create).not.toHaveBeenCalled();
    });

    it('refuses a shadow agent, including one whose register row was deleted', async () => {
        mockDb.discoveredAgent.findFirst.mockResolvedValue(agentRow({
            registeredAgent: { id: 'ra-1', ownerUserId: OWNER, deletedAt: new Date('2026-01-01') },
        }));
        mockDb.finding.findMany.mockResolvedValue([{ sourceRef: 'SHADOW_AGENT:scan:agent-1', status: 'OPEN' }]);
        await expect(acceptHarnessShortfall(registryCtx(), input())).rejects.toThrow(/register it first/);
    });

    it('refuses anybody but the agent’s owner, without reading its findings', async () => {
        mockDb.discoveredAgent.findFirst.mockResolvedValue(agentRow());
        await expect(acceptHarnessShortfall(registryCtx('someone-else'), input()))
            .rejects.toThrow('Only the agent’s owner may accept its harness shortfall');
        expect(mockDb.finding.findMany).not.toHaveBeenCalled();
    });

    it('refuses an agent whose latest scan is at the bar', async () => {
        mockDb.discoveredAgent.findFirst.mockResolvedValue(agentRow({ lastLevel: 'H3', lastReach: 'WRITE_OR_EXTERNAL' }));
        await expect(acceptHarnessShortfall(registryCtx(), input())).rejects.toThrow(/no shortfall to accept/);
        expect(mockDb.agentHarnessAcceptance.findFirst).not.toHaveBeenCalled();
    });
});

describe('acceptHarnessShortfall — the write', () => {
    it('records a first acceptance, closes the open shortfall and audits it', async () => {
        mockDb.discoveredAgent.findFirst.mockResolvedValue(agentRow());
        mockDb.agentHarnessAcceptance.findFirst.mockResolvedValue(null);
        mockDb.finding.findFirst.mockResolvedValue({ id: 'f-1', status: 'OPEN' });

        const result = await acceptHarnessShortfall(registryCtx(), input());

        expect(result).toMatchObject({ id: 'acc-new', acceptedLevel: 'H1' });
        expect(mockDb.agentHarnessAcceptance.update).not.toHaveBeenCalled();
        expect(mockDb.agentHarnessAcceptance.create).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({
                tenantId: 'tenant-1',
                discoveredAgentId: 'da-1',
                acceptedLevel: 'H1',
                acceptedByUserId: OWNER,
                renewedFromId: null,
            }),
        }));
        expect(mockDb.finding.update).toHaveBeenCalledWith(expect.objectContaining({
            where: { id: 'f-1' },
            data: expect.objectContaining({ status: 'CLOSED' }),
        }));
        expect(mockLogEvent).toHaveBeenCalledWith(mockDb, expect.anything(), expect.objectContaining({
            action: 'AGENT_HARNESS_SHORTFALL_ACCEPTED',
            entityId: 'acc-new',
            detailsJson: expect.objectContaining({
                after: expect.objectContaining({ renewedFromId: null, findingId: 'f-1' }),
            }),
        }));
    });

    it('renews: revokes the acceptance in force and names it, leaving a closed finding alone', async () => {
        mockDb.discoveredAgent.findFirst.mockResolvedValue(agentRow());
        mockDb.agentHarnessAcceptance.findFirst.mockResolvedValue({ id: 'acc-old' });
        mockDb.finding.findFirst.mockResolvedValue({ id: 'f-1', status: 'CLOSED' });

        await acceptHarnessShortfall(registryCtx(), input());

        expect(mockDb.agentHarnessAcceptance.update).toHaveBeenCalledWith({
            where: { id: 'acc-old' },
            data: expect.objectContaining({ revokedByUserId: OWNER, revokedAt: expect.any(Date) }),
        });
        expect(mockDb.agentHarnessAcceptance.create).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({ renewedFromId: 'acc-old' }),
        }));
        expect(mockDb.finding.update).not.toHaveBeenCalled();
        expect(mockLogEvent.mock.calls[0][2].detailsJson.after).toMatchObject({ renewedFromId: 'acc-old', findingId: 'f-1' });
    });

    it('records an acceptance when no shortfall finding exists yet', async () => {
        mockDb.discoveredAgent.findFirst.mockResolvedValue(agentRow());
        mockDb.agentHarnessAcceptance.findFirst.mockResolvedValue(null);
        mockDb.finding.findFirst.mockResolvedValue(null);

        await acceptHarnessShortfall(registryCtx(), input());

        expect(mockDb.finding.update).not.toHaveBeenCalled();
        expect(mockLogEvent.mock.calls[0][2].detailsJson.after.findingId).toBeNull();
    });
});

describe('listHarnessAcceptances', () => {
    it('refuses a caller without admin.agent_registry', async () => {
        await expect(listHarnessAcceptances(makeRequestContext('READER'))).rejects.toThrow(/admin\.agent_registry/);
    });

    it('reads every acceptance of the tenant, or one agent’s', async () => {
        mockDb.agentHarnessAcceptance.findMany.mockResolvedValue([]);
        await listHarnessAcceptances(registryCtx());
        expect(mockDb.agentHarnessAcceptance.findMany.mock.calls[0][0].where).toEqual({ tenantId: 'tenant-1' });

        await listHarnessAcceptances(registryCtx(), 'da-9');
        expect(mockDb.agentHarnessAcceptance.findMany.mock.calls[1][0].where).toEqual({
            tenantId: 'tenant-1',
            discoveredAgentId: 'da-9',
        });
    });
});

describe('reopenExpiredHarnessAcceptances', () => {
    const NOW = new Date('2026-12-01T03:00:00.000Z');

    function expired(id: string, overrides: Record<string, unknown> = {}, agent: Record<string, unknown> = {}) {
        return {
            id,
            tenantId: 't1',
            discoveredAgentId: `da-${id}`,
            discoveredAgent: {
                discoveredId: `scan:${id}`,
                lastLevel: 'H1',
                lastReach: 'WRITE_OR_EXTERNAL',
                registeredAgent: { deletedAt: null },
                ...agent,
            },
            ...overrides,
        };
    }

    /** The global-client surface the sweep reads: two findMany calls on the acceptance, two on findings. */
    function globalDb(opts: {
        expired: unknown[];
        renewals?: unknown[];
        findings?: unknown[];
        classFindings?: unknown[];
        claimCount?: (id: string) => number;
    }) {
        const acceptanceFindMany = jest.fn()
            .mockResolvedValueOnce(opts.expired)
            .mockResolvedValueOnce(opts.renewals ?? []);
        const findingFindMany = jest.fn()
            .mockResolvedValueOnce(opts.findings ?? [])
            .mockResolvedValueOnce(opts.classFindings ?? []);
        const db = {
            agentHarnessAcceptance: {
                findMany: acceptanceFindMany,
                updateMany: jest.fn(({ where }: { where: { id: string } }) =>
                    Promise.resolve({ count: opts.claimCount ? opts.claimCount(where.id) : 1 })),
            },
            finding: {
                findMany: findingFindMany,
                update: jest.fn().mockResolvedValue({}),
                create: jest.fn(({ data }: { data: { tenantId: string; sourceRef: string } }) =>
                    Promise.resolve({ id: `created-${data.sourceRef}`, tenantId: data.tenantId, sourceRef: data.sourceRef, status: 'OPEN' })),
            },
        };
        return db;
    }

    it('returns 0 and reads nothing more when nothing has expired', async () => {
        const db = globalDb({ expired: [] });
        await expect(reopenExpiredHarnessAcceptances(db as unknown as PrismaClient, NOW)).resolves.toBe(0);
        expect(db.agentHarnessAcceptance.findMany).toHaveBeenCalledTimes(1);
        expect(db.agentHarnessAcceptance.findMany.mock.calls[0][0].where).toEqual({
            expiresAt: { lte: NOW },
            revokedAt: null,
            expiryProcessedAt: null,
        });
        expect(db.finding.findMany).not.toHaveBeenCalled();
    });

    it('scopes the read to one tenant when asked', async () => {
        const db = globalDb({ expired: [] });
        await reopenExpiredHarnessAcceptances(db as unknown as PrismaClient, NOW, 't1');
        expect(db.agentHarnessAcceptance.findMany.mock.calls[0][0].where).toMatchObject({ tenantId: 't1' });
    });

    it('reopens a closed shortfall, creates a missing one, and leaves a renewed or recovered agent alone', async () => {
        const db = globalDb({
            expired: [
                expired('a'), // closed finding → reopened
                expired('b'), // no finding → created
                expired('c'), // renewal in force → nothing
                expired('d', {}, { lastLevel: 'H4', lastReach: 'READ_ONLY' }), // at the bar → nothing
                expired('e'), // finding still open → linked, not counted
            ],
            renewals: [{ id: 'renew-c', tenantId: 't1', discoveredAgentId: 'da-c' }],
            findings: [
                { id: 'f-a', tenantId: 't1', sourceRef: 'HARNESS_SHORTFALL:scan:a', status: 'CLOSED' },
                { id: 'f-e', tenantId: 't1', sourceRef: 'HARNESS_SHORTFALL:scan:e', status: 'OPEN' },
                { id: 'f-null', tenantId: 't1', sourceRef: null, status: 'OPEN' },
            ],
        });

        const reopened = await reopenExpiredHarnessAcceptances(db as unknown as PrismaClient, NOW);

        expect(reopened).toBe(2);
        expect(db.finding.update).toHaveBeenCalledTimes(1);
        expect(db.finding.update).toHaveBeenCalledWith({
            where: { id: 'f-a' },
            data: expect.objectContaining({ status: 'OPEN' }),
        });
        expect(db.finding.create).toHaveBeenCalledTimes(1);
        expect(db.finding.create.mock.calls[0][0].data).toMatchObject({
            tenantId: 't1',
            status: 'OPEN',
            sourceKind: 'AGENT_HARNESS',
            sourceRef: 'HARNESS_SHORTFALL:scan:b',
            severity: 'HIGH',
        });
        // Every registered agent: the class findings are not read.
        expect(db.finding.findMany).toHaveBeenCalledTimes(1);

        const outcomes = Object.fromEntries(mockAppend.mock.calls.map(([e]) => [e.entityId, e.detailsJson.after]));
        expect(outcomes.a).toMatchObject({ renewedBy: null, stillBelowBar: true, findingId: 'f-a' });
        expect(outcomes.b).toMatchObject({ renewedBy: null, stillBelowBar: true, findingId: 'created-HARNESS_SHORTFALL:scan:b' });
        expect(outcomes.c).toMatchObject({ renewedBy: 'renew-c', findingId: null });
        expect(outcomes.d).toMatchObject({ renewedBy: null, stillBelowBar: false, findingId: null });
        expect(outcomes.e).toMatchObject({ stillBelowBar: true, findingId: 'f-e' });
        expect(mockAppend).toHaveBeenCalledWith(expect.objectContaining({
            tenantId: 't1',
            userId: null,
            actorType: 'SYSTEM',
            action: 'AGENT_HARNESS_ACCEPTANCE_EXPIRED',
        }));
    });

    it('skips an acceptance another run claimed first', async () => {
        const db = globalDb({
            expired: [expired('a'), expired('b')],
            claimCount: (id) => (id === 'a' ? 0 : 1),
        });
        await reopenExpiredHarnessAcceptances(db as unknown as PrismaClient, NOW);
        expect(mockAppend).toHaveBeenCalledTimes(1);
        expect(mockAppend.mock.calls[0][0].entityId).toBe('b');
    });

    it('never reopens a shortfall for an agent since classed an unregistered identity', async () => {
        const db = globalDb({
            expired: [
                // Unlinked and on record as an unregistered identity: held to no bar.
                expired('u', { tenantId: 't1' }, { registeredAgent: null }),
                // Unlinked in another tenant, on record only as a shadow agent: still reopened.
                expired('s', { tenantId: 't2' }, { registeredAgent: { deletedAt: new Date('2026-01-01') } }),
                // Unlinked in a third tenant with no class finding at all: a shadow agent.
                expired('n', { tenantId: 't3' }, { registeredAgent: null }),
            ],
            classFindings: [
                { tenantId: 't1', sourceRef: 'UNREGISTERED_IDENTITY:scan:u', status: 'OPEN' },
                { tenantId: 't1', sourceRef: 'SHADOW_AGENT:scan:other', status: 'OPEN' },
                { tenantId: 't2', sourceRef: 'SHADOW_AGENT:scan:s', status: 'OPEN' },
            ],
        });

        const reopened = await reopenExpiredHarnessAcceptances(db as unknown as PrismaClient, NOW);

        expect(reopened).toBe(2);
        const classRead = db.finding.findMany.mock.calls[1][0];
        expect(classRead.where.tenantId).toEqual({ in: ['t1', 't2', 't3'] });
        expect(classRead.where.sourceRef.in).toEqual(expect.arrayContaining([
            'SHADOW_AGENT:scan:u', 'UNREGISTERED_IDENTITY:scan:u', 'SHADOW_AGENT:scan:s', 'UNREGISTERED_IDENTITY:scan:n',
        ]));
        const outcomes = Object.fromEntries(mockAppend.mock.calls.map(([e]) => [e.entityId, e.detailsJson.after]));
        expect(outcomes.u).toMatchObject({ stillBelowBar: false, findingId: null });
        expect(outcomes.s.stillBelowBar).toBe(true);
        expect(outcomes.n.stillBelowBar).toBe(true);
        expect(db.finding.create.mock.calls.map(([a]) => a.data.sourceRef).sort()).toEqual([
            'HARNESS_SHORTFALL:scan:n',
            'HARNESS_SHORTFALL:scan:s',
        ]);
    });
});
