/**
 * How an audit pack names its items when snapshots are missing, how a freeze
 * snapshots each item type (found or gone), how the Statement of Applicability
 * attachment falls back on thin data, and how the default pack and export read
 * a framework or snapshot that is not there.
 */
jest.mock('@/app-layer/events/audit', () => ({ logEvent: jest.fn().mockResolvedValue(undefined) }));
jest.mock('@/lib/cache/list-cache', () => ({ bumpEntityCacheVersion: jest.fn().mockResolvedValue(undefined) }));
const mockGetSoA = jest.fn();
jest.mock('@/app-layer/usecases/soa', () => ({
    getSoA: (...args: unknown[]) => mockGetSoA(...args),
}));
const mockWarn = jest.fn();
jest.mock('@/lib/observability/logger', () => ({
    logger: { warn: (...args: unknown[]) => mockWarn(...args), info: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

const mockTdb = {
    auditPack: { findFirst: jest.fn(), update: jest.fn(), updateMany: jest.fn() },
    auditPackItem: { createMany: jest.fn(), update: jest.fn(), upsert: jest.fn() },
    auditCycle: { findFirst: jest.fn() },
    framework: { findFirst: jest.fn() },
    controlRequirementLink: { findMany: jest.fn() },
    control: { findMany: jest.fn() },
    policy: { findMany: jest.fn() },
    evidence: { findMany: jest.fn() },
    task: { findMany: jest.fn() },
};
jest.mock('@/lib/db-context', () => ({
    runInTenantContext: jest.fn(async (_ctx: unknown, fn: (db: unknown) => unknown) => fn(mockTdb)),
}));

import { makeRequestContext } from '../../helpers/make-context';
import {
    addAuditPackItems,
    exportAuditPack,
    freezeAuditPack,
    getAuditPack,
    previewDefaultPack,
} from '@/app-layer/usecases/audit-readiness/packs';

const ctx = () => makeRequestContext('ADMIN', { tenantId: 'tenant-1', userId: 'admin-1' });

beforeEach(() => {
    jest.clearAllMocks();
    for (const model of Object.values(mockTdb)) {
        for (const fn of Object.values(model)) (fn as jest.Mock).mockReset();
    }
    mockGetSoA.mockReset();
    mockTdb.control.findMany.mockResolvedValue([]);
    mockTdb.policy.findMany.mockResolvedValue([]);
    mockTdb.evidence.findMany.mockResolvedValue([]);
    mockTdb.task.findMany.mockResolvedValue([]);
});

function item(id: string, entityType: string, entityId: string, snapshotJson: string | null) {
    return { id, entityType, entityId, snapshotJson, sortOrder: 0 };
}

describe('getAuditPack — the names of items whose snapshot names nothing', () => {
    it('reads each row-backed type by id, a control by code else name, and leaves an unknown row unnamed', async () => {
        mockTdb.auditPack.findFirst.mockResolvedValue({
            id: 'p-1',
            status: 'DRAFT',
            cycle: null,
            items: [
                item('i-ctl', 'CONTROL', 'c-1', null),
                item('i-ev', 'EVIDENCE', 'e-1', '{}'),
                item('i-iss', 'ISSUE', 't-1', '{}'),
                item('i-gone', 'POLICY', 'p-gone', '{}'),
            ],
        });
        mockTdb.control.findMany.mockResolvedValue([{ id: 'c-1', code: null, name: 'Access reviews' }]);
        mockTdb.evidence.findMany.mockResolvedValue([{ id: 'e-1', title: 'Q3 export' }]);
        mockTdb.task.findMany.mockResolvedValue([{ id: 't-1', title: 'Rotate keys' }]);
        mockTdb.policy.findMany.mockResolvedValue([]);

        const pack = await getAuditPack(ctx(), 'p-1');

        expect(pack.items.map((it) => [it.id, it.displayName])).toEqual([
            ['i-ctl', 'Access reviews'],
            ['i-ev', 'Q3 export'],
            ['i-iss', 'Rotate keys'],
            ['i-gone', null],
        ]);
        expect(pack.cycle).toBeNull();
        expect(mockTdb.framework.findFirst).not.toHaveBeenCalled();
    });

    it('a pack read without items, on a cycle with no framework key, has no items and no framework name', async () => {
        mockTdb.auditPack.findFirst.mockResolvedValue({
            id: 'p-1',
            status: 'DRAFT',
            cycle: { id: 'cy-1', frameworkKey: '' },
        });

        const pack = await getAuditPack(ctx(), 'p-1');

        expect(pack.items).toEqual([]);
        expect(pack.cycle).toEqual({ id: 'cy-1', frameworkKey: '', frameworkName: null });
        expect(mockTdb.framework.findFirst).not.toHaveBeenCalled();
        expect(mockTdb.control.findMany).not.toHaveBeenCalled();
    });
});

describe('addAuditPackItems — what is stored for each item', () => {
    beforeEach(() => {
        mockTdb.auditPack.findFirst.mockResolvedValue({ id: 'p-1', status: 'DRAFT' });
        mockTdb.auditPack.updateMany.mockResolvedValue({ count: 1 });
        mockTdb.auditPackItem.createMany.mockResolvedValue({ count: 1 });
    });

    it('refuses a control id this tenant does not hold, by name, and inserts nothing', async () => {
        await expect(
            addAuditPackItems(ctx(), 'p-1', [{ entityType: 'CONTROL', entityId: 'c-foreign' }]),
        ).rejects.toMatchObject({
            status: 400,
            message: 'CONTROL c-foreign not found in this tenant',
            details: { reason: 'PACK_ITEM_REF_INVALID' },
        });
        expect(mockTdb.auditPackItem.createMany).not.toHaveBeenCalled();
    });

    it('a computed item given no snapshot stores "{}", and a given sort order is kept', async () => {
        await addAuditPackItems(ctx(), 'p-1', [{ entityType: 'READINESS_REPORT', entityId: 'r-1', sortOrder: 4 }]);

        expect(mockTdb.auditPackItem.createMany.mock.calls[0][0].data).toEqual([
            {
                tenantId: 'tenant-1',
                auditPackId: 'p-1',
                entityType: 'READINESS_REPORT',
                entityId: 'r-1',
                snapshotJson: '{}',
                sortOrder: 4,
            },
        ]);
    });
});

describe('freezeAuditPack — the snapshot of each item type', () => {
    function draft(items: unknown[], frameworkKey: string | null = null) {
        mockTdb.auditPack.updateMany.mockResolvedValue({ count: 1 });
        mockTdb.auditPack.findFirst.mockResolvedValue({
            id: 'p-1',
            status: 'DRAFT',
            items,
            _count: { items: items.length },
            cycle: frameworkKey === null ? null : { frameworkKey },
        });
        mockTdb.auditPack.update.mockResolvedValue({ id: 'p-1', status: 'FROZEN' });
    }
    const snapshotOf = (itemId: string) => {
        const call = mockTdb.auditPackItem.update.mock.calls.find((c) => c[0].where.id === itemId);
        return JSON.parse(call?.[0].data.snapshotJson ?? 'null');
    };

    it('records a missing control and a missing policy as failures, snapshots found evidence and a found issue', async () => {
        draft([
            item('i-ctl', 'CONTROL', 'c-gone', '{}'),
            item('i-pol', 'POLICY', 'p-gone', '{}'),
            item('i-ev', 'EVIDENCE', 'e-1', '{}'),
            item('i-iss', 'ISSUE', 't-1', '{}'),
        ]);
        mockTdb.evidence.findMany.mockResolvedValue([{ id: 'e-1', title: 'Q3 export', type: 'FILE', status: 'APPROVED' }]);
        mockTdb.task.findMany.mockResolvedValue([
            { id: 't-1', title: 'Rotate keys', type: 'TASK', severity: 'HIGH', status: 'OPEN', dueAt: null },
        ]);

        const result = await freezeAuditPack(ctx(), 'p-1', { attachStatementOfApplicability: false });

        expect(result.snapshotFailures).toEqual([
            { itemId: 'i-ctl', entityType: 'CONTROL', entityId: 'c-gone', reason: 'Control not found' },
            { itemId: 'i-pol', entityType: 'POLICY', entityId: 'p-gone', reason: 'Policy not found' },
        ]);
        expect(snapshotOf('i-ctl')).toEqual({ error: 'Control not found', entityId: 'c-gone' });
        expect(snapshotOf('i-ev')).toMatchObject({ title: 'Q3 export', type: 'FILE', status: 'APPROVED' });
        expect(snapshotOf('i-iss')).toMatchObject({ title: 'Rotate keys', severity: 'HIGH', status: 'OPEN', dueAt: null });
    });

    it('a missing issue is a failure; a control read without requirement links maps none', async () => {
        draft([item('i-iss', 'ISSUE', 't-gone', '{}'), item('i-ctl', 'CONTROL', 'c-1', '{}')]);
        mockTdb.control.findMany.mockResolvedValue([
            {
                id: 'c-1',
                code: 'A.5.1',
                name: 'Policies',
                status: 'IMPLEMENTED',
                objective: null,
                ownerUserId: null,
                tasks: [],
                evidenceControlLinks: [],
            },
        ]);

        const result = await freezeAuditPack(ctx(), 'p-1', { attachStatementOfApplicability: false });

        expect(result.snapshotFailures).toEqual([
            { itemId: 'i-iss', entityType: 'ISSUE', entityId: 't-gone', reason: 'Issue not found' },
        ]);
        expect(snapshotOf('i-ctl')).toMatchObject({ code: 'A.5.1', mappedRequirements: [], evidenceCount: 0 });
    });

    it('the attached Statement of Applicability is titled by the framework key when it has no name, and a control with no code reads "—"', async () => {
        draft([item('i-ev', 'EVIDENCE', 'e-1', JSON.stringify({ title: 'x', snapshotAt: '2026-10-01T00:00:00.000Z' }))], 'ISO27001');
        mockGetSoA.mockResolvedValue({
            framework: 'ISO27001',
            frameworkName: '',
            generatedAt: '2026-10-01T00:00:00.000Z',
            summary: {},
            entries: [
                {
                    requirementCode: 'A.5.1',
                    requirementTitle: 'Policies',
                    section: 'A.5',
                    applicable: true,
                    justification: null,
                    implementationStatus: 'IMPLEMENTED',
                    mappedControls: [{ code: null, title: 'Policy set' }],
                    evidenceCount: 0,
                },
            ],
        });

        await freezeAuditPack(ctx(), 'p-1');

        const upsert = mockTdb.auditPackItem.upsert.mock.calls[0][0];
        const snapshot = JSON.parse(upsert.create.snapshotJson);
        expect(snapshot.title).toBe('Statement of Applicability — ISO27001');
        expect(snapshot.entries[0].controlRefs).toBe('— Policy set');
        expect(upsert.create).toMatchObject({ entityType: 'FRAMEWORK_COVERAGE', entityId: 'soa-ISO27001', sortOrder: 2 });
    });

    it('a pack frozen meanwhile gets no Statement of Applicability attached', async () => {
        draft([item('i-ev', 'EVIDENCE', 'e-1', JSON.stringify({ title: 'x', snapshotAt: '2026-10-01T00:00:00.000Z' }))], 'ISO27001');
        mockGetSoA.mockResolvedValue({ framework: 'ISO27001', frameworkName: 'ISO 27001', entries: [] });
        mockTdb.auditPack.updateMany.mockResolvedValueOnce({ count: 0 }).mockResolvedValue({ count: 1 });

        await freezeAuditPack(ctx(), 'p-1');

        expect(mockTdb.auditPackItem.upsert).not.toHaveBeenCalled();
    });

    it('a Statement of Applicability that fails with a non-Error is logged as text, and the freeze goes on', async () => {
        draft([item('i-ev', 'EVIDENCE', 'e-1', JSON.stringify({ title: 'x', snapshotAt: '2026-10-01T00:00:00.000Z' }))], 'ISO27001');
        mockGetSoA.mockRejectedValue('soa unavailable');

        const result = await freezeAuditPack(ctx(), 'p-1');

        expect(result.status).toBe('FROZEN');
        expect(mockWarn).toHaveBeenCalledWith(
            'audit pack freeze: Statement of Applicability not attached',
            expect.objectContaining({ packId: 'p-1', frameworkKey: 'ISO27001', error: 'soa unavailable' }),
        );
    });
});

describe('previewDefaultPack — a framework the catalogue does not hold', () => {
    it('falls back to every operating control and their tasks, with no requirement-link read', async () => {
        mockTdb.auditCycle.findFirst.mockResolvedValue({ id: 'cy-1', frameworkKey: 'UNKNOWN-FW' });
        mockTdb.framework.findFirst.mockResolvedValue(null);
        mockTdb.control.findMany.mockResolvedValue([{ id: 'c-1', evidenceControlLinks: [{ evidenceId: 'e-1' }] }]);
        mockTdb.task.findMany.mockResolvedValue([{ id: 't-1' }]);

        const preview = await previewDefaultPack(ctx(), 'cy-1');

        expect(mockTdb.controlRequirementLink.findMany).not.toHaveBeenCalled();
        expect(mockTdb.control.findMany.mock.calls[0][0].where).not.toHaveProperty('id');
        expect(preview.selection.controls.ids).toEqual(['c-1']);
        expect(preview.selection.evidence.ids).toEqual(['e-1']);
        expect(preview.selection.issues.ids).toEqual(['t-1']);
        expect(preview.totalItems).toBe(3);
    });
});

describe('exportAuditPack — an item stored with no snapshot', () => {
    it('exports it as an empty snapshot', async () => {
        mockTdb.auditPack.findFirst.mockResolvedValue({
            id: 'p-1',
            name: 'Q4 pack',
            status: 'FROZEN',
            frozenAt: null,
            cycle: null,
            items: [item('i-1', 'READINESS_REPORT', 'r-1', null)],
        });

        const out = await exportAuditPack(ctx(), 'p-1', 'json');

        expect('items' in out && out.items).toEqual([
            { entityType: 'READINESS_REPORT', entityId: 'r-1', sortOrder: 0, snapshot: {} },
        ]);
    });
});
