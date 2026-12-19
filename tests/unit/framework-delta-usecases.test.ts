/**
 * The framework-version delta engine's edges over fake clients: recording a
 * diff from the library's version history, fanning it out to a tenant that
 * has nothing to flag, and the tenant's read and review verbs. The happy
 * fan-out runs against Postgres in `tests/integration/framework-delta.test.ts`
 * and the page's read model in `tests/unit/usecases/framework-update-views.test.ts`.
 */
const prismaMock = {
    frameworkVersionDiff: { upsert: jest.fn(), findUnique: jest.fn() },
    framework: { findFirst: jest.fn(), findMany: jest.fn() },
    frameworkRequirement: { findMany: jest.fn() },
    controlRequirementLink: { findMany: jest.fn() },
    tenant: { findMany: jest.fn() },
};
jest.mock('@/lib/prisma', () => ({ __esModule: true, default: prismaMock, prisma: prismaMock }));

const tenantDb = {
    controlRequirementLink: { findMany: jest.fn() },
    control: { updateMany: jest.fn(), findMany: jest.fn() },
    tenantFrameworkDelta: { upsert: jest.fn(), findMany: jest.fn(), findFirst: jest.fn(), updateMany: jest.fn() },
    tenantMembership: { findMany: jest.fn() },
    notification: { createMany: jest.fn() },
    finding: { findFirst: jest.fn() },
};
jest.mock('@/lib/db/rls-middleware', () => ({
    runInTenantContext: jest.fn(async (_ctx: unknown, run: (db: typeof tenantDb) => unknown) => run(tenantDb)),
}));
jest.mock('@/lib/db-context', () => ({
    withTenantDb: jest.fn(async (_tenantId: string, run: (db: typeof tenantDb) => unknown) => run(tenantDb)),
}));
const mockCreateFinding = jest.fn();
jest.mock('@/app-layer/usecases/finding', () => ({ createFinding: (...args: unknown[]) => mockCreateFinding(...args) }));
const mockLogEvent = jest.fn();
jest.mock('@/app-layer/events/audit', () => ({ logEvent: (...args: unknown[]) => mockLogEvent(...args) }));

import {
    getTenantFrameworkDelta,
    listTenantFrameworkDeltas,
    listTenantFrameworkUpdateViews,
    materializeDeltaFindings,
    propagateFrameworkDelta,
    recordDiffFromVersionHistory,
    recordFrameworkVersionDiff,
    reviewTenantFrameworkDelta,
} from '@/app-layer/usecases/framework-delta';
import { makeRequestContext } from '../helpers/make-context';

const ctx = makeRequestContext('EDITOR');

function entry(version: number, added: string[] = [], changed: string[] = [], removed: string[] = []) {
    return {
        version,
        contentHash: `h${version}`,
        importedAt: '2026-01-01T00:00:00.000Z',
        requirementCodes: [],
        addedCodes: added,
        changedCodes: changed,
        removedCodes: removed,
    };
}
const metadataWith = (entries: unknown[]) => JSON.stringify({ versionHistory: { entries } });

beforeEach(() => {
    jest.clearAllMocks();
    prismaMock.frameworkVersionDiff.upsert.mockResolvedValue({ id: 'diff-1' });
});

describe('recordFrameworkVersionDiff', () => {
    it('stores a diff with no changelog as null, on create and update alike', async () => {
        await expect(
            recordFrameworkVersionDiff({
                frameworkKey: 'ISO27001',
                fromVersion: '1',
                toVersion: '2',
                addedCodes: ['5.7'],
                changedCodes: [],
                removedCodes: ['A.6'],
            }),
        ).resolves.toEqual({ diffId: 'diff-1' });

        const args = prismaMock.frameworkVersionDiff.upsert.mock.calls[0][0];
        expect(args.where).toEqual({
            frameworkKey_fromVersion_toVersion: { frameworkKey: 'ISO27001', fromVersion: '1', toVersion: '2' },
        });
        expect(args.create).toMatchObject({ addedCodesJson: '["5.7"]', removedCodesJson: '["A.6"]', changelog: null });
        expect(args.update).toMatchObject({ changedCodesJson: '[]', changelog: null });
    });
});

describe('recordDiffFromVersionHistory', () => {
    it('answers 404 for a framework the library does not hold', async () => {
        prismaMock.framework.findFirst.mockResolvedValue(null);
        await expect(recordDiffFromVersionHistory('NOPE')).rejects.toMatchObject({ status: 404 });
    });

    it.each([
        ['no history', null],
        ['one version', metadataWith([entry(1, ['a'])])],
        ['unreadable metadata', '{not json'],
    ])('records nothing with %s', async (_label, metadataJson) => {
        prismaMock.framework.findFirst.mockResolvedValue({ key: 'ISO27001', metadataJson });
        await expect(recordDiffFromVersionHistory('ISO27001')).resolves.toBeNull();
        expect(prismaMock.frameworkVersionDiff.upsert).not.toHaveBeenCalled();
    });

    it('records nothing when the latest version changed no requirement', async () => {
        prismaMock.framework.findFirst.mockResolvedValue({
            key: 'ISO27001',
            metadataJson: metadataWith([entry(1, ['a']), entry(2)]),
        });
        await expect(recordDiffFromVersionHistory('ISO27001')).resolves.toBeNull();
        expect(prismaMock.frameworkVersionDiff.upsert).not.toHaveBeenCalled();
    });

    it.each([
        ['an addition', entry(3, ['5.7'])],
        ['a change', entry(3, [], ['5.1'])],
        ['a removal', entry(3, [], [], ['A.6'])],
    ])('records the latest transition when it carries %s', async (_label, latest) => {
        prismaMock.framework.findFirst.mockResolvedValue({
            key: 'ISO27001',
            metadataJson: metadataWith([entry(1), entry(2, ['x']), latest]),
        });

        await expect(recordDiffFromVersionHistory('ISO27001')).resolves.toEqual({ diffId: 'diff-1' });

        const create = prismaMock.frameworkVersionDiff.upsert.mock.calls[0][0].create;
        expect(create).toMatchObject({
            frameworkKey: 'ISO27001',
            fromVersion: '2',
            toVersion: '3',
            addedCodesJson: JSON.stringify(latest.addedCodes),
            changedCodesJson: JSON.stringify(latest.changedCodes),
            removedCodesJson: JSON.stringify(latest.removedCodes),
            changelog:
                `ISO27001 updated to v3: ${latest.addedCodes.length} added, `
                + `${latest.changedCodes.length} changed, ${latest.removedCodes.length} removed.`,
        });
        // The newest library version is the one read.
        expect(prismaMock.framework.findFirst).toHaveBeenCalledWith({ where: { key: 'ISO27001' }, orderBy: { version: 'desc' } });
    });
});

describe('propagateFrameworkDelta', () => {
    const diff = {
        id: 'diff-1',
        frameworkKey: 'ISO27001',
        fromVersion: '2013',
        toVersion: '2022',
        addedCodesJson: '["5.7","5.23"]',
        changedCodesJson: '[]',
        removedCodesJson: '[]',
        createdAt: new Date('2026-10-01T08:00:00Z'),
    };

    it('answers 404 for a diff that was never recorded', async () => {
        prismaMock.frameworkVersionDiff.findUnique.mockResolvedValue(null);
        await expect(propagateFrameworkDelta('nope')).rejects.toMatchObject({ status: 404 });
        expect(prismaMock.controlRequirementLink.findMany).not.toHaveBeenCalled();
    });

    it('reaches no tenant when nobody has the framework installed', async () => {
        prismaMock.frameworkVersionDiff.findUnique.mockResolvedValue(diff);
        prismaMock.controlRequirementLink.findMany.mockResolvedValue([]);

        await expect(propagateFrameworkDelta('diff-1')).resolves.toEqual({ diffId: 'diff-1', tenantsAffected: 0 });
        expect(prismaMock.tenant.findMany).not.toHaveBeenCalled();
        expect(tenantDb.tenantFrameworkDelta.upsert).not.toHaveBeenCalled();
    });

    it('with no changed requirement flags no control and tells members of the new gaps only', async () => {
        prismaMock.frameworkVersionDiff.findUnique.mockResolvedValue(diff);
        prismaMock.controlRequirementLink.findMany.mockResolvedValue([{ tenantId: 't1' }]);
        prismaMock.tenant.findMany.mockResolvedValue([{ id: 't1', slug: 'acme' }]);
        tenantDb.tenantMembership.findMany.mockResolvedValue([{ userId: 'u1' }, { userId: 'u2' }]);

        await expect(propagateFrameworkDelta('diff-1')).resolves.toEqual({ diffId: 'diff-1', tenantsAffected: 1 });

        expect(tenantDb.controlRequirementLink.findMany).not.toHaveBeenCalled();
        expect(tenantDb.control.updateMany).not.toHaveBeenCalled();
        expect(mockLogEvent).not.toHaveBeenCalled();
        expect(tenantDb.tenantFrameworkDelta.upsert.mock.calls[0][0].create).toMatchObject({
            tenantId: 't1',
            newGapCount: 2,
            flaggedControlCount: 0,
            flaggedControlIdsJson: '[]',
            status: 'NEW',
        });
        const notified = tenantDb.notification.createMany.mock.calls[0][0];
        expect(notified.skipDuplicates).toBe(true);
        expect(notified.data).toHaveLength(2);
        expect(notified.data[0]).toMatchObject({
            userId: 'u1',
            title: 'ISO27001 updated to v2022',
            message: '2 new requirement(s) affect you.',
            linkUrl: '/t/acme/framework-updates',
            dedupeKey: 't1:FRAMEWORK_UPDATE:diff-1:u1:2026-10-01',
        });
    });
});

describe('propagateFrameworkDelta, a changed requirement', () => {
    const diff = {
        id: 'diff-2',
        frameworkKey: 'ISO27001',
        fromVersion: '2013',
        toVersion: '2022',
        addedCodesJson: '[]',
        changedCodesJson: '["A.5.1"]',
        removedCodesJson: '[]',
        createdAt: new Date('2026-10-02T08:00:00Z'),
    };

    it('flags each mapped control once, records its prior status, and asks members to re-review', async () => {
        prismaMock.frameworkVersionDiff.findUnique.mockResolvedValue(diff);
        prismaMock.controlRequirementLink.findMany.mockResolvedValue([{ tenantId: 't1' }]);
        // A tenant whose slug the read did not return gets a bell row that links nowhere.
        prismaMock.tenant.findMany.mockResolvedValue([]);
        tenantDb.controlRequirementLink.findMany.mockResolvedValue([
            { controlId: 'c1', control: { status: 'IMPLEMENTED' } },
            { controlId: 'c2', control: { status: 'IN_PROGRESS' } },
            // The same control through a second requirement link counts once.
            { controlId: 'c1', control: { status: 'IMPLEMENTED' } },
        ]);
        tenantDb.tenantMembership.findMany.mockResolvedValue([{ userId: 'u1' }]);

        await expect(propagateFrameworkDelta('diff-2')).resolves.toEqual({ diffId: 'diff-2', tenantsAffected: 1 });

        const flagRead = tenantDb.controlRequirementLink.findMany.mock.calls[0][0];
        expect(flagRead.where).toMatchObject({
            tenantId: 't1',
            requirement: { framework: { key: 'ISO27001' }, code: { in: ['A.5.1'] } },
        });
        expect(tenantDb.control.updateMany).toHaveBeenCalledWith({
            where: { id: { in: ['c1', 'c2'] }, tenantId: 't1' },
            data: { status: 'NEEDS_REVIEW' },
        });

        expect(mockLogEvent).toHaveBeenCalledTimes(2);
        const [, jobCtx, first] = mockLogEvent.mock.calls[0];
        expect(jobCtx.tenantId).toBe('t1');
        expect(first).toMatchObject({
            action: 'STATUS_CHANGE',
            entityType: 'Control',
            entityId: 'c1',
            detailsJson: {
                fromStatus: 'IMPLEMENTED',
                toStatus: 'NEEDS_REVIEW',
                diffId: 'diff-2',
                frameworkKey: 'ISO27001',
                fromVersion: '2013',
                toVersion: '2022',
            },
        });
        expect(mockLogEvent.mock.calls[1][2]).toMatchObject({
            entityId: 'c2',
            detailsJson: { fromStatus: 'IN_PROGRESS' },
        });

        const upserted = tenantDb.tenantFrameworkDelta.upsert.mock.calls[0][0];
        expect(upserted.update).toMatchObject({
            flaggedControlIdsJson: '["c1","c2"]',
            flaggedControlCount: 2,
            newGapCount: 0,
        });
        const notified = tenantDb.notification.createMany.mock.calls[0][0].data[0];
        expect(notified.message).toBe('0 new requirement(s) affect you, 2 control(s) need re-review.');
        expect(notified.linkUrl).toBeNull();
        expect(notified.dedupeKey).toBe('t1:FRAMEWORK_UPDATE:diff-2:u1:2026-10-02');
    });
});

describe('materializeDeltaFindings', () => {
    it('opens one finding per new requirement and skips one already opened', async () => {
        tenantDb.tenantFrameworkDelta.findFirst.mockResolvedValue({
            id: 'delta-1',
            frameworkKey: 'ISO27001',
            toVersion: '2022',
            newGapCodesJson: '["5.7","5.23","8.28"]',
        });
        tenantDb.finding.findFirst.mockImplementation(async ({ where }: { where: { sourceRef: string } }) =>
            where.sourceRef === 'ISO27001:2022:5.23' ? { id: 'f-old' } : null,
        );

        await expect(materializeDeltaFindings(ctx, 'delta-1')).resolves.toEqual({ created: 2 });

        expect(tenantDb.finding.findFirst.mock.calls[0][0].where).toEqual({
            tenantId: ctx.tenantId,
            sourceKind: 'FRAMEWORK_UPDATE',
            sourceRef: 'ISO27001:2022:5.7',
            deletedAt: null,
        });
        expect(mockCreateFinding).toHaveBeenCalledTimes(2);
        expect(mockCreateFinding.mock.calls.map((c) => c[1].sourceRef)).toEqual([
            'ISO27001:2022:5.7',
            'ISO27001:2022:8.28',
        ]);
        expect(mockCreateFinding.mock.calls[0][1]).toMatchObject({
            severity: 'MEDIUM',
            type: 'NONCONFORMITY',
            title: 'New requirement 5.7 (ISO27001 v2022)',
            sourceKind: 'FRAMEWORK_UPDATE',
        });
    });

    it('opens nothing for a delta with no new requirement', async () => {
        tenantDb.tenantFrameworkDelta.findFirst.mockResolvedValue({
            id: 'delta-2', frameworkKey: 'ISO27001', toVersion: '2022', newGapCodesJson: '[]',
        });
        await expect(materializeDeltaFindings(ctx, 'delta-2')).resolves.toEqual({ created: 0 });
        expect(mockCreateFinding).not.toHaveBeenCalled();
    });

    it('answers 404 for a delta the workspace does not hold, and refuses a reader first', async () => {
        tenantDb.tenantFrameworkDelta.findFirst.mockResolvedValue(null);
        await expect(materializeDeltaFindings(ctx, 'nope')).rejects.toMatchObject({ status: 404 });
        await expect(materializeDeltaFindings(makeRequestContext('READER'), 'delta-1')).rejects.toMatchObject({ status: 403 });
        expect(mockCreateFinding).not.toHaveBeenCalled();
    });
});

describe('the tenant\'s read and review verbs', () => {
    it('lists the newest fifty by default, any status', async () => {
        tenantDb.tenantFrameworkDelta.findMany.mockResolvedValue([]);

        await listTenantFrameworkDeltas(ctx);

        expect(tenantDb.tenantFrameworkDelta.findMany).toHaveBeenCalledWith({
            where: { tenantId: 'tenant-1', status: undefined },
            orderBy: { createdAt: 'desc' },
            take: 50,
            include: { diff: true },
        });
    });

    it('narrows by status and page size', async () => {
        tenantDb.tenantFrameworkDelta.findMany.mockResolvedValue([]);

        await listTenantFrameworkDeltas(ctx, { status: 'NEW', take: 5 });

        const args = tenantDb.tenantFrameworkDelta.findMany.mock.calls[0][0];
        expect(args.take).toBe(5);
        expect(args.where.status).toBeDefined();
        expect(JSON.stringify(args.where.status)).toContain('NEW');
    });

    it('answers 404 for a delta the workspace does not hold', async () => {
        tenantDb.tenantFrameworkDelta.findFirst.mockResolvedValue(null);
        await expect(getTenantFrameworkDelta(ctx, 'd-x')).rejects.toMatchObject({ status: 404 });
    });

    it('records who reviewed or dismissed a delta, and when', async () => {
        tenantDb.tenantFrameworkDelta.updateMany.mockResolvedValue({ count: 1 });

        await reviewTenantFrameworkDelta(ctx, 'd1', 'DISMISSED');

        const args = tenantDb.tenantFrameworkDelta.updateMany.mock.calls[0][0];
        expect(args.where).toEqual({ id: 'd1', tenantId: 'tenant-1' });
        expect(args.data).toMatchObject({ status: 'DISMISSED', reviewedByUserId: 'user-1' });
        expect(args.data.reviewedAt).toBeInstanceOf(Date);
    });

    it('refuses any other status before writing', async () => {
        await expect(
            reviewTenantFrameworkDelta(ctx, 'd1', 'NEW' as unknown as 'REVIEWED'),
        ).rejects.toMatchObject({ status: 400, message: 'Invalid status' });
        expect(tenantDb.tenantFrameworkDelta.updateMany).not.toHaveBeenCalled();
    });

    it('answers 404 when no delta of the workspace was moved', async () => {
        tenantDb.tenantFrameworkDelta.updateMany.mockResolvedValue({ count: 0 });
        await expect(reviewTenantFrameworkDelta(ctx, 'd-x', 'REVIEWED')).rejects.toMatchObject({ status: 404 });
    });

    it('a reader may not review', async () => {
        await expect(reviewTenantFrameworkDelta(makeRequestContext('READER'), 'd1', 'REVIEWED')).rejects.toMatchObject({
            status: 403,
        });
    });
});

describe('the review page for a framework the library no longer holds', () => {
    it('keeps the codes, names no framework or title, and reads a delta with no diff as empty', async () => {
        tenantDb.tenantFrameworkDelta.findMany.mockResolvedValue([
            {
                id: 'd1',
                frameworkKey: 'GONE',
                fromVersion: '1',
                toVersion: '2',
                newGapCount: 1,
                flaggedControlCount: 0,
                flaggedControlIdsJson: '[]',
                status: 'NEW',
                createdAt: new Date('2026-10-01T00:00:00Z'),
                diff: { addedCodesJson: '["X.1"]', changedCodesJson: '[]', removedCodesJson: '[]', changelog: null },
            },
            {
                id: 'd2',
                frameworkKey: 'GONE',
                fromVersion: '2',
                toVersion: '3',
                newGapCount: 0,
                flaggedControlCount: 0,
                flaggedControlIdsJson: '[]',
                status: 'REVIEWED',
                createdAt: new Date('2026-11-01T00:00:00Z'),
                diff: null,
            },
        ]);
        prismaMock.framework.findMany.mockResolvedValue([]);

        const views = await listTenantFrameworkUpdateViews(ctx);

        // With no framework there is nothing to title.
        expect(prismaMock.frameworkRequirement.findMany).not.toHaveBeenCalled();
        expect(tenantDb.control.findMany).not.toHaveBeenCalled();
        expect(views[0]).toMatchObject({
            frameworkName: null,
            changelog: null,
            added: [{ code: 'X.1', title: null }],
            flaggedControls: [],
        });
        expect(views[1]).toMatchObject({ added: [], changed: [], removed: [], changelog: null });
    });
});
