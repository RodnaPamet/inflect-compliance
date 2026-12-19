/**
 * org-security-initiative — the cross-workspace reads, unit level.
 *
 * The integration suite links a control in one workspace. These tests cover
 * the paths it does not reach: progress rolled up from risks, tasks and
 * findings in two workspaces at once, a workspace whose read fails (its
 * links count as not done, and the failure is logged), the Link work picker
 * for every entity type, and how linked work is named when an item or a
 * workspace has gone.
 */
const mockPrisma = {
    orgSecurityInitiative: { create: jest.fn(), findFirst: jest.fn(), findMany: jest.fn(), updateMany: jest.fn() },
    orgMembership: { findUnique: jest.fn() },
    tenant: { findFirst: jest.fn(), findMany: jest.fn() },
};
jest.mock('@/lib/prisma', () => ({ __esModule: true, default: mockPrisma, prisma: mockPrisma }));

type TenantDb = {
    control: { findMany: jest.Mock };
    risk: { findMany: jest.Mock };
    task: { findMany: jest.Mock };
    finding: { findMany: jest.Mock };
};
const mockDbs = new Map<string, TenantDb>();
const mockFailing = new Map<string, unknown>();
jest.mock('@/lib/db-context', () => ({
    withTenantDb: async (tenantId: string, fn: (db: unknown) => unknown) => {
        if (mockFailing.has(tenantId)) throw mockFailing.get(tenantId);
        return fn(mockDbs.get(tenantId));
    },
}));

const mockAppendOrgAudit = jest.fn();
jest.mock('@/lib/audit/org-audit-writer', () => ({
    appendOrgAuditEntry: (...args: unknown[]) => mockAppendOrgAudit(...args),
}));

const mockWarn = jest.fn();
jest.mock('@/lib/observability/logger', () => ({
    logger: { warn: (...args: unknown[]) => mockWarn(...args), info: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

import {
    createInitiative,
    changeInitiativeStatus,
    getInitiativeProgress,
    getInitiativesForWidget,
    resolveInitiativeLinks,
    searchLinkCandidates,
} from '@/app-layer/usecases/org-security-initiative';
import type { OrgContext } from '@/app-layer/types';
import type { OrgPermissionSet } from '@/lib/permissions';

function orgCtx(perms: Partial<OrgPermissionSet> = {}): OrgContext {
    return {
        requestId: 'req-1',
        userId: 'user-1',
        organizationId: 'org-1',
        orgSlug: 'acme',
        orgRole: 'ORG_ADMIN',
        permissions: {
            canViewPortfolio: true,
            canDrillDown: true,
            canExportReports: true,
            canManageTenants: true,
            canCreateTenants: true,
            canManageMembers: true,
            canConfigureDashboard: true,
            canSetThreatLevel: true,
            canSetMaturity: true,
            canManageAgentSwitches: true,
            canManageModules: true,
            canManageOwners: false,
            canSwitchEvalNightlies: false,
            ...perms,
        },
    };
}

function tenantDb(rows: Partial<Record<keyof TenantDb, unknown[]>> = {}): TenantDb {
    return {
        control: { findMany: jest.fn().mockResolvedValue(rows.control ?? []) },
        risk: { findMany: jest.fn().mockResolvedValue(rows.risk ?? []) },
        task: { findMany: jest.fn().mockResolvedValue(rows.task ?? []) },
        finding: { findMany: jest.fn().mockResolvedValue(rows.finding ?? []) },
    };
}

beforeEach(() => {
    jest.clearAllMocks();
    mockDbs.clear();
    mockFailing.clear();
});

describe('progress rolled up across workspaces', () => {
    it('counts done risks, tasks and findings in each workspace by their own done statuses', async () => {
        const a = tenantDb({
            risk: [{ status: 'MITIGATED' }, { status: 'OPEN' }],
            task: [{ status: 'RESOLVED' }],
        });
        const b = tenantDb({ finding: [{ status: 'CLOSED' }, { status: 'OPEN' }] });
        mockDbs.set('t-a', a);
        mockDbs.set('t-b', b);

        const progress = await getInitiativeProgress({
            manualProgressPercent: null,
            links: [
                { linkedTenantId: 't-a', entityType: 'RISK', entityId: 'r1' },
                { linkedTenantId: 't-a', entityType: 'RISK', entityId: 'r2' },
                { linkedTenantId: 't-a', entityType: 'TASK', entityId: 'k1' },
                { linkedTenantId: 't-b', entityType: 'FINDING', entityId: 'f1' },
                { linkedTenantId: 't-b', entityType: 'FINDING', entityId: 'f2' },
            ],
        });

        expect(progress).toEqual({ percent: 60, completed: 3, total: 5, manual: false });
        expect(a.risk.findMany).toHaveBeenCalledWith({ where: { id: { in: ['r1', 'r2'] } }, select: { status: true } });
        expect(a.task.findMany).toHaveBeenCalledWith({ where: { id: { in: ['k1'] } }, select: { status: true } });
        expect(a.control.findMany).not.toHaveBeenCalled();
        expect(a.finding.findMany).not.toHaveBeenCalled();
        expect(b.finding.findMany).toHaveBeenCalledWith({ where: { id: { in: ['f1', 'f2'] } }, select: { status: true } });
        expect(b.risk.findMany).not.toHaveBeenCalled();
    });

    it("counts a workspace whose read fails as not done, and logs the failure's message", async () => {
        mockDbs.set('t-a', tenantDb({ risk: [{ status: 'CLOSED' }] }));
        mockFailing.set('t-b', new Error('rls refused'));

        const progress = await getInitiativeProgress({
            manualProgressPercent: null,
            links: [
                { linkedTenantId: 't-a', entityType: 'RISK', entityId: 'r1' },
                { linkedTenantId: 't-b', entityType: 'TASK', entityId: 'k1' },
            ],
        });

        expect(progress).toEqual({ percent: 50, completed: 1, total: 2, manual: false });
        expect(mockWarn).toHaveBeenCalledWith('org-initiative.link_resolution_failed', {
            component: 'org-security-initiative',
            tenantId: 't-b',
            error: 'rls refused',
        });
    });

    it('logs a failure that is not an Error by its string form', async () => {
        mockFailing.set('t-a', 'connection dropped');

        const progress = await getInitiativeProgress({
            manualProgressPercent: null,
            links: [{ linkedTenantId: 't-a', entityType: 'CONTROL', entityId: 'c1' }],
        });

        expect(progress).toEqual({ percent: 0, completed: 0, total: 1, manual: false });
        expect(mockWarn).toHaveBeenCalledWith(
            'org-initiative.link_resolution_failed',
            expect.objectContaining({ error: 'connection dropped' }),
        );
    });

    it('the widget resolves each surfaced row through the same rollup', async () => {
        mockDbs.set('t-a', tenantDb({ task: [{ status: 'CLOSED' }] }));
        mockPrisma.orgSecurityInitiative.findMany.mockResolvedValue([
            {
                id: 'i1',
                title: 'Roll out MFA',
                status: 'IN_PROGRESS',
                ownerUserId: null,
                targetDate: null,
                updatedAt: new Date(),
                manualProgressPercent: null,
                links: [{ linkedTenantId: 't-a', entityType: 'TASK', entityId: 'k1' }],
            },
        ]);

        const widget = await getInitiativesForWidget(orgCtx());

        expect(widget.rows[0]).toMatchObject({
            id: 'i1',
            targetDate: null,
            progress: { percent: 100, completed: 1, total: 1, manual: false },
            linkCount: 1,
            tenantSpan: 1,
        });
    });
});

describe('the Link work picker', () => {
    beforeEach(() => {
        mockPrisma.tenant.findFirst.mockResolvedValue({ id: 't-a' });
    });

    it('lists risks by title, and narrows by the search text', async () => {
        const db = tenantDb({ risk: [{ id: 'r1', title: 'Data loss' }] });
        mockDbs.set('t-a', db);

        await expect(
            searchLinkCandidates(orgCtx(), { tenantId: 't-a', entityType: 'RISK', q: '  loss ' }),
        ).resolves.toEqual([{ id: 'r1', name: 'Data loss' }]);
        expect(db.risk.findMany).toHaveBeenCalledWith(
            expect.objectContaining({
                where: { tenantId: 't-a', deletedAt: null, title: { contains: 'loss', mode: 'insensitive' } },
                take: 20,
            }),
        );
    });

    it('lists every risk when the search is empty', async () => {
        const db = tenantDb({ risk: [] });
        mockDbs.set('t-a', db);

        await searchLinkCandidates(orgCtx(), { tenantId: 't-a', entityType: 'RISK', q: '   ' });

        expect(db.risk.findMany).toHaveBeenCalledWith(
            expect.objectContaining({ where: { tenantId: 't-a', deletedAt: null } }),
        );
    });

    it('names a task by its key when it has one, and searches title and key', async () => {
        const db = tenantDb({
            task: [
                { id: 'k1', title: 'Enable MFA', key: 'TSK-4' },
                { id: 'k2', title: 'Untracked chore', key: null },
            ],
        });
        mockDbs.set('t-a', db);

        await expect(
            searchLinkCandidates(orgCtx(), { tenantId: 't-a', entityType: 'TASK', q: 'mfa' }),
        ).resolves.toEqual([
            { id: 'k1', name: 'TSK-4 · Enable MFA' },
            { id: 'k2', name: 'Untracked chore' },
        ]);
        const contains = { contains: 'mfa', mode: 'insensitive' };
        expect(db.task.findMany).toHaveBeenCalledWith(
            expect.objectContaining({
                where: { tenantId: 't-a', deletedAt: null, OR: [{ title: contains }, { key: contains }] },
            }),
        );
    });

    it('lists every task when the search is empty', async () => {
        const db = tenantDb({ task: [] });
        mockDbs.set('t-a', db);

        await searchLinkCandidates(orgCtx(), { tenantId: 't-a', entityType: 'TASK', q: '' });

        expect(db.task.findMany).toHaveBeenCalledWith(
            expect.objectContaining({ where: { tenantId: 't-a', deletedAt: null } }),
        );
    });

    it('lists findings by title, with and without a search', async () => {
        const db = tenantDb({ finding: [{ id: 'f1', title: 'Weak passwords' }] });
        mockDbs.set('t-a', db);

        await expect(
            searchLinkCandidates(orgCtx(), { tenantId: 't-a', entityType: 'FINDING', q: 'weak' }),
        ).resolves.toEqual([{ id: 'f1', name: 'Weak passwords' }]);
        expect(db.finding.findMany).toHaveBeenLastCalledWith(
            expect.objectContaining({
                where: { tenantId: 't-a', deletedAt: null, title: { contains: 'weak', mode: 'insensitive' } },
            }),
        );

        await searchLinkCandidates(orgCtx(), { tenantId: 't-a', entityType: 'FINDING', q: '' });
        expect(db.finding.findMany).toHaveBeenLastCalledWith(
            expect.objectContaining({ where: { tenantId: 't-a', deletedAt: null } }),
        );
    });

    it('lists every control when the search is empty, named by code when it has one', async () => {
        const db = tenantDb({
            control: [
                { id: 'c1', name: 'Access policy', code: 'A.5.15' },
                { id: 'c2', name: 'Backups', code: null },
            ],
        });
        mockDbs.set('t-a', db);

        await expect(
            searchLinkCandidates(orgCtx(), { tenantId: 't-a', entityType: 'CONTROL', q: '' }),
        ).resolves.toEqual([
            { id: 'c1', name: 'A.5.15 · Access policy' },
            { id: 'c2', name: 'Backups' },
        ]);
        expect(db.control.findMany).toHaveBeenCalledWith(
            expect.objectContaining({ where: { tenantId: 't-a', deletedAt: null } }),
        );
    });

    it('refuses a workspace outside the organization before reading anything', async () => {
        mockPrisma.tenant.findFirst.mockResolvedValue(null);

        await expect(
            searchLinkCandidates(orgCtx(), { tenantId: 't-other', entityType: 'RISK', q: '' }),
        ).rejects.toThrow('Linked work must belong to a workspace in this organization.');
    });
});

describe('naming linked work', () => {
    it('returns nothing for an initiative with no links, without reading a workspace', async () => {
        await expect(resolveInitiativeLinks(orgCtx(), [])).resolves.toEqual([]);
        expect(mockPrisma.tenant.findMany).not.toHaveBeenCalled();
    });

    it('names tasks by key, findings by title, and leaves out what is gone', async () => {
        mockPrisma.tenant.findMany.mockResolvedValue([{ id: 't-a', name: 'Sofia', slug: 'sofia' }]);
        const db = tenantDb({
            task: [
                { id: 'k1', title: 'Enable MFA', key: 'TSK-4' },
                { id: 'k2', title: 'Rotate keys', key: null },
            ],
            finding: [{ id: 'f1', title: 'Weak passwords' }],
        });
        mockDbs.set('t-a', db);

        const resolved = await resolveInitiativeLinks(orgCtx(), [
            { id: 'l1', linkedTenantId: 't-a', entityType: 'TASK', entityId: 'k1' },
            { id: 'l2', linkedTenantId: 't-a', entityType: 'TASK', entityId: 'k2' },
            { id: 'l3', linkedTenantId: 't-a', entityType: 'FINDING', entityId: 'f1' },
            { id: 'l4', linkedTenantId: 't-a', entityType: 'FINDING', entityId: 'f-gone' },
            { id: 'l5', linkedTenantId: 't-left', entityType: 'RISK', entityId: 'r1' },
        ]);

        expect(resolved).toEqual([
            { id: 'l1', entityType: 'TASK', entityId: 'k1', linkedTenantId: 't-a', workspaceName: 'Sofia', name: 'TSK-4 · Enable MFA', href: '/t/sofia/tasks/k1' },
            { id: 'l2', entityType: 'TASK', entityId: 'k2', linkedTenantId: 't-a', workspaceName: 'Sofia', name: 'Rotate keys', href: '/t/sofia/tasks/k2' },
            { id: 'l3', entityType: 'FINDING', entityId: 'f1', linkedTenantId: 't-a', workspaceName: 'Sofia', name: 'Weak passwords', href: '/t/sofia/findings?finding=f1' },
            { id: 'l4', entityType: 'FINDING', entityId: 'f-gone', linkedTenantId: 't-a', workspaceName: 'Sofia', name: null, href: null },
            { id: 'l5', entityType: 'RISK', entityId: 'r1', linkedTenantId: 't-left', workspaceName: null, name: null, href: null },
        ]);
        expect(db.task.findMany).toHaveBeenCalledWith(
            expect.objectContaining({ where: { tenantId: 't-a', id: { in: ['k1', 'k2'] }, deletedAt: null } }),
        );
        expect(db.finding.findMany).toHaveBeenCalledWith(
            expect.objectContaining({ where: { tenantId: 't-a', id: { in: ['f1', 'f-gone'] }, deletedAt: null } }),
        );
    });

    it("still lists a workspace's links when its read fails, unnamed, and logs it", async () => {
        mockPrisma.tenant.findMany.mockResolvedValue([{ id: 't-a', name: 'Sofia', slug: 'sofia' }]);
        mockFailing.set('t-a', new Error('timeout'));

        const resolved = await resolveInitiativeLinks(orgCtx(), [
            { id: 'l1', linkedTenantId: 't-a', entityType: 'CONTROL', entityId: 'c1' },
        ]);

        expect(resolved).toEqual([
            { id: 'l1', entityType: 'CONTROL', entityId: 'c1', linkedTenantId: 't-a', workspaceName: 'Sofia', name: null, href: null },
        ]);
        expect(mockWarn).toHaveBeenCalledWith('org-initiative.link_label_failed', {
            component: 'org-security-initiative',
            tenantId: 't-a',
            error: 'timeout',
        });
    });

    it('logs a label failure that is not an Error by its string form', async () => {
        mockPrisma.tenant.findMany.mockResolvedValue([{ id: 't-a', name: 'Sofia', slug: 'sofia' }]);
        mockFailing.set('t-a', 'socket hang up');

        await resolveInitiativeLinks(orgCtx(), [
            { id: 'l1', linkedTenantId: 't-a', entityType: 'RISK', entityId: 'r1' },
        ]);

        expect(mockWarn).toHaveBeenCalledWith(
            'org-initiative.link_label_failed',
            expect.objectContaining({ error: 'socket hang up' }),
        );
    });
});

describe('writes', () => {
    it('refuses an initiative with no title at all', async () => {
        await expect(
            createInitiative(orgCtx(), { title: undefined as unknown as string }),
        ).rejects.toThrow('A title is required.');
        expect(mockPrisma.orgSecurityInitiative.create).not.toHaveBeenCalled();
    });

    it('still creates the initiative when its audit row cannot be written, and logs why', async () => {
        mockPrisma.orgSecurityInitiative.create.mockResolvedValue({ id: 'i1' });
        mockAppendOrgAudit.mockRejectedValue(new Error('chain locked'));

        await expect(createInitiative(orgCtx(), { title: 'Achieve SOC 2' })).resolves.toEqual({ id: 'i1' });
        expect(mockWarn).toHaveBeenCalledWith('org-initiative.audit_emit_failed', {
            component: 'org-security-initiative',
            action: 'ORG_INITIATIVE_CREATED',
            error: 'chain locked',
        });
    });

    it('logs an audit failure that is not an Error by its string form', async () => {
        const existing = { id: 'i1', status: 'IN_PROGRESS', startedAt: new Date('2026-01-01'), links: [] };
        mockPrisma.orgSecurityInitiative.findFirst.mockResolvedValue(existing);
        mockPrisma.orgSecurityInitiative.updateMany.mockResolvedValue({ count: 1 });
        mockAppendOrgAudit.mockRejectedValue('audit offline');

        await changeInitiativeStatus(orgCtx(), 'i1', 'BLOCKED');

        expect(mockWarn).toHaveBeenCalledWith('org-initiative.audit_emit_failed', {
            component: 'org-security-initiative',
            action: 'ORG_INITIATIVE_STATUS_CHANGED',
            error: 'audit offline',
        });
    });
});
