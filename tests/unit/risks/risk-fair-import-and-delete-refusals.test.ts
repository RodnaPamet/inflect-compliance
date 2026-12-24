/**
 * Risk usecases: the FAIR write (range-first triples, the legacy point path
 * and the derived LEF/ALE recompute), CSV import (owner resolution by member
 * name or e-mail, row-level errors), the soft-delete refusals while a
 * treatment plan holds a risk, the three-state date/LINDDUN update fields,
 * template overrides, and linked-task counts on the list reads.
 */
const mockDb = {
    risk: { findFirst: jest.fn(), update: jest.fn(), findMany: jest.fn(), deleteMany: jest.fn() },
    tenantMembership: { findMany: jest.fn(), findFirst: jest.fn() },
    user: { findMany: jest.fn() },
};

jest.mock('@/lib/db-context', () => ({
    runInTenantContext: jest.fn(async (_ctx: unknown, fn: (db: unknown) => unknown) => fn(mockDb)),
}));
jest.mock('@/app-layer/repositories/RiskRepository', () => ({
    RiskRepository: {
        list: jest.fn(),
        listDeleted: jest.fn(),
        listByIds: jest.fn(),
        kpiCounts: jest.fn(),
        getById: jest.fn(),
        create: jest.fn(),
        update: jest.fn(),
        delete: jest.fn(),
    },
}));
jest.mock('@/app-layer/repositories/TaskRepository', () => ({
    TaskRepository: { countLinkedToEntities: jest.fn() },
}));
jest.mock('@/app-layer/repositories/RiskTemplateRepository', () => ({
    RiskTemplateRepository: { getById: jest.fn() },
}));
jest.mock('@/app-layer/events/audit', () => ({ logEvent: jest.fn().mockResolvedValue(undefined) }));
jest.mock('@/app-layer/automation', () => ({ emitAutomationEvent: jest.fn().mockResolvedValue(undefined) }));
jest.mock('@/app-layer/usecases/risk-automation-events', () => ({
    emitRiskCreatedEvent: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('@/app-layer/usecases/risk-matrix-axes', () => ({
    readRiskMatrixAxes: jest.fn().mockResolvedValue({ likelihoodLevels: 5, impactLevels: 5 }),
}));
jest.mock('@/app-layer/usecases/risk-score-events', () => ({
    recordScoreEvent: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('@/app-layer/notifications/assignment', () => ({
    createAssignmentNotification: jest.fn(),
}));
jest.mock('@/lib/observability/business-metrics', () => ({ recordRiskCreated: jest.fn() }));
jest.mock('@/lib/cache/list-cache', () => ({
    cachedListRead: jest.fn(async (opts: { loader: () => Promise<unknown> }) => opts.loader()),
    bumpEntityCacheVersion: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('@/lib/soft-delete-blockers', () => ({
    ...jest.requireActual('@/lib/soft-delete-blockers'),
    findSoftDeleteBlockers: jest.fn(),
    findBlockedParents: jest.fn(),
}));

import { Prisma } from '@prisma/client';
import {
    bulkDeleteRisk,
    bulkImportRisks,
    createRisk,
    createRiskFromTemplate,
    deleteRisk,
    listRiskKpiCounts,
    listRisks,
    listRisksWithDeleted,
    updateRisk,
    updateRiskFair,
} from '@/app-layer/usecases/risk';
import { RiskRepository } from '@/app-layer/repositories/RiskRepository';
import { TaskRepository } from '@/app-layer/repositories/TaskRepository';
import { RiskTemplateRepository } from '@/app-layer/repositories/RiskTemplateRepository';
import { recordScoreEvent } from '@/app-layer/usecases/risk-score-events';
import { createAssignmentNotification } from '@/app-layer/notifications/assignment';
import { findBlockedParents, findSoftDeleteBlockers } from '@/lib/soft-delete-blockers';
import { makeRequestContext } from '../../helpers/make-context';

const repo = jest.mocked(RiskRepository);
const tasks = jest.mocked(TaskRepository);
const templates = jest.mocked(RiskTemplateRepository);
const ctx = makeRequestContext('ADMIN');
const PLAN_BLOCKER = { model: 'RiskTreatmentPlan', fk: 'riskId', label: 'treatment plan' };

beforeEach(() => {
    jest.clearAllMocks();
    mockDb.risk.update.mockResolvedValue({});
    mockDb.risk.findMany.mockResolvedValue([]);
    mockDb.tenantMembership.findMany.mockResolvedValue([]);
    mockDb.tenantMembership.findFirst.mockResolvedValue({ userId: 'u-1' });
    mockDb.user.findMany.mockResolvedValue([]);
    repo.create.mockImplementation(async (_db, _ctx, data) => ({ id: 'risk-new', ...data }) as never);
    repo.update.mockImplementation(async (_db, _ctx, id, data) => ({ id, title: 'T', ...data }) as never);
    repo.getById.mockResolvedValue(null);
});

/** The `data` of the n-th `db.risk.update` call. */
function updateData(n = 0): Record<string, unknown> {
    return mockDb.risk.update.mock.calls[n][0].data;
}

describe('updateRiskFair', () => {
    it('refuses a risk the tenant does not hold', async () => {
        mockDb.risk.findFirst.mockResolvedValueOnce(null);
        await expect(updateRiskFair(ctx, 'r-x', { threatEventFrequency: 2 })).rejects.toThrow('Risk not found');
        expect(mockDb.risk.update).not.toHaveBeenCalled();
    });

    it('stores all five sorted triples and derives every point column from them', async () => {
        mockDb.risk.findFirst
            .mockResolvedValueOnce({ id: 'r1' })
            .mockResolvedValueOnce(null) // recompute: the row vanished, nothing more is written
            .mockResolvedValueOnce({ id: 'r1' });
        await updateRiskFair(ctx, 'r1', {
            fairConfidence: 'HIGH',
            distributions: {
                tef: { min: 1, mode: 2, max: 3 },
                vulnerability: { min: 0.2, mode: 0.4, max: 0.6 },
                plm: { min: 100, mode: 200, max: 300 },
                // Out of order: the write sorts it rather than store a poisoned triple.
                slef: { min: 0.5, mode: 0.1, max: 0.3 },
                slm: { min: 10, mode: 20, max: 30 },
            },
        });
        expect(mockDb.risk.update).toHaveBeenCalledTimes(1);
        const data = updateData();
        expect(data.fairInputsJson).toEqual({
            tef: { min: 1, mode: 2, max: 3 },
            vulnerability: { min: 0.2, mode: 0.4, max: 0.6 },
            plm: { min: 100, mode: 200, max: 300 },
            slef: { min: 0.1, mode: 0.3, max: 0.5 },
            slm: { min: 10, mode: 20, max: 30 },
        });
        expect(data.threatEventFrequency).toBeCloseTo(2);
        expect(data.vulnerabilityProbability).toBeCloseTo(0.4);
        expect(data.primaryLossMagnitude).toBeCloseTo(200);
        expect(data.secondaryLossEventFrequency).toBeCloseTo(0.3);
        expect(data.secondaryLossMagnitude).toBeCloseTo(20);
        expect(data.fairConfidence).toBe('HIGH');
        expect(data.contactFrequency).toBeNull();
    });

    it('clears the stored triples and every point when every distribution is cleared', async () => {
        mockDb.risk.findFirst
            .mockResolvedValueOnce({ id: 'r1' })
            // Not enough FAIR data, but derived values linger: they are cleared.
            .mockResolvedValueOnce({ id: 'r1', threatEventFrequency: null, vulnerabilityProbability: null, lossEventFrequency: null, fairAle: 5000 })
            .mockResolvedValueOnce({ id: 'r1' });
        await updateRiskFair(ctx, 'r1', { distributions: null });
        const data = updateData(0);
        expect(data.fairInputsJson).toBe(Prisma.DbNull);
        expect(data.threatEventFrequency).toBeNull();
        expect(data.vulnerabilityProbability).toBeNull();
        expect(data.primaryLossMagnitude).toBeNull();
        expect(data.secondaryLossEventFrequency).toBeNull();
        expect(data.secondaryLossMagnitude).toBeNull();
        expect(data.fairConfidence).toBeUndefined();
        expect(updateData(1)).toMatchObject({ lossEventFrequency: null, fairAle: null });
    });

    it('leaves already-empty derived columns alone when FAIR data is insufficient', async () => {
        mockDb.risk.findFirst
            .mockResolvedValueOnce({ id: 'r1' })
            .mockResolvedValueOnce({ id: 'r1', threatEventFrequency: 1, vulnerabilityProbability: null, lossEventFrequency: null, fairAle: null })
            .mockResolvedValueOnce({ id: 'r1' });
        await updateRiskFair(ctx, 'r1', { threatEventFrequency: 1 });
        expect(mockDb.risk.update).toHaveBeenCalledTimes(1);
    });

    it('writes caller-managed fairInputsJson as given, and an explicit null as DbNull', async () => {
        mockDb.risk.findFirst.mockResolvedValue({ id: 'r1', lossEventFrequency: null, fairAle: null });
        await updateRiskFair(ctx, 'r1', { threatEventFrequency: 3, fairInputsJson: { note: 'kept' } });
        expect(updateData(0)).toEqual({ threatEventFrequency: 3, fairInputsJson: { note: 'kept' } });

        mockDb.risk.update.mockClear();
        await updateRiskFair(ctx, 'r1', { fairInputsJson: null });
        expect(updateData(0)).toEqual({ fairInputsJson: Prisma.DbNull });
    });
});

describe('bulkImportRisks', () => {
    it('resolves owners by member name or e-mail and reports rows that fail', async () => {
        mockDb.tenantMembership.findMany.mockResolvedValue([
            { userId: 'u-maria', user: { name: ' Maria Petrova ', email: null } },
            { userId: 'u-georgi', user: { name: null, email: 'Georgi@example.com' } },
            { userId: 'u-none', user: null },
        ]);
        repo.create
            .mockResolvedValueOnce({ id: 'r-a' } as never)
            .mockResolvedValueOnce({ id: 'r-b' } as never)
            .mockRejectedValueOnce('database said no')
            .mockRejectedValueOnce(new Error('constraint failed'));
        const result = await bulkImportRisks(ctx, [
            { title: 'Phishing', owner: 'maria petrova', description: 'Mail', category: 'Social' },
            { title: 'Laptop theft', owner: 'georgi@example.com' },
            { title: 'Flood', owner: 'Elena (facilities)' },
            { title: 'Power loss', owner: 'Maria Petrova', ownerUserId: 'u-explicit' },
            { title: undefined as unknown as string },
        ]);

        expect(result.created).toBe(2);
        expect(result.createdIds).toEqual(['r-a', 'r-b']);
        expect(result.errors).toEqual([
            { row: 3, title: 'Flood', message: 'database said no' },
            { row: 4, title: 'Power loss', message: 'constraint failed' },
            { row: 5, title: '', message: 'Title is required' },
        ]);
        const created = repo.create.mock.calls.map((c) => c[2]);
        expect(created[0]).toMatchObject({ ownerUserId: 'u-maria', treatmentOwner: null, description: 'Mail', category: 'Social' });
        expect(created[1]).toMatchObject({ ownerUserId: 'u-georgi', treatmentOwner: null, description: null, category: null });
        // No member matches: the free text is kept as the legacy treatment owner.
        expect(created[2]).toMatchObject({ ownerUserId: null, treatmentOwner: 'Elena (facilities)' });
        // An explicit owner id wins; the free-text owner is not looked up.
        expect(created[3]).toMatchObject({ ownerUserId: 'u-explicit', treatmentOwner: 'Maria Petrova' });
    });
});

describe('soft delete', () => {
    it('refuses a bulk delete while a treatment plan holds a selected risk, deleting nothing', async () => {
        repo.listByIds.mockResolvedValue([{ id: 'r1' }, { id: 'r2' }] as never);
        jest.mocked(findBlockedParents).mockResolvedValue(new Map([['r1', [PLAN_BLOCKER]]]));
        await expect(bulkDeleteRisk(ctx, ['r1', 'r2'])).rejects.toThrow(
            '1 of the selected risks still have records that are kept and never deleted with them (treatment plan). Nothing was deleted.',
        );
        expect(mockDb.risk.deleteMany).not.toHaveBeenCalled();
    });

    it('refuses a single delete while a treatment plan holds it', async () => {
        jest.mocked(findSoftDeleteBlockers).mockResolvedValue([{ blocker: PLAN_BLOCKER, count: 2 }]);
        await expect(deleteRisk(ctx, 'r1')).rejects.toThrow('This risk still has 2 treatment plans');
        expect(repo.delete).not.toHaveBeenCalled();
    });
});

describe('createRisk / createRiskFromTemplate dates and overrides', () => {
    it('stores the target and review dates a new risk is given', async () => {
        const risk = await createRisk(ctx, {
            title: 'Supplier outage',
            targetDate: '2027-01-31T00:00:00.000Z',
            nextReviewAt: '2026-09-01T00:00:00.000Z',
        });
        expect(risk).toMatchObject({
            targetDate: new Date('2027-01-31T00:00:00.000Z'),
            nextReviewAt: new Date('2026-09-01T00:00:00.000Z'),
        });
    });

    it('lets overrides win over the template, keeping only valid LINDDUN codes', async () => {
        templates.getById.mockResolvedValue({
            id: 'tpl-1', title: 'Template title', description: null, category: 'Template cat',
            defaultLikelihood: 2, defaultImpact: 2, linddunCategories: ['L'],
        } as never);
        const risk = await createRiskFromTemplate(ctx, 'tpl-1', {
            category: 'Override cat',
            targetDate: '2027-02-01T00:00:00.000Z',
            nextReviewAt: '2026-10-01T00:00:00.000Z',
            linddunCategories: ['I', 'not-a-code'],
        });
        expect(risk).toMatchObject({
            title: 'Template title',
            description: null,
            category: 'Override cat',
            targetDate: new Date('2027-02-01T00:00:00.000Z'),
            nextReviewAt: new Date('2026-10-01T00:00:00.000Z'),
            linddunCategories: ['I'],
        });
    });

    it('omits the LINDDUN classification when no valid code remains', async () => {
        templates.getById.mockResolvedValue({
            id: 'tpl-2', title: 'Plain', description: null, category: null,
            defaultLikelihood: 3, defaultImpact: 3, linddunCategories: null,
        } as never);
        const risk = (await createRiskFromTemplate(ctx, 'tpl-2')) as unknown as Record<string, unknown>;
        expect(risk.linddunCategories).toBeUndefined();
        expect(risk.category).toBeNull();
    });
});

describe('updateRisk', () => {
    it('sets a target date, clears the LINDDUN lens with an empty list, and records the justification', async () => {
        repo.getById.mockResolvedValue({ id: 'r1', likelihood: 2, impact: 2, ownerUserId: null, status: 'OPEN' } as never);
        await updateRisk(ctx, 'r1', {
            likelihood: 4,
            targetDate: '2027-03-01T00:00:00.000Z',
            linddunCategories: [],
            scoreJustification: 'New supplier evidence',
        });
        const data = repo.update.mock.calls[0][3];
        expect(data.targetDate).toEqual(new Date('2027-03-01T00:00:00.000Z'));
        expect(data.linddunCategories).toEqual([]);
        expect(jest.mocked(recordScoreEvent).mock.calls[0][2]).toMatchObject({
            kind: 'INHERENT',
            likelihood: 4,
            impact: 2,
            justification: 'New supplier evidence',
        });
    });

    it('notifies a new owner, labelling an untitled risk, and survives a notification that throws a non-Error', async () => {
        repo.getById.mockResolvedValue({ id: 'r1', likelihood: 2, impact: 2, ownerUserId: null, status: 'OPEN' } as never);
        repo.update.mockResolvedValue({ id: 'r1', title: null, key: null, ownerUserId: 'u-1' } as never);
        jest.mocked(createAssignmentNotification).mockRejectedValue('bell down');
        const updated = await updateRisk(ctx, 'r1', { ownerUserId: 'u-1' });
        expect(updated).toMatchObject({ id: 'r1', ownerUserId: 'u-1' });
        expect(jest.mocked(createAssignmentNotification).mock.calls[0][2]).toMatchObject({
            entityLabel: '(untitled)',
            assigneeUserId: 'u-1',
        });
    });
});

describe('list reads carry linked-task counts', () => {
    it('listRisks attaches counts where a risk has linked tasks and zero where it has none', async () => {
        repo.list.mockResolvedValue([
            { id: 'r1', ownerUserId: null },
            { id: 'r2', ownerUserId: null },
        ] as never);
        tasks.countLinkedToEntities.mockResolvedValue(new Map([['r1', { total: 3, done: 1 }]]));
        const rows = await listRisks(ctx);
        expect(rows.map((r) => [r.id, r.taskTotal, r.taskDone])).toEqual([
            ['r1', 3, 1],
            ['r2', 0, 0],
        ]);
    });

    it('listRisksWithDeleted does the same for deleted risks', async () => {
        repo.listDeleted.mockResolvedValue([
            { id: 'r1', ownerUserId: null },
            { id: 'r2', ownerUserId: null },
        ] as never);
        tasks.countLinkedToEntities.mockResolvedValue(new Map([['r2', { total: 2, done: 2 }]]));
        const rows = await listRisksWithDeleted(ctx);
        expect(rows.map((r) => [r.id, r.taskTotal, r.taskDone])).toEqual([
            ['r1', 0, 0],
            ['r2', 2, 2],
        ]);
    });

    it('listRiskKpiCounts reads with no filters when none are given', async () => {
        repo.kpiCounts.mockResolvedValue({ total: 4 } as never);
        await expect(listRiskKpiCounts(ctx)).resolves.toEqual({ total: 4 });
        expect(repo.kpiCounts.mock.calls[0][2]).toEqual({});
    });
});
