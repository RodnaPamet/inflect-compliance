/* eslint-disable @typescript-eslint/no-explicit-any -- standard
 * test-mock pattern; per-line typing has poor cost/benefit ratio. */

/**
 * Branch-level tests for `src/app-layer/usecases/asset.ts`, beside
 * `asset-usecase.test.ts` (which covers the main paths).
 *
 * The arms here are the ones a list, an edit or an import takes when a
 * value is left out or arrives in an unusual shape:
 *   - the list rollup folding a CVE with no CVSS severity, a scanner
 *     finding with no asset and an unknown severity label;
 *   - the KPI counts read;
 *   - create and update deriving criticality from given, stored or
 *     default C/I/A values, and the three-state retention date;
 *   - the assignment bell's fallback label and a non-Error failure;
 *   - the bulk import's empty names, owners who are not members, and an
 *     import that leaves nothing to write.
 */

const mockDb = {
    asset: { findMany: jest.fn(), createManyAndReturn: jest.fn() },
    tenantMembership: {
        findFirst: jest.fn(),
        findMany: jest.fn(),
    },
    assetKeySequence: { upsert: jest.fn() },
    assetRiskLink: { count: jest.fn() },
    controlAsset: { count: jest.fn() },
    assetVulnerability: {
        count: jest.fn(),
        findFirst: jest.fn(),
        groupBy: jest.fn(),
        findMany: jest.fn(),
    },
    scannerFinding: {
        count: jest.fn(),
        groupBy: jest.fn(),
        findMany: jest.fn(),
    },
} as any;

jest.mock('@/lib/db-context', () => ({
    runInTenantContext: jest.fn(async (_ctx: any, fn: (db: any) => any) => fn(mockDb)),
}));

jest.mock('@/app-layer/repositories/AssetRepository', () => ({
    AssetRepository: {
        list: jest.fn(),
        kpiCounts: jest.fn(),
        getById: jest.fn(),
        findLiveByName: jest.fn(),
        create: jest.fn(),
        update: jest.fn(),
    },
}));

jest.mock('@/app-layer/repositories/TaskRepository', () => ({
    TaskRepository: { countLinkedToEntities: jest.fn() },
}));

jest.mock('@/app-layer/events/audit', () => ({ logEvent: jest.fn() }));

jest.mock('@/lib/cache/list-cache', () => ({
    bumpEntityCacheVersion: jest.fn(),
    bumpTenantCacheVersion: jest.fn(),
}));

jest.mock('@/app-layer/notifications/assignment', () => ({
    createAssignmentNotification: jest.fn(),
}));

const mockWarn = jest.fn();
jest.mock('@/lib/observability', () => ({
    logger: { warn: (...a: unknown[]) => mockWarn(...a), error: jest.fn(), info: jest.fn(), debug: jest.fn() },
}));

import { AssetRepository } from '@/app-layer/repositories/AssetRepository';
import { TaskRepository } from '@/app-layer/repositories/TaskRepository';
import { logEvent } from '@/app-layer/events/audit';
import { createAssignmentNotification } from '@/app-layer/notifications/assignment';
import { criticalityToEnum } from '@/lib/asset-criticality';
import {
    listAssets,
    listAssetKpiCounts,
    getAsset,
    createAsset,
    updateAsset,
    bulkImportAssets,
} from '@/app-layer/usecases/asset';
import { makeRequestContext } from '../helpers/make-context';

const repo = AssetRepository as unknown as Record<string, jest.Mock>;
const countLinked = TaskRepository.countLinkedToEntities as unknown as jest.Mock;

beforeEach(() => {
    jest.clearAllMocks();
    countLinked.mockResolvedValue(new Map());
    mockDb.assetVulnerability.groupBy.mockResolvedValue([]);
    mockDb.assetVulnerability.findMany.mockResolvedValue([]);
    mockDb.assetVulnerability.count.mockResolvedValue(0);
    mockDb.assetVulnerability.findFirst.mockResolvedValue(null);
    mockDb.scannerFinding.groupBy.mockResolvedValue([]);
    mockDb.scannerFinding.findMany.mockResolvedValue([]);
    mockDb.scannerFinding.count.mockResolvedValue(0);
    mockDb.assetRiskLink.count.mockResolvedValue(0);
    mockDb.controlAsset.count.mockResolvedValue(0);
    mockDb.tenantMembership.findFirst.mockResolvedValue({ userId: 'member-1' });
    repo.findLiveByName.mockResolvedValue(null);
});

describe('listAssets — row rollups', () => {
    it('gives every row empty rollups without reading when the page is empty', async () => {
        repo.list.mockResolvedValue([]);
        const rows = await listAssets(makeRequestContext('READER'));
        expect(rows).toEqual([]);
        expect(countLinked).not.toHaveBeenCalled();
        expect(mockDb.assetVulnerability.groupBy).not.toHaveBeenCalled();
    });

    it('folds a CVE with no severity, unknown scanner labels and a finding with no asset', async () => {
        repo.list.mockResolvedValue([{ id: 'a1' }, { id: 'a2' }, { id: 'a3' }, { id: 'a4' }]);
        countLinked.mockResolvedValue(new Map([['a1', { total: 3, done: 1 }]]));
        mockDb.assetVulnerability.groupBy.mockResolvedValue([
            { assetId: 'a1', _count: { _all: 2 } },
            { assetId: 'a2', _count: { _all: 1 } },
        ]);
        mockDb.assetVulnerability.findMany.mockResolvedValue([
            // A CVE row with no CVE record at all, and one whose CVE carries
            // no CVSS severity: both read as "no severity" before the fold.
            { assetId: 'a1', cve: null },
            { assetId: 'a2', cve: { cvssSeverity: 'HIGH' } },
        ]);
        mockDb.scannerFinding.groupBy.mockResolvedValue([
            { assetId: 'a1', _count: { _all: 4 } },
            // A finding not resolved to an asset is left out of the counts.
            { assetId: null, _count: { _all: 9 } },
        ]);
        mockDb.scannerFinding.findMany.mockResolvedValue([
            { assetId: null, severity: 'CRITICAL' },
            // An unranked label on a row with nothing yet stays the label.
            { assetId: 'a1', severity: 'INFO' },
            // A ranked label beats an unranked one.
            { assetId: 'a1', severity: 'LOW' },
            // A lower label does not replace a higher one already held.
            { assetId: 'a2', severity: 'MEDIUM' },
            // A finding on an asset no CVE row named starts from nothing.
            { assetId: 'a3', severity: 'CRITICAL' },
        ]);

        const rows = await listAssets(makeRequestContext('READER'));
        const byId = Object.fromEntries(rows.map((r: any) => [r.id, r]));

        expect(byId.a1).toMatchObject({ taskTotal: 3, taskDone: 1, openVulnCount: 6, maxVulnSeverity: 'LOW' });
        expect(byId.a2).toMatchObject({ taskTotal: 0, taskDone: 0, openVulnCount: 1, maxVulnSeverity: 'HIGH' });
        expect(byId.a3).toMatchObject({ openVulnCount: 0, maxVulnSeverity: 'CRITICAL' });
        expect(byId.a4).toMatchObject({ openVulnCount: 0, maxVulnSeverity: null });
    });

    it('keeps the first unranked label when two unranked labels meet', async () => {
        repo.list.mockResolvedValue([{ id: 'a1' }]);
        mockDb.assetVulnerability.findMany.mockResolvedValue([{ assetId: 'a1', cve: { cvssSeverity: 'NONE' } }]);
        mockDb.scannerFinding.findMany.mockResolvedValue([{ assetId: 'a1', severity: 'INFO' }]);
        const [row] = await listAssets(makeRequestContext('READER'));
        expect(row.maxVulnSeverity).toBe('NONE');
    });
});

describe('listAssetKpiCounts', () => {
    it('reads the counts through the repository with the filters', async () => {
        repo.kpiCounts.mockResolvedValue({ total: 4, active: 3, retired: 1, critical: 2 });
        const ctx = makeRequestContext('READER');
        const filters = { status: 'ACTIVE' } as any;
        await expect(listAssetKpiCounts(ctx, filters)).resolves.toEqual({ total: 4, active: 3, retired: 1, critical: 2 });
        expect(repo.kpiCounts).toHaveBeenCalledWith(mockDb, ctx, filters);
    });

    it('refuses a context that cannot read', async () => {
        const ctx = makeRequestContext('READER', { permissions: { canRead: false } as any });
        await expect(listAssetKpiCounts(ctx)).rejects.toThrow();
        expect(repo.kpiCounts).not.toHaveBeenCalled();
    });
});

describe('getAsset — vulnerability rollup', () => {
    it('folds every scanner severity into the CVE maximum', async () => {
        repo.getById.mockResolvedValue({ id: 'a1', name: 'DB' });
        mockDb.assetVulnerability.findFirst.mockResolvedValue({ cve: { cvssSeverity: 'MEDIUM', cvssScore: 5.1 } });
        mockDb.assetVulnerability.count.mockResolvedValue(1);
        mockDb.scannerFinding.count.mockResolvedValue(2);
        mockDb.scannerFinding.findMany.mockResolvedValue([{ severity: 'LOW' }, { severity: 'HIGH' }]);
        countLinked.mockResolvedValue(new Map([['a1', { total: 5, done: 2 }]]));

        const asset = await getAsset(makeRequestContext('READER'), 'a1');
        expect(asset.rollups).toEqual({
            risks: { count: 0 },
            controls: { count: 0 },
            vulnerabilities: { openCount: 3, maxSeverity: 'HIGH', maxScore: 5.1 },
            tasks: { openCount: 3, total: 5 },
        });
    });

    it('reads no severity or score when the top CVE has no CVE record', async () => {
        repo.getById.mockResolvedValue({ id: 'a1', name: 'DB' });
        mockDb.assetVulnerability.findFirst.mockResolvedValue({ cve: null });
        const asset = await getAsset(makeRequestContext('READER'), 'a1');
        expect(asset.rollups.vulnerabilities).toEqual({ openCount: 0, maxSeverity: null, maxScore: null });
        expect(asset.rollups.tasks).toEqual({ openCount: 0, total: 0 });
    });
});

describe('createAsset — derived fields', () => {
    beforeEach(() => {
        repo.create.mockImplementation(async (_db: unknown, _ctx: unknown, data: any) => ({ id: 'new', ...data }));
    });

    it('derives criticality from the given C/I/A and keeps the status and retention date', async () => {
        await createAsset(makeRequestContext('EDITOR'), {
            name: 'Payroll',
            type: 'APPLICATION' as any,
            status: 'RETIRED',
            confidentiality: 5,
            integrity: 1,
            availability: 2,
            retentionUntil: '2027-03-01',
        });
        const data = repo.create.mock.calls[0][2];
        expect(data.status).toBe('RETIRED');
        expect(data.criticality).toBe(criticalityToEnum(5, 1, 2));
        expect(data.retentionUntil).toEqual(new Date('2027-03-01'));
        expect(data.ownerUserId).toBeNull();
    });

    it('defaults every missing dimension to 3 and writes no status or retention date', async () => {
        await createAsset(makeRequestContext('EDITOR'), { name: 'Laptop', type: 'HARDWARE' as any });
        const data = repo.create.mock.calls[0][2];
        expect(data).not.toHaveProperty('status');
        expect(data.criticality).toBe(criticalityToEnum(3, 3, 3));
        expect(data.retentionUntil).toBeNull();
        expect(mockDb.tenantMembership.findFirst).not.toHaveBeenCalled();
    });
});

describe('updateAsset — derived fields', () => {
    beforeEach(() => {
        repo.update.mockImplementation(async (_db: unknown, _ctx: unknown, id: string, data: any) => ({
            id,
            name: data.name ?? 'Existing',
            ownerUserId: null,
            ...data,
        }));
    });

    it('takes each dimension from the edit, then the stored row, then 3', async () => {
        repo.getById.mockResolvedValue({ id: 'a1', name: 'DB', confidentiality: 4, integrity: null, availability: 2, ownerUserId: null });
        await updateAsset(makeRequestContext('EDITOR'), 'a1', { availability: 5 });
        const data = repo.update.mock.calls[0][3];
        // C from the stored row (4), I has neither so defaults to 3, A from the edit (5).
        expect(data.criticality).toBe(criticalityToEnum(4, 3, 5));
    });

    it('prefers the edited confidentiality and integrity over the stored ones', async () => {
        repo.getById.mockResolvedValue({ id: 'a1', name: 'DB', confidentiality: 1, integrity: 1, availability: 1, ownerUserId: null });
        await updateAsset(makeRequestContext('EDITOR'), 'a1', { confidentiality: 5, integrity: 4 });
        expect(repo.update.mock.calls[0][3].criticality).toBe(criticalityToEnum(5, 4, 1));
    });

    it('defaults every dimension to 3 when the asset was not found before the write', async () => {
        repo.getById.mockResolvedValue(null);
        await updateAsset(makeRequestContext('EDITOR'), 'a1', { status: 'ACTIVE' });
        expect(repo.update.mock.calls[0][3].criticality).toBe(criticalityToEnum(3, 3, 3));
    });

    it('writes a cleared text field as null whether it arrives as null or blank', async () => {
        repo.getById.mockResolvedValue({ id: 'a1', name: 'DB', ownerUserId: null });
        await updateAsset(makeRequestContext('EDITOR'), 'a1', {
            classification: null,
            location: '   ',
            vendor: 'Acme',
        });
        const data = repo.update.mock.calls[0][3];
        expect(data.classification).toBeNull();
        expect(data.location).toBeNull();
        expect(data.vendor).toBe('Acme');
        expect(data.owner).toBeUndefined();
    });

    it.each([
        ['leaves the retention date untouched when it is not sent', undefined, undefined],
        ['clears the retention date when it is sent blank', '', null],
        ['writes the retention date when it is sent', '2028-01-31', new Date('2028-01-31')],
    ])('%s', async (_label, sent, written) => {
        repo.getById.mockResolvedValue({ id: 'a1', name: 'DB', ownerUserId: null });
        await updateAsset(makeRequestContext('EDITOR'), 'a1', { retentionUntil: sent as string | undefined });
        expect(repo.update.mock.calls[0][3].retentionUntil).toEqual(written);
    });

    it('names an asset with no name "(untitled)" in the assignment bell', async () => {
        repo.getById.mockResolvedValue({ id: 'a1', name: 'DB', ownerUserId: null });
        repo.update.mockResolvedValue({ id: 'a1', name: null, ownerUserId: 'member-1' });
        await updateAsset(makeRequestContext('EDITOR'), 'a1', { ownerUserId: 'member-1' });
        expect(createAssignmentNotification).toHaveBeenCalledWith(
            mockDb,
            'ASSET_ASSIGNED',
            expect.objectContaining({ entityLabel: '(untitled)', assigneeUserId: 'member-1' }),
        );
    });

    it('logs a bell failure that is not an Error and still answers the update', async () => {
        repo.getById.mockResolvedValue({ id: 'a1', name: 'DB', ownerUserId: null });
        repo.update.mockResolvedValue({ id: 'a1', name: 'DB', ownerUserId: 'member-1' });
        (createAssignmentNotification as jest.Mock).mockRejectedValueOnce('bell down');
        const updated = await updateAsset(makeRequestContext('EDITOR'), 'a1', { ownerUserId: 'member-1' });
        expect(updated.ownerUserId).toBe('member-1');
        expect(mockWarn).toHaveBeenCalledWith(
            'failed to create asset-assigned notification',
            expect.objectContaining({ assetId: 'a1', error: 'bell down' }),
        );
    });

    it('sends no bell when the context names no workspace slug', async () => {
        repo.getById.mockResolvedValue({ id: 'a1', name: 'DB', ownerUserId: null });
        repo.update.mockResolvedValue({ id: 'a1', name: 'DB', ownerUserId: 'member-1' });
        await updateAsset(makeRequestContext('EDITOR', { tenantSlug: undefined }), 'a1', { ownerUserId: 'member-1' });
        expect(createAssignmentNotification).not.toHaveBeenCalled();
    });
});

describe('bulkImportAssets — row preparation', () => {
    beforeEach(() => {
        mockDb.asset.findMany.mockResolvedValue([{ name: 'Existing DB' }]);
        mockDb.tenantMembership.findMany.mockResolvedValue([
            { userId: 'u-full', user: { name: ' Dana Petrova ', email: 'Dana@Example.com' } },
            // A member with no account record, and one with neither a name
            // nor an address, resolve nothing by text but are still members.
            { userId: 'u-none', user: null },
            { userId: 'u-blank', user: { name: null, email: null } },
            { userId: 'u-mail', user: { name: '', email: 'ops@example.com' } },
        ]);
        mockDb.assetKeySequence.upsert.mockImplementation(async (args: any) => ({ lastValue: 10 + args.update.lastValue.increment }));
        mockDb.asset.createManyAndReturn.mockImplementation(async ({ data }: any) =>
            data.map((d: any, i: number) => ({ id: `new-${i}`, ...d })),
        );
    });

    it('reports a missing or blank name as an error and writes nothing when no row survives', async () => {
        const result = await bulkImportAssets(makeRequestContext('EDITOR'), [
            { name: '   ', type: 'HARDWARE' as any },
            { name: undefined as unknown as string, type: 'HARDWARE' as any },
            { name: 'existing db', type: 'HARDWARE' as any },
        ]);
        expect(result).toEqual({
            created: 0,
            skipped: 1,
            createdIds: [],
            errors: [
                { row: 1, name: '   ', message: 'Name is required' },
                { row: 2, name: '', message: 'Name is required' },
            ],
            skippedRows: [{ row: 3, name: 'existing db', reason: 'existing' }],
        });
        expect(mockDb.assetKeySequence.upsert).not.toHaveBeenCalled();
        expect(mockDb.asset.createManyAndReturn).not.toHaveBeenCalled();
    });

    it('resolves owners, drops a non-member id, keeps status and retention, and numbers the keys', async () => {
        const result = await bulkImportAssets(makeRequestContext('EDITOR'), [
            // An explicit owner id who is a member is kept as given.
            { name: 'Router', type: 'HARDWARE' as any, ownerUserId: 'u-none', owner: 'ignored text' },
            // An id that is not a member is dropped; the text then resolves.
            { name: 'Switch', type: 'HARDWARE' as any, ownerUserId: 'stranger', owner: 'dana petrova' },
            // An address resolves case-insensitively.
            { name: 'Firewall', type: 'HARDWARE' as any, owner: ' OPS@example.com ' },
            // Text that matches no one is kept as the free-text owner.
            { name: 'Printer', type: 'HARDWARE' as any, owner: 'Facilities' },
            // A status, a retention date and explicit C/I/A are written.
            {
                name: 'Ledger',
                type: 'APPLICATION' as any,
                status: 'RETIRED',
                retentionUntil: '2030-12-31',
                confidentiality: 5,
                integrity: 4,
                availability: 1,
            },
            // Repeated in the file: skipped as a duplicate.
            { name: 'ROUTER', type: 'HARDWARE' as any },
        ]);

        expect(result.created).toBe(5);
        expect(result.createdIds).toEqual(['new-0', 'new-1', 'new-2', 'new-3', 'new-4']);
        expect(result.skippedRows).toEqual([{ row: 6, name: 'ROUTER', reason: 'duplicateInFile' }]);

        const data = mockDb.asset.createManyAndReturn.mock.calls[0][0].data;
        expect(data.map((d: any) => d.key)).toEqual(['AST-11', 'AST-12', 'AST-13', 'AST-14', 'AST-15']);
        expect(data[0]).toMatchObject({ ownerUserId: 'u-none', owner: 'ignored text' });
        expect(data[1]).toMatchObject({ ownerUserId: 'u-full', owner: undefined });
        expect(data[2]).toMatchObject({ ownerUserId: 'u-mail', owner: undefined });
        expect(data[3]).toMatchObject({ ownerUserId: null, owner: 'Facilities' });
        expect(data[4]).toMatchObject({
            status: 'RETIRED',
            retentionUntil: new Date('2030-12-31'),
            criticality: criticalityToEnum(5, 4, 1),
        });
        expect(data[0]).not.toHaveProperty('status');
        expect(data[0].retentionUntil).toBeNull();
        expect(data[0].criticality).toBe(criticalityToEnum(3, 3, 3));
        expect(logEvent).toHaveBeenCalledTimes(5);
    });

    it('drops a non-member id with no text owner to fall back on', async () => {
        await bulkImportAssets(makeRequestContext('EDITOR'), [
            { name: 'Kiosk', type: 'HARDWARE' as any, ownerUserId: 'stranger' },
        ]);
        const [row] = mockDb.asset.createManyAndReturn.mock.calls[0][0].data;
        expect(row.ownerUserId).toBeNull();
        expect(row.owner).toBeUndefined();
    });
});
