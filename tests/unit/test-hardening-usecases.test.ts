/**
 * The three test-hardening usecases — evidence verification, the audit-pack
 * snapshot of a run, and the evidence bundle export — over a fake database.
 * `tests/unit/test-hardening.test.ts` covers the hashing helpers;
 * `tests/integration/test-hardening-usecase.test.ts` the happy paths against
 * Postgres. This file holds the branches neither reaches: unverifiable and
 * hashless links, a run or pack that is missing, sparse rows, and the CSV's
 * quoting, neutralisation and truncation note.
 */
const mockDb = {
    controlTestRun: { findFirst: jest.fn(), findMany: jest.fn() },
    fileRecord: { findMany: jest.fn() },
    auditPack: { findFirst: jest.fn() },
    auditPackItem: { findFirst: jest.fn(), create: jest.fn() },
};

jest.mock('@/lib/db-context', () => ({
    runInTenantContext: (_ctx: unknown, fn: (db: unknown) => unknown) => fn(mockDb),
}));

const mockVerifyFileIntegrity = jest.fn();
jest.mock('@/app-layer/usecases/audit-hardening', () => ({
    readStoredFileIntegrity: (...args: unknown[]) => mockVerifyFileIntegrity(...args),
}));

const mockLogEvent = jest.fn();
jest.mock('@/app-layer/events/audit', () => ({
    logEvent: (...args: unknown[]) => mockLogEvent(...args),
}));

jest.mock('@/lib/content-i18n/dictionary', () => ({
    localizeContentText: (locale: string, text: string) => `[${locale}]${text}`,
}));

import {
    exportTestEvidenceBundle,
    snapshotTestRun,
    verifyRunEvidence,
} from '@/app-layer/usecases/test-hardening';
import { makeRequestContext } from '../helpers/make-context';

const ctx = makeRequestContext('ADMIN');

beforeEach(() => {
    jest.clearAllMocks();
    mockDb.fileRecord.findMany.mockResolvedValue([]);
    mockDb.auditPackItem.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
        id: 'item-new',
        ...data,
    }));
});

describe('verifyRunEvidence', () => {
    it('refuses a role that cannot view tests', async () => {
        await expect(verifyRunEvidence(makeRequestContext('CLIENT'), 'run-1')).rejects.toMatchObject({ status: 403 });
        expect(mockDb.controlTestRun.findFirst).not.toHaveBeenCalled();
    });

    it('answers 404 for a run the workspace does not hold', async () => {
        mockDb.controlTestRun.findFirst.mockResolvedValue(null);
        await expect(verifyRunEvidence(ctx, 'run-x')).rejects.toMatchObject({ status: 404 });
        expect(mockDb.controlTestRun.findFirst).toHaveBeenCalledWith(
            expect.objectContaining({ where: { id: 'run-x', tenantId: 'tenant-1' } }),
        );
    });

    it('reads no file records when the run has no FILE link', async () => {
        mockDb.controlTestRun.findFirst.mockResolvedValue({
            id: 'run-1',
            testPlan: null,
            evidence: [
                { id: 'l1', kind: 'LINK', fileId: null, sha256Hash: null },
                // A FILE link without a file id is judged like a non-file link.
                { id: 'l2', kind: 'FILE', fileId: null, sha256Hash: 'abc' },
            ],
        });

        const out = await verifyRunEvidence(ctx, 'run-1');

        expect(mockDb.fileRecord.findMany).not.toHaveBeenCalled();
        expect(mockVerifyFileIntegrity).not.toHaveBeenCalled();
        expect(out).toMatchObject({
            runId: 'run-1',
            planName: undefined,
            totalLinks: 2,
            fileLinks: 1,
            verified: 0,
            mismatches: 0,
            unverifiable: 1,
            // The FILE link with no file id cannot be verified, so it fails.
            integrityOk: false,
        });
        expect(out.details).toEqual([
            { linkId: 'l1', kind: 'LINK', fileId: null, storedHash: null, computedHash: null, matches: null, error: null },
            { linkId: 'l2', kind: 'FILE', fileId: null, storedHash: 'abc', computedHash: null, matches: null, error: null },
        ]);
    });

    it('judges each FILE link by its recomputed hash, and an unreadable one as failed only when it was hashed', async () => {
        mockDb.controlTestRun.findFirst.mockResolvedValue({
            id: 'run-1',
            testPlan: { name: 'Quarterly access check' },
            evidence: [
                { id: 'match', kind: 'FILE', fileId: 'f-match', sha256Hash: 'h1' },
                { id: 'mismatch', kind: 'FILE', fileId: 'f-mismatch', sha256Hash: 'h2' },
                { id: 'hashless', kind: 'FILE', fileId: 'f-hashless', sha256Hash: null },
                { id: 'gone-hashed', kind: 'FILE', fileId: 'f-gone', sha256Hash: 'h4' },
                { id: 'gone-hashless', kind: 'FILE', fileId: 'f-gone-2', sha256Hash: null },
                { id: 'odd-throw', kind: 'FILE', fileId: 'f-odd', sha256Hash: 'h6' },
            ],
        });
        mockDb.fileRecord.findMany.mockResolvedValue([
            { id: 'f-match', pathKey: 'k/match' },
            { id: 'f-mismatch', pathKey: 'k/mismatch' },
            { id: 'f-hashless', pathKey: 'k/hashless' },
            { id: 'f-odd', pathKey: 'k/odd' },
        ]);
        mockVerifyFileIntegrity.mockImplementation(async (_ctx: unknown, pathKey: string) => {
            if (pathKey === 'k/match') return { computedHash: 'h1' };
            if (pathKey === 'k/mismatch') return { computedHash: 'other' };
            if (pathKey === 'k/hashless') return { computedHash: 'fresh' };
            // A storage driver throwing something that is not an Error.
            throw 'socket closed';
        });

        const out = await verifyRunEvidence(ctx, 'run-1');

        expect(mockDb.fileRecord.findMany).toHaveBeenCalledWith({
            where: {
                tenantId: 'tenant-1',
                id: { in: ['f-match', 'f-mismatch', 'f-hashless', 'f-gone', 'f-gone-2', 'f-odd'] },
            },
            select: { id: true, pathKey: true },
        });
        // A hashless link is verified with no expected hash.
        expect(mockVerifyFileIntegrity).toHaveBeenCalledWith(ctx, 'k/hashless', undefined);
        expect(mockVerifyFileIntegrity).toHaveBeenCalledWith(ctx, 'k/match', 'h1');

        const byId = Object.fromEntries(out.details.map((d) => [d.linkId, d]));
        expect(byId.match).toMatchObject({ computedHash: 'h1', matches: true, error: null });
        expect(byId.mismatch).toMatchObject({ computedHash: 'other', matches: false, error: null });
        expect(byId.hashless).toMatchObject({ computedHash: 'fresh', matches: null, error: null });
        expect(byId['gone-hashed']).toMatchObject({ computedHash: null, matches: false, error: 'File record not found' });
        expect(byId['gone-hashless']).toMatchObject({ computedHash: null, matches: null, error: 'File record not found' });
        expect(byId['odd-throw']).toMatchObject({ computedHash: null, matches: false, error: 'Unknown error' });

        expect(out).toMatchObject({
            planName: 'Quarterly access check',
            totalLinks: 6,
            fileLinks: 6,
            verified: 1,
            mismatches: 3,
            unverifiable: 2,
            integrityOk: false,
        });
    });

    it('is integrity-ok only when every FILE link matches', async () => {
        mockDb.controlTestRun.findFirst.mockResolvedValue({
            id: 'run-1',
            testPlan: { name: 'Plan' },
            evidence: [
                { id: 'a', kind: 'FILE', fileId: 'f-a', sha256Hash: 'h' },
                { id: 'b', kind: 'NOTE', fileId: null, sha256Hash: null },
            ],
        });
        mockDb.fileRecord.findMany.mockResolvedValue([{ id: 'f-a', pathKey: 'k/a' }]);
        mockVerifyFileIntegrity.mockResolvedValue({ computedHash: 'h' });

        const out = await verifyRunEvidence(ctx, 'run-1');

        expect(out).toMatchObject({ verified: 1, mismatches: 0, unverifiable: 0, integrityOk: true });
    });
});

describe('snapshotTestRun', () => {
    const completedRun = {
        id: 'run-1',
        status: 'COMPLETED',
        result: 'PASS',
        executedAt: new Date('2026-12-01T10:00:00.000Z'),
        notes: 'All good',
        findingSummary: null,
        executedBy: { name: 'Ana', email: 'ana@example.test' },
        testPlan: { id: 'plan-1', name: 'Access review', method: 'MANUAL', frequency: 'QUARTERLY' },
        control: { id: 'ctl-1', name: 'Access control', code: 'A.5.15' },
        evidence: [
            { id: 'e1', kind: 'FILE', fileId: 'f1', url: null, sha256Hash: 'hash-1', note: null },
            { id: 'e2', kind: 'LINK', fileId: null, url: 'https://example.test', sha256Hash: null, note: 'ticket' },
        ],
    };

    function snapshotOf(): Record<string, unknown> {
        const data = mockDb.auditPackItem.create.mock.calls[0][0].data as { snapshotJson: string };
        return JSON.parse(data.snapshotJson);
    }

    it('refuses a role that cannot manage audit packs', async () => {
        await expect(snapshotTestRun(makeRequestContext('READER'), 'run-1', 'pack-1')).rejects.toMatchObject({ status: 403 });
        expect(mockDb.auditPack.findFirst).not.toHaveBeenCalled();
    });

    it('answers 404 for a pack the workspace does not hold', async () => {
        mockDb.auditPack.findFirst.mockResolvedValue(null);
        await expect(snapshotTestRun(ctx, 'run-1', 'pack-x')).rejects.toMatchObject({ status: 404 });
        expect(mockDb.controlTestRun.findFirst).not.toHaveBeenCalled();
    });

    it.each(['FROZEN', 'EXPORTED'])('refuses a %s pack', async (status) => {
        mockDb.auditPack.findFirst.mockResolvedValue({ id: 'pack-1', status });
        await expect(snapshotTestRun(ctx, 'run-1', 'pack-1')).rejects.toMatchObject({
            status: 400,
            message: 'Cannot add items to a frozen/exported pack',
        });
        expect(mockDb.controlTestRun.findFirst).not.toHaveBeenCalled();
    });

    it('answers 404 for a run the workspace does not hold', async () => {
        mockDb.auditPack.findFirst.mockResolvedValue({ id: 'pack-1', status: 'DRAFT' });
        mockDb.controlTestRun.findFirst.mockResolvedValue(null);
        await expect(snapshotTestRun(ctx, 'run-x', 'pack-1')).rejects.toMatchObject({ status: 404 });
    });

    it('refuses a run that is not completed', async () => {
        mockDb.auditPack.findFirst.mockResolvedValue({ id: 'pack-1', status: 'DRAFT' });
        mockDb.controlTestRun.findFirst.mockResolvedValue({ ...completedRun, status: 'PLANNED' });
        await expect(snapshotTestRun(ctx, 'run-1', 'pack-1')).rejects.toMatchObject({
            status: 400,
            message: 'Can only snapshot completed test runs',
        });
        expect(mockDb.auditPackItem.create).not.toHaveBeenCalled();
    });

    it('refuses a run already in the pack', async () => {
        mockDb.auditPack.findFirst.mockResolvedValue({ id: 'pack-1', status: 'DRAFT' });
        mockDb.controlTestRun.findFirst.mockResolvedValue(completedRun);
        mockDb.auditPackItem.findFirst.mockResolvedValueOnce({ id: 'item-old' });
        await expect(snapshotTestRun(ctx, 'run-1', 'pack-1')).rejects.toMatchObject({
            status: 400,
            message: 'This test run is already in the audit pack',
        });
        expect(mockDb.auditPackItem.findFirst).toHaveBeenCalledWith({
            where: { auditPackId: 'pack-1', entityType: 'TEST_RUN', entityId: 'run-1' },
        });
        expect(mockDb.auditPackItem.create).not.toHaveBeenCalled();
    });

    it('freezes the whole run, its plan, control and hashed evidence after the last item', async () => {
        mockDb.auditPack.findFirst.mockResolvedValue({ id: 'pack-1', status: 'DRAFT' });
        mockDb.controlTestRun.findFirst.mockResolvedValue(completedRun);
        mockDb.auditPackItem.findFirst
            .mockResolvedValueOnce(null) // no duplicate
            .mockResolvedValueOnce({ sortOrder: 4 }); // the last item

        const item = await snapshotTestRun(ctx, 'run-1', 'pack-1');

        expect(item).toMatchObject({ id: 'item-new', sortOrder: 5, entityType: 'TEST_RUN', entityId: 'run-1' });
        expect(mockDb.auditPackItem.create.mock.calls[0][0].data).toMatchObject({
            tenantId: 'tenant-1',
            auditPackId: 'pack-1',
        });
        const snapshot = snapshotOf();
        expect(snapshot).toMatchObject({
            snapshotVersion: 1,
            testRun: {
                id: 'run-1',
                status: 'COMPLETED',
                result: 'PASS',
                executedAt: '2026-12-01T10:00:00.000Z',
                notes: 'All good',
                findingSummary: null,
                executedBy: { name: 'Ana', email: 'ana@example.test' },
            },
            testPlan: { id: 'plan-1', name: 'Access review', method: 'MANUAL', frequency: 'QUARTERLY' },
            control: { id: 'ctl-1', name: 'Access control', code: 'A.5.15' },
            evidence: [
                { id: 'e1', kind: 'FILE', fileId: 'f1', url: null, sha256Hash: 'hash-1', note: null },
                { id: 'e2', kind: 'LINK', fileId: null, url: 'https://example.test', sha256Hash: null, note: 'ticket' },
            ],
            // Only hashed evidence is listed among the hashes.
            evidenceHashes: [{ fileId: 'f1', sha256: 'hash-1' }],
        });
        expect(typeof snapshot.capturedAt).toBe('string');

        expect(mockLogEvent).toHaveBeenCalledWith(mockDb, ctx, expect.objectContaining({
            action: 'TEST_RUN_SNAPSHOT_ADDED_TO_PACK',
            entityType: 'AuditPackItem',
            entityId: 'item-new',
            details: JSON.stringify({ runId: 'run-1', packId: 'pack-1', result: 'PASS' }),
        }));
    });

    it('writes nulls for what a sparse run does not carry, and starts an empty pack at 1', async () => {
        mockDb.auditPack.findFirst.mockResolvedValue({ id: 'pack-1', status: 'DRAFT' });
        mockDb.controlTestRun.findFirst.mockResolvedValue({
            ...completedRun,
            // A raw read can hand the timestamp back as a string.
            executedAt: '2026-11-30T09:00:00.000Z',
            executedBy: null,
            testPlan: null,
            control: null,
            evidence: [],
        });
        mockDb.auditPackItem.findFirst.mockResolvedValue(null);

        const item = await snapshotTestRun(ctx, 'run-1', 'pack-1');

        expect(item.sortOrder).toBe(1);
        expect(snapshotOf()).toMatchObject({
            testRun: { executedAt: '2026-11-30T09:00:00.000Z', executedBy: null },
            testPlan: null,
            control: null,
            evidence: [],
            evidenceHashes: [],
        });
    });

    it('keeps a run that was never executed as executedAt null', async () => {
        mockDb.auditPack.findFirst.mockResolvedValue({ id: 'pack-1', status: 'DRAFT' });
        mockDb.controlTestRun.findFirst.mockResolvedValue({ ...completedRun, executedAt: null });
        mockDb.auditPackItem.findFirst.mockResolvedValue(null);

        await snapshotTestRun(ctx, 'run-1', 'pack-1');

        expect(snapshotOf()).toMatchObject({ testRun: { executedAt: null } });
    });
});

describe('exportTestEvidenceBundle', () => {
    const fullRun = {
        id: 'run-1',
        status: 'COMPLETED',
        result: 'FAIL',
        executedAt: new Date('2026-12-01T10:00:00.000Z'),
        notes: 'line one, with a comma',
        findingSummary: '=HYPERLINK("http://evil")',
        executedBy: { email: 'ana@example.test' },
        testPlan: { name: 'Access review', method: 'MANUAL', frequency: 'QUARTERLY' },
        control: { id: 'ctl-1', name: 'Access control', code: 'A.5.15' },
        evidence: [
            { id: 'e1', kind: 'FILE', fileId: 'f1', url: null, sha256Hash: 'h1', note: null },
            { id: 'e2', kind: 'LINK', fileId: null, url: 'https://x', sha256Hash: null, note: null },
            { id: 'e3', kind: 'FILE', fileId: 'f3', url: null, sha256Hash: 'h3', note: null },
        ],
    };
    const sparseRun = {
        id: 'run-2',
        status: 'PLANNED',
        result: null,
        executedAt: null,
        notes: null,
        findingSummary: null,
        executedBy: null,
        testPlan: null,
        control: null,
        evidence: undefined,
    };

    it('refuses a role that cannot export reports', async () => {
        await expect(exportTestEvidenceBundle(makeRequestContext('CLIENT'), {})).rejects.toMatchObject({ status: 403 });
        expect(mockDb.controlTestRun.findMany).not.toHaveBeenCalled();
    });

    it('reads the newest runs, one past the cap, for the workspace alone by default', async () => {
        mockDb.controlTestRun.findMany.mockResolvedValue([]);

        const out = await exportTestEvidenceBundle(ctx, {});

        expect(out).toEqual({ rows: [], truncated: false, limit: 500 });
        const args = mockDb.controlTestRun.findMany.mock.calls[0][0];
        expect(args.where).toEqual({ tenantId: 'tenant-1' });
        expect(args.orderBy).toEqual({ createdAt: 'desc' });
        expect(args.take).toBe(501);
    });

    it('narrows by control and period', async () => {
        mockDb.controlTestRun.findMany.mockResolvedValue([]);
        const before = Date.now();

        await exportTestEvidenceBundle(ctx, { controlId: 'ctl-1', periodDays: 30 });

        const where = mockDb.controlTestRun.findMany.mock.calls[0][0].where;
        expect(where.controlId).toBe('ctl-1');
        const since = where.createdAt.gte as Date;
        const days = (before - since.getTime()) / 86_400_000;
        expect(days).toBeGreaterThan(29.9);
        expect(days).toBeLessThan(31.1);
    });

    it('writes a full row and empty cells for what a sparse run lacks', async () => {
        mockDb.controlTestRun.findMany.mockResolvedValue([fullRun, sparseRun]);

        const out = (await exportTestEvidenceBundle(ctx, { format: 'json' })) as {
            rows: Record<string, unknown>[];
            truncated: boolean;
        };

        expect(out.truncated).toBe(false);
        expect(out.rows[0]).toEqual({
            runId: 'run-1',
            controlCode: 'A.5.15',
            controlName: 'Access control',
            planName: 'Access review',
            method: 'MANUAL',
            frequency: 'QUARTERLY',
            status: 'COMPLETED',
            result: 'FAIL',
            executedAt: '2026-12-01T10:00:00.000Z',
            executedBy: 'ana@example.test',
            notes: 'line one, with a comma',
            findingSummary: '=HYPERLINK("http://evil")',
            evidenceCount: 3,
            evidenceHashes: 'f1:h1; f3:h3',
        });
        expect(out.rows[1]).toEqual({
            runId: 'run-2',
            controlCode: '',
            controlName: '',
            planName: '',
            method: '',
            frequency: '',
            status: 'PLANNED',
            result: '',
            executedAt: '',
            executedBy: '',
            notes: '',
            findingSummary: '',
            evidenceCount: 0,
            evidenceHashes: '',
        });
    });

    it('writes catalogue names in the exporter\'s language when one is asked', async () => {
        mockDb.controlTestRun.findMany.mockResolvedValue([fullRun]);

        const out = (await exportTestEvidenceBundle(ctx, { locale: 'bg' })) as { rows: Record<string, unknown>[] };

        expect(out.rows[0]).toMatchObject({
            controlName: '[bg]Access control',
            planName: '[bg]Access review',
            // Codes stay as they are.
            controlCode: 'A.5.15',
        });
    });

    it('says so in a CSV with no runs', async () => {
        mockDb.controlTestRun.findMany.mockResolvedValue([]);
        await expect(exportTestEvidenceBundle(ctx, { format: 'csv' })).resolves.toBe('No test runs found.\n');
    });

    it('quotes and neutralises CSV cells, and leaves the rest bare', async () => {
        mockDb.controlTestRun.findMany.mockResolvedValue([fullRun, sparseRun]);

        const csv = (await exportTestEvidenceBundle(ctx, { format: 'csv' })) as string;
        const lines = csv.split('\n');

        expect(lines[0]).toBe(
            'runId,controlCode,controlName,planName,method,frequency,status,result,executedAt,executedBy,notes,findingSummary,evidenceCount,evidenceHashes',
        );
        expect(lines[1]).toBe(
            'run-1,A.5.15,Access control,Access review,MANUAL,QUARTERLY,COMPLETED,FAIL,2026-12-01T10:00:00.000Z,ana@example.test,'
                + '"line one, with a comma",'
                // A formula is defused, then quoted for its own quotes.
                + '"\'=HYPERLINK(""http://evil"")",'
                + '3,f1:h1; f3:h3',
        );
        expect(lines[2]).toBe('run-2,,,,,,PLANNED,,,,,,0,');
        // No truncation note when everything fitted.
        expect(lines).toHaveLength(4);
        expect(lines[3]).toBe('');
    });

    it('quotes a cell carrying a line break', async () => {
        mockDb.controlTestRun.findMany.mockResolvedValue([{ ...sparseRun, notes: 'first\nsecond' }]);

        const csv = (await exportTestEvidenceBundle(ctx, { format: 'csv' })) as string;

        expect(csv).toContain(',"first\nsecond",');
    });

    it('drops the run past the cap and says the export is truncated', async () => {
        const many = Array.from({ length: 501 }, (_, i) => ({ ...sparseRun, id: `run-${i}` }));
        mockDb.controlTestRun.findMany.mockResolvedValue(many);

        const json = (await exportTestEvidenceBundle(ctx, {})) as { rows: unknown[]; truncated: boolean };
        expect(json.rows).toHaveLength(500);
        expect(json.truncated).toBe(true);

        const csv = (await exportTestEvidenceBundle(ctx, { format: 'csv' })) as string;
        const lines = csv.trimEnd().split('\n');
        // Header, 500 runs, and the note.
        expect(lines).toHaveLength(502);
        expect(lines[500]).toMatch(/^run-499,/);
        expect(lines[501]).toBe(
            '# NOTE: results truncated at 500 runs — narrow by controlId or period to export the rest.',
        );
    });
});
