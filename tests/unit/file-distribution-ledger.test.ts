/**
 * The distribution ledger: which bytes left the platform, how, and to whom.
 *
 * Each entry carries the CONTENT HASH, because the same bytes can sit under
 * several FileRecords, and recording is fail-safe: a ledger failure must never
 * fail the download or export that is in flight.
 */
const appendAuditEntryMock = jest.fn();
jest.mock('@/lib/audit/audit-writer', () => ({
    __esModule: true,
    appendAuditEntry: (...a: unknown[]) => appendAuditEntryMock(...a),
}));

import {
    recordFileDistribution,
    recordFileDistributions,
    FILE_DISTRIBUTED_ACTION,
    isUnrevocable,
} from '@/app-layer/services/file-distribution';

const HASH = 'a'.repeat(64);

beforeEach(() => {
    jest.clearAllMocks();
    appendAuditEntryMock.mockResolvedValue({ id: 'a1', entryHash: 'h', previousHash: null });
});

describe('recordFileDistribution', () => {
    it('appends a hash-chained ledger entry carrying the join key', async () => {
        const ok = await recordFileDistribution({
            tenantId: 't1',
            fileRecordId: 'file-1',
            sha256: HASH,
            channel: 'EVIDENCE_DOWNLOAD',
            actorUserId: 'user-1',
            signedUrlExpiresAt: new Date('2026-08-21T12:05:00.000Z'),
        });

        expect(ok).toBe(true);
        const entry = appendAuditEntryMock.mock.calls[0][0];
        expect(entry).toMatchObject({
            tenantId: 't1',
            entity: 'FileRecord',
            entityId: 'file-1',
            action: FILE_DISTRIBUTED_ACTION,
            userId: 'user-1',
        });
        expect(entry.detailsJson).toMatchObject({
            channel: 'EVIDENCE_DOWNLOAD',
            sha256: HASH,
            revocable: true,
            signedUrlExpiresAt: '2026-08-21T12:05:00.000Z',
        });
    });

    it('marks a SharePoint copy unrevocable — nobody can take it back', async () => {
        await recordFileDistribution({
            tenantId: 't1', fileRecordId: 'file-1', sha256: HASH,
            channel: 'AUDIT_PACK_SHAREPOINT', destination: 'drive-1',
        });
        expect(appendAuditEntryMock.mock.calls[0][0].detailsJson).toMatchObject({ revocable: false });
        expect(isUnrevocable('AUDIT_PACK_SHAREPOINT')).toBe(true);
        expect(isUnrevocable('EVIDENCE_DOWNLOAD')).toBe(false);
    });

    it('never throws when the ledger write fails — the download must still complete', async () => {
        appendAuditEntryMock.mockRejectedValueOnce(new Error('db down'));
        await expect(
            recordFileDistribution({ tenantId: 't1', fileRecordId: 'file-1', sha256: HASH, channel: 'EVIDENCE_DOWNLOAD' }),
        ).resolves.toBe(false);
    });

    it('refuses an entry with no hash — it could never be joined on', async () => {
        const ok = await recordFileDistribution({
            tenantId: 't1', fileRecordId: 'file-1', sha256: '', channel: 'EVIDENCE_DOWNLOAD',
        });
        expect(ok).toBe(false);
        expect(appendAuditEntryMock).not.toHaveBeenCalled();
    });

    it('records a batch and counts what landed', async () => {
        appendAuditEntryMock.mockRejectedValueOnce(new Error('db down'));
        const n = await recordFileDistributions([
            { tenantId: 't1', fileRecordId: 'f1', sha256: HASH, channel: 'AUDIT_PACK_SHAREPOINT' },
            { tenantId: 't1', fileRecordId: 'f2', sha256: HASH, channel: 'AUDIT_PACK_SHAREPOINT' },
        ]);
        expect(n).toBe(1);
    });
});
