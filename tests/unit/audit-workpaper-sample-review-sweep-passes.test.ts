/**
 * The daily workpaper sample-review sweep over a fake client: it drains every
 * page of candidates, draws and audits them, re-assigns only pending reviews
 * nobody eligible can answer, raises dissent proposals that were never raised,
 * and reports each outcome (no work, completed, partial, error) to the metric.
 */
import { strictMock } from '../helpers/strict-mock';

const mockRaise = jest.fn();
const mockSweep = jest.fn();

jest.mock('@/lib/audit', () =>
    strictMock('@/lib/audit', jest.requireActual('@/lib/audit'), { appendAuditEntry: jest.fn() }),
);
jest.mock('@/app-layer/usecases/audit-workpaper-sample-review', () => ({
    raiseDissentFindingProposal: (...a: unknown[]) => mockRaise(...a),
}));
jest.mock('@/lib/observability/integration-metrics', () => ({
    ...jest.requireActual('@/lib/observability/integration-metrics'),
    recordWorkpaperReviewSweep: (...a: unknown[]) => mockSweep(...a),
}));

import type { PrismaClient } from '@prisma/client';
import { appendAuditEntry } from '@/lib/audit';
import { logger } from '@/lib/observability/logger';
import { runAuditWorkpaperSampleReview } from '@/app-layer/jobs/audit-workpaper-sample-review';
import { DRAIN_PAGE_SIZE } from '@/app-layer/jobs/drain-pages';

const NOW = new Date('2026-12-21T06:00:00Z');

interface Page {
    take: number;
    cursor?: { id: string };
    skip?: number;
}

function paged<T extends { id: string }>(rows: T[], page: Page): T[] {
    const sorted = [...rows].sort((a, b) => a.id.localeCompare(b.id));
    const start = page.cursor ? sorted.findIndex((r) => r.id === page.cursor?.id) + 1 : 0;
    return sorted.slice(start, start + page.take);
}

interface Pending {
    id: string;
    tenantId: string;
    workpaperId: string;
    samplingEpoch: string;
    assignedToUserId: string | null;
    unassignedReason: string | null;
    workpaper: { auditorAgentId: string };
}

interface World {
    candidates?: { id: string; tenantId: string; periodLabel: string; auditorAgentId: string }[];
    pending?: Pending[];
    members?: { id: string; tenantId: string; userId: string; status: string; lineOfDefence: string }[];
    auditors?: { id: string; tenantId: string; ownerUserId: string }[];
    created?: Record<string, unknown>[];
    unraised?: { id: string; tenantId: string }[];
    createMany?: () => Promise<unknown>;
    updateMany?: (id: string) => Promise<{ count: number }>;
}

function fakeDb(w: World) {
    const workpapers = jest.fn(async (a: Page) => paged(w.candidates ?? [], a));
    const reviews = jest.fn(async (a: Page & { where: { outcome?: string; workpaperId?: unknown } }) => {
        if (a.where.outcome === 'PENDING') return paged(w.pending ?? [], a);
        if (a.where.outcome === 'DISSENTED') return paged(w.unraised ?? [], a);
        return w.created ?? [];
    });
    const settings = jest.fn(async () => []);
    const createMany = jest.fn(w.createMany ?? (async () => ({ count: 0 })));
    const updateMany = jest.fn(async (a: { where: { id: string } }) => (w.updateMany ? w.updateMany(a.where.id) : { count: 1 }));
    const db = {
        auditWorkpaper: { findMany: workpapers },
        auditWorkpaperSampleReview: { findMany: reviews, createMany, updateMany },
        tenantSecuritySettings: { findMany: settings },
        tenantMembership: { findMany: jest.fn(async (a: Page) => paged(w.members ?? [], a)) },
        registeredAgent: { findMany: jest.fn(async () => w.auditors ?? []) },
    } as unknown as PrismaClient;
    return { db, workpapers, settings, createMany, updateMany };
}

const lastSweep = () => mockSweep.mock.calls[mockSweep.mock.calls.length - 1][0] as Record<string, unknown>;

beforeEach(() => {
    jest.mocked(appendAuditEntry).mockResolvedValue(undefined as unknown as Awaited<ReturnType<typeof appendAuditEntry>>);
    mockRaise.mockResolvedValue({ raised: true });
});

afterEach(() => {
    jest.clearAllMocks();
    jest.restoreAllMocks();
});

describe('a run with nothing in scope', () => {
    it('reads no settings and reports no_workpapers rather than a pass', async () => {
        const { db, settings, workpapers } = fakeDb({});
        const r = await runAuditWorkpaperSampleReview(db);
        expect(r).toEqual({ candidates: 0, drawn: 0, assigned: 0, unassigned: 0, reassigned: 0, proposalsRaised: 0, tenantsErrored: 0 });
        expect(settings).not.toHaveBeenCalled();
        expect((workpapers.mock.calls[0][0] as unknown as { where: Record<string, unknown> }).where.tenantId).toBeUndefined();
        expect(lastSweep()).toMatchObject({ outcome: 'no_workpapers' });
    });
});

describe('the draw', () => {
    it("drains every page of candidates, draws them under the tenant's own seed and audits each row read back", async () => {
        const candidates = Array.from({ length: DRAIN_PAGE_SIZE + 1 }, (_, i) => ({
            id: `wp-${String(i).padStart(4, '0')}`,
            tenantId: 't1',
            periodLabel: '2026-Q3',
            auditorAgentId: i === 0 ? 'ag-unregistered' : 'ag-1',
        }));
        const { db, workpapers, createMany } = fakeDb({
            candidates,
            members: [{ id: 'm1', tenantId: 't1', userId: 'u-elena', status: 'ACTIVE', lineOfDefence: 'THIRD' }],
            auditors: [{ id: 'ag-1', tenantId: 't1', ownerUserId: 'u-georgi' }],
            created: [
                { id: 'rv-1', tenantId: 't1', workpaperId: 'wp-0000', samplingEpoch: 'e', samplePercent: 100, assignedToUserId: null, unassignedReason: 'AUDITOR_OWNER_UNKNOWN', assignmentPoolSize: 0 },
                { id: 'rv-2', tenantId: 't1', workpaperId: 'wp-0001', samplingEpoch: 'e', samplePercent: 100, assignedToUserId: 'u-elena', unassignedReason: null, assignmentPoolSize: 1 },
            ],
        });
        const r = await runAuditWorkpaperSampleReview(db, { tenantId: 't1', now: NOW });
        expect(r).toMatchObject({ candidates: DRAIN_PAGE_SIZE + 1, drawn: DRAIN_PAGE_SIZE + 1, assigned: DRAIN_PAGE_SIZE, unassigned: 1 });
        expect(workpapers).toHaveBeenCalledTimes(2);
        const second = workpapers.mock.calls[1][0] as unknown as { cursor: { id: string }; skip: number; where: { tenantId: string } };
        expect(second.cursor).toEqual({ id: `wp-${String(DRAIN_PAGE_SIZE - 1).padStart(4, '0')}` });
        expect(second.skip).toBe(1);
        expect(second.where.tenantId).toBe('t1');
        const rows = (createMany.mock.calls[0] as unknown as [{ data: { workpaperId: string; unassignedReason: string | null }[] }])[0].data;
        expect(rows[0]).toMatchObject({ workpaperId: 'wp-0000', unassignedReason: 'AUDITOR_OWNER_UNKNOWN' });
        expect(jest.mocked(appendAuditEntry).mock.calls.map((c) => c[0].action)).toEqual(['AUDIT_WORKPAPER_SAMPLED', 'AUDIT_WORKPAPER_SAMPLED']);
        expect(lastSweep()).toMatchObject({ outcome: 'completed' });
    });

    it('counts a refused draw as an errored tenant and reports partial, naming an Error by its name', async () => {
        const warn = jest.spyOn(logger, 'warn').mockImplementation(() => undefined);
        const world = (createMany: () => Promise<unknown>) =>
            fakeDb({
                candidates: [{ id: 'wp-1', tenantId: 't1', periodLabel: '2026-Q3', auditorAgentId: 'ag-1' }],
                createMany,
                created: [],
            }).db;
        const thrown = await runAuditWorkpaperSampleReview(world(async () => Promise.reject(new RangeError('no'))), { now: NOW, seed: 'seed' });
        expect(thrown).toMatchObject({ drawn: 0, tenantsErrored: 1 });
        expect(lastSweep()).toMatchObject({ outcome: 'partial' });
        await runAuditWorkpaperSampleReview(world(async () => Promise.reject('refused')), { now: NOW, seed: 'seed' });
        expect(warn.mock.calls.map((c) => (c[1] as { error: string }).error)).toEqual(['RangeError', 'unknown']);
    });

    it('reports an error and rethrows when a read fails', async () => {
        const { db } = fakeDb({});
        (db.auditWorkpaper.findMany as unknown as jest.Mock).mockRejectedValueOnce(new Error('db down'));
        await expect(runAuditWorkpaperSampleReview(db, { now: NOW })).rejects.toThrow('db down');
        expect(lastSweep()).toMatchObject({ outcome: 'error', drawn: 0 });
    });
});

describe('re-assigning pending reviews', () => {
    function row(id: string, over: Partial<Pending> = {}): Pending {
        return {
            id,
            tenantId: 't2',
            workpaperId: `wp-${id}`,
            samplingEpoch: 'audit-workpaper-review@2026-Q3',
            assignedToUserId: 'u-gone',
            unassignedReason: null,
            workpaper: { auditorAgentId: 'ag-2' },
            ...over,
        };
    }

    it('keeps an eligible reviewer and an unchanged refusal, and moves only the rest, counting what moved', async () => {
        const warn = jest.spyOn(logger, 'warn').mockImplementation(() => undefined);
        const { db, updateMany } = fakeDb({
            pending: [
                row('p1', { assignedToUserId: 'u-elena' }),
                row('p2', { assignedToUserId: null, unassignedReason: 'AUDITOR_OWNER_UNKNOWN', workpaper: { auditorAgentId: 'ag-unknown' } }),
                row('p3'),
                row('p4'),
                row('p5'),
                row('p6', { tenantId: 't3', workpaper: { auditorAgentId: 'ag-t3' } }),
            ],
            members: [{ id: 'm1', tenantId: 't2', userId: 'u-elena', status: 'ACTIVE', lineOfDefence: 'THIRD' }],
            auditors: [{ id: 'ag-2', tenantId: 't2', ownerUserId: 'u-georgi' }],
            updateMany: async (id) => {
                if (id === 'p4') return { count: 0 };
                if (id === 'p5') throw new TypeError('bad');
                if (id === 'p6') throw 'refused';
                return { count: 1 };
            },
        });
        const r = await runAuditWorkpaperSampleReview(db, { now: NOW, seed: 'seed' });
        expect(r).toMatchObject({ reassigned: 1, tenantsErrored: 2 });
        expect(updateMany.mock.calls.map((c) => (c[0] as { where: { id: string } }).where.id)).toEqual(['p3', 'p4', 'p5', 'p6']);
        expect((updateMany.mock.calls[0][0] as unknown as { data: { assignedToUserId: string } }).data.assignedToUserId).toBe('u-elena');
        expect((updateMany.mock.calls[3][0] as unknown as { data: { unassignedReason: string } }).data.unassignedReason).toBe('AUDITOR_OWNER_UNKNOWN');
        const audit = jest.mocked(appendAuditEntry).mock.calls[0][0];
        expect(audit).toMatchObject({ action: 'AUDIT_WORKPAPER_SAMPLE_REASSIGNED', entityId: 'p3' });
        expect(warn.mock.calls.map((c) => (c[1] as { error: string }).error)).toEqual(['TypeError', 'unknown']);
    });
});

describe('healing dissents', () => {
    it('raises each unraised dissent, counting only what was raised, and reports a failure', async () => {
        const warn = jest.spyOn(logger, 'warn').mockImplementation(() => undefined);
        mockRaise
            .mockResolvedValueOnce({ raised: true })
            .mockResolvedValueOnce({ raised: false })
            .mockRejectedValueOnce(new SyntaxError('no'))
            .mockRejectedValueOnce(7);
        const { db } = fakeDb({
            unraised: [
                { id: 'd1', tenantId: 't1' },
                { id: 'd2', tenantId: 't1' },
                { id: 'd3', tenantId: 't1' },
                { id: 'd4', tenantId: 't1' },
            ],
        });
        const r = await runAuditWorkpaperSampleReview(db, { now: NOW });
        expect(r).toMatchObject({ proposalsRaised: 1, tenantsErrored: 2 });
        expect(mockRaise.mock.calls.map((c) => c[1])).toEqual(['d1', 'd2', 'd3', 'd4']);
        expect((mockRaise.mock.calls[0][0] as { tenantId: string }).tenantId).toBe('t1');
        expect(warn.mock.calls.map((c) => (c[1] as { error: string }).error)).toEqual(['SyntaxError', 'unknown']);
        expect(lastSweep()).toMatchObject({ outcome: 'partial' });
    });
});
