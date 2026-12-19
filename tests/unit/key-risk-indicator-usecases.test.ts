/* eslint-disable @typescript-eslint/no-explicit-any -- test doubles for the
 * tenant-scoped Prisma client; typing every delegate adds nothing here. */
/**
 * Key risk indicator usecases: creation defaults, the list's reading
 * attachment, the reading write (breach, remediation task, its failure path),
 * the per-risk breach signal and the reading history window.
 *
 * `computeRag` has its own table test in kri.test.ts; the database
 * round trip is tests/integration/kri-readings.test.ts. This file pins the
 * branches neither reaches: what is stored when a field is left out, what the
 * list attaches when a KRI has no readings, and what a reading does when its
 * remediation task cannot be made.
 */

const mockDb = {
    keyRiskIndicator: {
        create: jest.fn(),
        updateMany: jest.fn(),
        deleteMany: jest.fn(),
        findMany: jest.fn(),
        findFirst: jest.fn(),
    },
    kriReading: {
        findMany: jest.fn(),
        findFirst: jest.fn(),
        create: jest.fn(),
        update: jest.fn(),
        groupBy: jest.fn(),
    },
    risk: { findFirst: jest.fn() },
} as any;

jest.mock('@/lib/db-context', () => ({
    runInTenantContext: jest.fn(async (_ctx: any, fn: (db: any) => any) => fn(mockDb)),
}));

const mockLogEvent = jest.fn();
jest.mock('@/app-layer/events/audit', () => ({
    logEvent: (...a: unknown[]) => mockLogEvent(...a),
}));

const mockCreateTask = jest.fn();
const mockAddTaskLink = jest.fn();
jest.mock('@/app-layer/usecases/task', () => ({
    createTask: (...a: unknown[]) => mockCreateTask(...a),
    addTaskLink: (...a: unknown[]) => mockAddTaskLink(...a),
}));

const mockAssertMember = jest.fn();
jest.mock('@/app-layer/domain/tenant-member-reference', () => ({
    assertActiveTenantMember: (...a: unknown[]) => mockAssertMember(...a),
}));

const mockWarn = jest.fn();
jest.mock('@/lib/observability', () => ({
    logger: { warn: (...a: unknown[]) => mockWarn(...a), info: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

import { makeRequestContext } from '../helpers/make-context';
import {
    createKri,
    updateKri,
    deleteKri,
    listKris,
    recordReading,
    batchRecordReadings,
    getRiskKriBreaches,
    getReadings,
} from '@/app-layer/usecases/key-risk-indicator';

const editor = makeRequestContext('EDITOR');
const reader = makeRequestContext('READER');

beforeEach(() => {
    jest.clearAllMocks();
    mockAssertMember.mockResolvedValue(undefined);
});

describe('createKri', () => {
    it('stores the documented defaults for every field left out', async () => {
        mockDb.keyRiskIndicator.create.mockImplementation(async (a: any) => ({ id: 'kri-1', ...a.data }));
        await createKri(editor, { name: 'Phishing click rate' });
        expect(mockDb.keyRiskIndicator.create).toHaveBeenCalledWith({
            data: {
                tenantId: 'tenant-1', name: 'Phishing click rate', riskId: null, description: null,
                unit: null, direction: 'HIGHER_IS_WORSE', greenMax: null, amberMax: null,
                frequency: 'MONTHLY', ownerUserId: null, targetValue: null, automationRuleId: null,
            },
        });
        expect(mockAssertMember).toHaveBeenCalledWith(mockDb, 'tenant-1', undefined, expect.objectContaining({ code: 'INVALID_OWNER' }));
    });

    it('stores every value it is given', async () => {
        mockDb.keyRiskIndicator.create.mockImplementation(async (a: any) => ({ id: 'kri-1', ...a.data }));
        await createKri(editor, {
            name: 'Patch latency', riskId: 'risk-1', description: 'Days to patch', unit: 'days',
            direction: 'LOWER_IS_WORSE', greenMax: 10, amberMax: 20, frequency: 'WEEKLY',
            ownerUserId: 'user-2', targetValue: 7, automationRuleId: 'rule-1',
        });
        expect(mockDb.keyRiskIndicator.create.mock.calls[0][0].data).toEqual({
            tenantId: 'tenant-1', name: 'Patch latency', riskId: 'risk-1', description: 'Days to patch',
            unit: 'days', direction: 'LOWER_IS_WORSE', greenMax: 10, amberMax: 20, frequency: 'WEEKLY',
            ownerUserId: 'user-2', targetValue: 7, automationRuleId: 'rule-1',
        });
    });

    it('is refused to a reader before anything is read', async () => {
        await expect(createKri(reader, { name: 'x' })).rejects.toThrow();
        expect(mockDb.keyRiskIndicator.create).not.toHaveBeenCalled();
    });
});

describe('updateKri', () => {
    it('does not look a risk up when the patch names none', async () => {
        await updateKri(editor, 'kri-1', { name: 'Renamed' });
        expect(mockDb.risk.findFirst).not.toHaveBeenCalled();
        expect(mockDb.keyRiskIndicator.updateMany).toHaveBeenCalledWith({
            where: { id: 'kri-1', tenantId: 'tenant-1' }, data: { name: 'Renamed' },
        });
    });

    it('refuses a risk the tenant does not hold, and writes nothing', async () => {
        mockDb.risk.findFirst.mockResolvedValue(null);
        await expect(updateKri(editor, 'kri-1', { riskId: 'risk-other' })).rejects.toThrow('Risk not found.');
        expect(mockDb.keyRiskIndicator.updateMany).not.toHaveBeenCalled();
    });

    it('links a live risk of the tenant', async () => {
        mockDb.risk.findFirst.mockResolvedValue({ id: 'risk-1' });
        await updateKri(editor, 'kri-1', { riskId: 'risk-1' });
        expect(mockDb.risk.findFirst).toHaveBeenCalledWith({
            where: { id: 'risk-1', tenantId: 'tenant-1', deletedAt: null }, select: { id: true },
        });
        expect(mockDb.keyRiskIndicator.updateMany).toHaveBeenCalled();
    });
});

describe('deleteKri', () => {
    it('deletes only within the tenant', async () => {
        await deleteKri(editor, 'kri-1');
        expect(mockDb.keyRiskIndicator.deleteMany).toHaveBeenCalledWith({ where: { id: 'kri-1', tenantId: 'tenant-1' } });
    });

    it('is refused to a reader', async () => {
        await expect(deleteKri(reader, 'kri-1')).rejects.toThrow();
        expect(mockDb.keyRiskIndicator.deleteMany).not.toHaveBeenCalled();
    });
});

describe('listKris', () => {
    it('reads no readings when the tenant has no KRIs', async () => {
        mockDb.keyRiskIndicator.findMany.mockResolvedValue([]);
        await expect(listKris(reader)).resolves.toEqual([]);
        expect(mockDb.kriReading.findMany).not.toHaveBeenCalled();
        const where = mockDb.keyRiskIndicator.findMany.mock.calls[0][0].where;
        expect(where).toEqual({ tenantId: 'tenant-1' });
    });

    it('filters by risk and by active flag only when asked, false included', async () => {
        mockDb.keyRiskIndicator.findMany.mockResolvedValue([]);
        await listKris(reader, { riskId: 'risk-1', isActive: false });
        expect(mockDb.keyRiskIndicator.findMany.mock.calls[0][0].where).toEqual({
            tenantId: 'tenant-1', riskId: 'risk-1', isActive: false,
        });
    });

    it('attaches each KRI its own newest reading and an oldest-first window of twelve', async () => {
        mockDb.keyRiskIndicator.findMany.mockResolvedValue([{ id: 'kri-a' }, { id: 'kri-b' }]);
        // Newest first, as the query orders them; 14 readings for A, none for B.
        const readings = Array.from({ length: 14 }, (_, i) => ({ id: `r${i}`, kriId: 'kri-a', value: 100 - i }));
        mockDb.kriReading.findMany.mockResolvedValue(readings);

        const [a, b] = await listKris(reader);

        expect(mockDb.kriReading.findMany.mock.calls[0][0].where).toEqual({
            tenantId: 'tenant-1', kriId: { in: ['kri-a', 'kri-b'] },
        });
        expect(a.latestReading).toEqual({ id: 'r0', kriId: 'kri-a', value: 100 });
        expect(a.sparkline).toEqual([89, 90, 91, 92, 93, 94, 95, 96, 97, 98, 99, 100]);
        expect(b.latestReading).toBeNull();
        expect(b.sparkline).toEqual([]);
    });
});

describe('recordReading', () => {
    const kri = { id: 'kri-1', name: 'Open criticals', direction: 'HIGHER_IS_WORSE', greenMax: 5, amberMax: 10, riskId: 'risk-1', ownerUserId: 'owner-1' };

    beforeEach(() => {
        mockDb.kriReading.create.mockImplementation(async (a: any) => ({ id: 'reading-1', ...a.data }));
    });

    it('refuses a KRI the tenant does not hold', async () => {
        mockDb.keyRiskIndicator.findFirst.mockResolvedValue(null);
        await expect(recordReading(editor, 'kri-x', { value: 1 })).rejects.toThrow('KRI not found');
        expect(mockDb.kriReading.create).not.toHaveBeenCalled();
    });

    it('records the caller and no note by default, and raises nothing on a first GREEN reading', async () => {
        mockDb.keyRiskIndicator.findFirst.mockResolvedValue(kri);
        mockDb.kriReading.findFirst.mockResolvedValue(null);

        const out = await recordReading(editor, 'kri-1', { value: 3 });

        expect(mockDb.kriReading.create.mock.calls[0][0].data).toEqual({
            tenantId: 'tenant-1', kriId: 'kri-1', value: 3, ragStatus: 'GREEN', recordedBy: 'user-1', note: null,
        });
        expect(out).toEqual({
            reading: { id: 'reading-1', value: 3, ragStatus: 'GREEN' }, breached: false, rag: 'GREEN', remediationTaskId: null,
        });
        expect(mockLogEvent).not.toHaveBeenCalled();
        expect(mockCreateTask).not.toHaveBeenCalled();
    });

    it('a first reading straight into RED is not a breach: there was nothing to cross from', async () => {
        mockDb.keyRiskIndicator.findFirst.mockResolvedValue(kri);
        mockDb.kriReading.findFirst.mockResolvedValue(null);
        const out = await recordReading(editor, 'kri-1', { value: 50 });
        expect(out.rag).toBe('RED');
        expect(out.breached).toBe(false);
        expect(mockCreateTask).not.toHaveBeenCalled();
    });

    it('audits a crossing into AMBER without opening a task', async () => {
        mockDb.keyRiskIndicator.findFirst.mockResolvedValue(kri);
        mockDb.kriReading.findFirst.mockResolvedValue({ ragStatus: 'GREEN' });

        const out = await recordReading(editor, 'kri-1', { value: 7, note: 'weekly', recordedBy: 'system' });

        expect(out.breached).toBe(true);
        expect(mockDb.kriReading.create.mock.calls[0][0].data).toMatchObject({ recordedBy: 'system', note: 'weekly' });
        expect(mockLogEvent).toHaveBeenCalledWith(mockDb, editor, expect.objectContaining({
            action: 'KRI_THRESHOLD_BREACH',
            detailsJson: expect.objectContaining({ toStatus: 'AMBER', fromStatus: 'GREEN' }),
        }));
        expect(mockCreateTask).not.toHaveBeenCalled();
    });

    it('a crossing into RED on a risk-linked KRI opens a task for the owner, links it and pins it to the reading', async () => {
        mockDb.keyRiskIndicator.findFirst.mockResolvedValue(kri);
        mockDb.kriReading.findFirst.mockResolvedValue({ ragStatus: 'AMBER' });
        mockCreateTask.mockResolvedValue({ id: 'task-9' });

        const out = await recordReading(editor, 'kri-1', { value: 11 });

        expect(mockCreateTask).toHaveBeenCalledWith(editor, expect.objectContaining({
            title: 'Remediate breached KRI: Open criticals', priority: 'P1', source: 'RISK_MONITOR', assigneeUserId: 'owner-1',
        }));
        expect(mockAddTaskLink).toHaveBeenCalledWith(editor, 'task-9', 'RISK', 'risk-1');
        expect(mockDb.kriReading.update).toHaveBeenCalledWith({ where: { id: 'reading-1' }, data: { remediationTaskId: 'task-9' } });
        expect(out.remediationTaskId).toBe('task-9');
    });

    it('a task for an owner-less KRI is left unassigned', async () => {
        mockDb.keyRiskIndicator.findFirst.mockResolvedValue({ ...kri, ownerUserId: null });
        mockDb.kriReading.findFirst.mockResolvedValue({ ragStatus: 'GREEN' });
        mockCreateTask.mockResolvedValue({ id: 'task-9' });
        await recordReading(editor, 'kri-1', { value: 11 });
        expect(mockCreateTask.mock.calls[0][1].assigneeUserId).toBeUndefined();
    });

    it('a crossing into RED on a KRI linked to no risk opens no task', async () => {
        mockDb.keyRiskIndicator.findFirst.mockResolvedValue({ ...kri, riskId: null });
        mockDb.kriReading.findFirst.mockResolvedValue({ ragStatus: 'GREEN' });
        const out = await recordReading(editor, 'kri-1', { value: 11 });
        expect(out.breached).toBe(true);
        expect(mockCreateTask).not.toHaveBeenCalled();
        expect(out.remediationTaskId).toBeNull();
    });

    it('keeps the reading when the task cannot be made, and logs why', async () => {
        mockDb.keyRiskIndicator.findFirst.mockResolvedValue(kri);
        mockDb.kriReading.findFirst.mockResolvedValue({ ragStatus: 'GREEN' });
        mockCreateTask.mockRejectedValue(new Error('task store down'));

        const out = await recordReading(editor, 'kri-1', { value: 11 });

        expect(out).toMatchObject({ breached: true, rag: 'RED', remediationTaskId: null });
        expect(mockWarn).toHaveBeenCalledWith('kri-breach remediation task spawn failed', expect.objectContaining({ kriId: 'kri-1', error: 'task store down' }));
    });

    it('logs a thrown non-Error as its string', async () => {
        mockDb.keyRiskIndicator.findFirst.mockResolvedValue(kri);
        mockDb.kriReading.findFirst.mockResolvedValue({ ragStatus: 'GREEN' });
        mockCreateTask.mockResolvedValue({ id: 'task-9' });
        mockAddTaskLink.mockRejectedValue('link refused');

        const out = await recordReading(editor, 'kri-1', { value: 11 });

        expect(out.remediationTaskId).toBeNull();
        expect(mockWarn.mock.calls[0][1].error).toBe('link refused');
    });
});

describe('batchRecordReadings', () => {
    it('records each reading in order as the system', async () => {
        mockDb.keyRiskIndicator.findFirst.mockResolvedValue({ id: 'k', name: 'k', direction: 'HIGHER_IS_WORSE', greenMax: null, amberMax: null, riskId: null });
        mockDb.kriReading.findFirst.mockResolvedValue(null);
        mockDb.kriReading.create.mockImplementation(async (a: any) => ({ id: `r-${a.data.kriId}`, ...a.data }));

        const out = await batchRecordReadings(editor, [{ kriId: 'k1', value: 1 }, { kriId: 'k2', value: 2, note: 'n' }]);

        expect(out.map((o) => o.reading.id)).toEqual(['r-k1', 'r-k2']);
        expect(mockDb.kriReading.create.mock.calls.map((c: any[]) => c[0].data.recordedBy)).toEqual(['system', 'system']);
    });
});

describe('getRiskKriBreaches', () => {
    it('is empty, and reads no readings, for a risk with no active KRI', async () => {
        mockDb.keyRiskIndicator.findMany.mockResolvedValue([]);
        await expect(getRiskKriBreaches(reader, 'risk-1')).resolves.toEqual([]);
        expect(mockDb.kriReading.groupBy).not.toHaveBeenCalled();
    });

    it('names only KRIs whose NEWEST reading is RED, newest breach first', async () => {
        const t = (h: number) => new Date(Date.UTC(2026, 11, 1, h));
        mockDb.keyRiskIndicator.findMany.mockResolvedValue([
            { id: 'a', name: 'Alpha' }, { id: 'b', name: 'Bravo' }, { id: 'c', name: 'Charlie' }, { id: 'd', name: 'Delta' },
        ]);
        mockDb.kriReading.groupBy.mockResolvedValue([
            { kriId: 'a', _max: { recordedAt: t(1) } },
            { kriId: 'b', _max: { recordedAt: t(3) } },
            { kriId: 'c', _max: { recordedAt: t(2) } },
            { kriId: 'd', _max: { recordedAt: null } },
        ]);
        mockDb.kriReading.findMany.mockResolvedValue([
            { kriId: 'a', ragStatus: 'RED', value: 9, recordedAt: t(1) },
            // b's newest reading recovered to GREEN.
            { kriId: 'b', ragStatus: 'GREEN', value: 1, recordedAt: t(3) },
            // An older RED reading of b that shares a timestamp with c's newest.
            { kriId: 'b', ragStatus: 'RED', value: 8, recordedAt: t(2) },
            { kriId: 'c', ragStatus: 'RED', value: 7, recordedAt: t(2) },
            // A reading for a KRI the query never named.
            { kriId: 'z', ragStatus: 'RED', value: 6, recordedAt: t(1) },
        ]);

        const out = await getRiskKriBreaches(reader, 'risk-1');

        expect(out).toEqual([
            { kriId: 'c', name: 'Charlie', ragStatus: 'RED', value: 7, breachedAt: t(2) },
            { kriId: 'a', name: 'Alpha', ragStatus: 'RED', value: 9, breachedAt: t(1) },
        ]);
        expect(mockDb.kriReading.findMany.mock.calls[0][0].where.recordedAt).toEqual({ in: [t(1), t(3), t(2)] });
    });

    it('falls back to a generic name when the KRI name is missing', async () => {
        const at = new Date('2026-12-01T00:00:00Z');
        mockDb.keyRiskIndicator.findMany.mockResolvedValue([{ id: 'a', name: undefined }]);
        mockDb.kriReading.groupBy.mockResolvedValue([{ kriId: 'a', _max: { recordedAt: at } }]);
        mockDb.kriReading.findMany.mockResolvedValue([{ kriId: 'a', ragStatus: 'RED', value: 1, recordedAt: at }]);
        const [only] = await getRiskKriBreaches(reader, 'risk-1');
        expect(only.name).toBe('Key risk indicator');
    });
});

describe('getReadings', () => {
    it('reads the newest hundred by default, with no lower bound', async () => {
        mockDb.kriReading.findMany.mockResolvedValue([]);
        await getReadings(reader, 'kri-1');
        expect(mockDb.kriReading.findMany).toHaveBeenCalledWith({
            where: { tenantId: 'tenant-1', kriId: 'kri-1' }, orderBy: { recordedAt: 'desc' }, take: 100,
        });
    });

    it('bounds by date when asked and caps the limit at a thousand', async () => {
        mockDb.kriReading.findMany.mockResolvedValue([]);
        const since = new Date('2026-01-01T00:00:00Z');
        await getReadings(reader, 'kri-1', { since, limit: 5000 });
        expect(mockDb.kriReading.findMany).toHaveBeenCalledWith({
            where: { tenantId: 'tenant-1', kriId: 'kri-1', recordedAt: { gte: since } }, orderBy: { recordedAt: 'desc' }, take: 1000,
        });
    });
});
