/* eslint-disable @typescript-eslint/no-explicit-any -- standard
 * test-mock pattern; per-line typing has poor cost/benefit ratio. */

/**
 * Unit tests for `src/app-layer/usecases/evidence-maintenance.ts`.
 *
 * Roadmap Q1 — Evidence + files. Two background-job functions
 * that take a raw tenantId (not RequestContext) and use withTenantDb
 * for RLS-context binding. Mocks Prisma db and
 * the audit-writer entry point.
 *
 * Covers:
 *   - reconcileUnlinkedEvidence — cutoff parameter, deletedAt
 *     exclusion, EVIDENCE_UNLINKED_WARNING audit emission, return
 *     shape with flagged count + items.
 *   - detectBrokenEvidence — 3 break reasons (missing_file_record_id,
 *     file_record_not_found, file_record_deleted/failed),
 *     EVIDENCE_BROKEN_DETECTED emission, return shape.
 */

const mockDb = {
    evidence: { findMany: jest.fn() },
    fileRecord: { findUnique: jest.fn() },
} as any;

jest.mock('@/lib/db-context', () => ({
    withTenantDb: jest.fn(async (_id: string, fn: (db: any) => any) => fn(mockDb)),
}));

const mockAppendAuditEntry = jest.fn();
jest.mock('@/lib/audit/audit-writer', () => ({
    appendAuditEntry: mockAppendAuditEntry,
}));

import {
    reconcileUnlinkedEvidence,
    detectBrokenEvidence,
} from '@/app-layer/usecases/evidence-maintenance';

beforeEach(() => {
    jest.clearAllMocks();
});

// ─── reconcileUnlinkedEvidence ─────────────────────────────────────

describe('reconcileUnlinkedEvidence', () => {
    it('queries for FILE evidence with no control links older than the cutoff', async () => {
        (mockDb.evidence.findMany as jest.Mock).mockResolvedValue([]);
        const before = Date.now();
        await reconcileUnlinkedEvidence('tenant-1', 60);
        const args = (mockDb.evidence.findMany as jest.Mock).mock.calls[0][0];
        // EP-3 — Evidence↔Control is a many-to-many join now; "unlinked" means
        // the evidence has no EvidenceControlLink rows at all.
        expect(args.where).toMatchObject({
            tenantId: 'tenant-1',
            type: 'FILE',
            evidenceControlLinks: { none: {} },
            deletedAt: null,
        });
        const cutoff = args.where.createdAt.lt as Date;
        const delta = before - cutoff.getTime();
        expect(delta).toBeGreaterThan(60 * 60_000 - 5_000);
        expect(delta).toBeLessThan(60 * 60_000 + 5_000);
    });

    it('emits EVIDENCE_UNLINKED_WARNING audit per unlinked row', async () => {
        (mockDb.evidence.findMany as jest.Mock).mockResolvedValue([
            { id: 'ev-1', title: 'A', fileName: 'a.pdf', createdAt: new Date() },
            { id: 'ev-2', title: 'B', fileName: 'b.pdf', createdAt: new Date() },
        ]);

        const res = await reconcileUnlinkedEvidence('tenant-1');

        expect(res.flagged).toBe(2);
        expect(res.items).toHaveLength(2);
        expect(mockAppendAuditEntry).toHaveBeenCalledTimes(2);
        const first = mockAppendAuditEntry.mock.calls[0][0];
        expect(first.action).toBe('EVIDENCE_UNLINKED_WARNING');
        expect(first.actorType).toBe('JOB');
        expect(first.tenantId).toBe('tenant-1');
    });

    it('does NOT audit when nothing is unlinked (no-op path)', async () => {
        (mockDb.evidence.findMany as jest.Mock).mockResolvedValue([]);
        const res = await reconcileUnlinkedEvidence('tenant-1');
        expect(res.flagged).toBe(0);
        expect(mockAppendAuditEntry).not.toHaveBeenCalled();
    });

    it('honours the olderThanMinutes parameter (default 60 vs custom)', async () => {
        (mockDb.evidence.findMany as jest.Mock).mockResolvedValue([]);
        const before = Date.now();
        await reconcileUnlinkedEvidence('tenant-1', 5); // 5-minute cutoff
        const cutoff = (mockDb.evidence.findMany as jest.Mock).mock.calls[0][0].where.createdAt.lt as Date;
        const delta = before - cutoff.getTime();
        expect(delta).toBeGreaterThan(5 * 60_000 - 5_000);
        expect(delta).toBeLessThan(5 * 60_000 + 5_000);
    });
});

// ─── detectBrokenEvidence ──────────────────────────────────────────

describe('detectBrokenEvidence', () => {
    it('flags evidence with no fileRecordId as missing_file_record_id', async () => {
        (mockDb.evidence.findMany as jest.Mock).mockResolvedValue([
            { id: 'ev-1', title: 'A', fileRecordId: null },
        ]);

        const res = await detectBrokenEvidence('tenant-1');

        expect(res.broken).toBe(1);
        expect(res.items[0]).toEqual({ id: 'ev-1', title: 'A', reason: 'missing_file_record_id' });
    });

    it('flags evidence whose fileRecord row is missing as file_record_not_found', async () => {
        (mockDb.evidence.findMany as jest.Mock).mockResolvedValue([
            { id: 'ev-1', title: 'A', fileRecordId: 'fr-orphan' },
        ]);
        (mockDb.fileRecord.findUnique as jest.Mock).mockResolvedValue(null);

        const res = await detectBrokenEvidence('tenant-1');

        expect(res.items[0]).toEqual({ id: 'ev-1', title: 'A', reason: 'file_record_not_found' });
    });

    it('flags DELETED file records as file_record_deleted', async () => {
        (mockDb.evidence.findMany as jest.Mock).mockResolvedValue([
            { id: 'ev-1', title: 'A', fileRecordId: 'fr-1' },
        ]);
        (mockDb.fileRecord.findUnique as jest.Mock).mockResolvedValue({ status: 'DELETED' });

        const res = await detectBrokenEvidence('tenant-1');

        expect(res.items[0]).toEqual({ id: 'ev-1', title: 'A', reason: 'file_record_deleted' });
    });

    it('flags FAILED file records as file_record_failed', async () => {
        (mockDb.evidence.findMany as jest.Mock).mockResolvedValue([
            { id: 'ev-1', title: 'A', fileRecordId: 'fr-1' },
        ]);
        (mockDb.fileRecord.findUnique as jest.Mock).mockResolvedValue({ status: 'FAILED' });

        const res = await detectBrokenEvidence('tenant-1');

        expect(res.items[0]).toEqual({ id: 'ev-1', title: 'A', reason: 'file_record_failed' });
    });

    it('does NOT flag STORED file records (happy path)', async () => {
        (mockDb.evidence.findMany as jest.Mock).mockResolvedValue([
            { id: 'ev-1', title: 'A', fileRecordId: 'fr-1' },
        ]);
        (mockDb.fileRecord.findUnique as jest.Mock).mockResolvedValue({ status: 'STORED' });

        const res = await detectBrokenEvidence('tenant-1');

        expect(res.broken).toBe(0);
        expect(mockAppendAuditEntry).not.toHaveBeenCalled();
    });

    it('emits EVIDENCE_BROKEN_DETECTED audit per broken row', async () => {
        (mockDb.evidence.findMany as jest.Mock).mockResolvedValue([
            { id: 'ev-1', title: 'A', fileRecordId: null },
            { id: 'ev-2', title: 'B', fileRecordId: 'fr-x' },
        ]);
        (mockDb.fileRecord.findUnique as jest.Mock).mockResolvedValue(null);

        await detectBrokenEvidence('tenant-1');

        expect(mockAppendAuditEntry).toHaveBeenCalledTimes(2);
        const first = mockAppendAuditEntry.mock.calls[0][0];
        expect(first.action).toBe('EVIDENCE_BROKEN_DETECTED');
        expect(first.actorType).toBe('JOB');
    });
});
