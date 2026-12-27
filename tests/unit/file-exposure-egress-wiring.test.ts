/* eslint-disable @typescript-eslint/no-explicit-any -- test-mock pattern. */
/**
 * ── Before editing a mock in this file, read this ──────────────────────
 *
 * `jest.fn(impl)` INFERS its signature from `impl`, and that inference has now
 * broken this file twice, in two different shapes:
 *
 *   - `jest.fn(async () => ({...}))` infers zero parameters, so `mock.calls` is
 *     an array of EMPTY tuples and `mock.calls[0][0]` is TS2493.
 *   - `jest.fn(async () => [])` infers `Promise<never[]>`, so every later
 *     `mockResolvedValueOnce([{...}])` on that mock is rejected (see the note
 *     further down at `mockDb.evidence.findMany`).
 *
 * Both times the SUITE PASSED. Jest does not typecheck, so running it is
 * evidence about runtime behaviour and says nothing about this class of defect.
 * Only the central `tsc --noEmit` rejects it.
 *
 * So: declare parameters and return types on every mock here, even where the
 * body ignores them — `async (_input: unknown) => …` — and judge a change to
 * this file by `tsc` exit code, not by a green suite.
 *
 * The boundary, since it is not obvious: only the RESOLVED-value forms inherit
 * the narrowed signature. `mockRejectedValueOnce(new Error(...))` is fine, the
 * rejection reason having no relationship to the return type.
 */
/**
 * Every path that lets bytes leave the platform must say so.
 *
 * The gap these lock: the auditor already holding a ZIP, the presigned URL
 * still live for another four minutes, the copy sitting in a customer's
 * SharePoint — none of them were recorded anywhere, so when a file turned out
 * to be harmful the product could not name a single artefact.
 *
 * These drive the REAL exports of all three surfaces with the ledger module
 * mocked, so what is under test is the wiring itself: the call happens, on the
 * right occasions, carrying the fields the later hash-join needs.
 */
import { NextRequest } from 'next/server';

// ─── The ledger (mocked — its own behaviour is tested separately) ───
const recordMock = jest.fn();
const recordManyMock = jest.fn();

jest.mock('@/app-layer/services/file-distribution', () => ({
    __esModule: true,
    recordFileDistribution: (...a: unknown[]) => recordMock(...a),
    recordFileDistributions: (...a: unknown[]) => recordManyMock(...a),
}));

// ─── Prisma: the trust-center route's named export ───
const trustFindUnique = jest.fn();

jest.mock('@/lib/prisma', () => ({
    __esModule: true,
    prisma: { fileRecord: { findUnique: (...a: unknown[]) => trustFindUnique(...a) } },
}));

jest.mock('@/lib/audit/audit-writer', () => ({ __esModule: true, appendAuditEntry: jest.fn() }));

// ─── Storage: serves both the signed-URL surfaces and the SharePoint bundler ───
const createSignedDownloadUrlMock = jest.fn();
const readStreamMock = jest.fn();
jest.mock('@/lib/storage', () => ({
    __esModule: true,
    getStorageProvider: () => ({
        createSignedDownloadUrl: (...a: unknown[]) => createSignedDownloadUrlMock(...a),
        readStream: (...a: unknown[]) => readStreamMock(...a),
    }),
    // The trust-center download reads with the provider the FileRecord names
    // rather than the configured default (#5615).
    getProviderByName: () => ({
        createSignedDownloadUrl: (...a: unknown[]) => createSignedDownloadUrlMock(...a),
        readStream: (...a: unknown[]) => readStreamMock(...a),
    }),
    sanitizeFileName: jest.requireActual('@/lib/storage').sanitizeFileName,
    assertTenantKey: (pathKey: string, tenantId: string) => {
        if (!pathKey.startsWith(`tenants/${tenantId}/`)) throw new Error('Tenant isolation violation');
    },
}));
jest.mock('@/lib/storage/av-scan', () => ({
    __esModule: true,
    isDownloadAllowed: (s: string) => s !== 'INFECTED',
}));

// ─── Trust-center token ───
const resolveDownloadTokenMock = jest.fn();
const spendDownloadTokenMock = jest.fn();
jest.mock('@/lib/trust-center/gated', () => ({
    __esModule: true,
    resolveDownloadToken: (...a: unknown[]) => resolveDownloadTokenMock(...a),
    spendDownloadToken: (...a: unknown[]) => spendDownloadTokenMock(...a),
}));

// ─── Evidence download route ───
const getTenantCtxMock = jest.fn();
const downloadEvidenceFileMock = jest.fn();
jest.mock('@/app-layer/context', () => ({
    __esModule: true,
    getTenantCtx: (...a: unknown[]) => getTenantCtxMock(...a),
}));
jest.mock('@/app-layer/usecases/evidence', () => ({
    __esModule: true,
    downloadEvidenceFile: (...a: unknown[]) => downloadEvidenceFileMock(...a),
}));

// ─── SharePoint export ───
interface FakeFileRow {
    id: string;
    tenantId: string;
    sha256: string;
    pathKey: string;
    originalName: string;
    scanStatus: string;
    status: string;
    deletedAt: Date | null;
}

const mockDb = {
    auditPack: { update: jest.fn(async () => ({})) },
    integrationExecution: { create: jest.fn(async () => ({})) },
    // Element types are declared, not inferred. `jest.fn(async () => [])`
    // infers `Promise<never[]>`, so every later `mockResolvedValueOnce([{…}])`
    // is a TS2322 against `never` — which jest runs happily and the build
    // refuses.
    evidence: { findMany: jest.fn(async (): Promise<{ fileRecord: FakeFileRow }[]> => []) },
    fileRecord: { findMany: jest.fn(async (): Promise<FakeFileRow[]> => []) },
    accessReview: { findMany: jest.fn(async () => []) },
};
const mockClient = { uploadNewFile: jest.fn() };
const mockGetPack = jest.fn();
const mockExport = jest.fn();
jest.mock('@/lib/db-context', () => ({
    __esModule: true,
    runInTenantContext: (_ctx: any, fn: (db: any) => any) => fn(mockDb),
}));
jest.mock('@/app-layer/usecases/audit-readiness/packs', () => ({
    __esModule: true,
    getAuditPack: (...a: unknown[]) => mockGetPack(...a),
    exportAuditPack: (...a: unknown[]) => mockExport(...a),
}));
jest.mock('@/app-layer/integrations/providers/sharepoint', () => ({
    __esModule: true,
    getSharePointClient: jest.fn(async () => mockClient),
    listSharePointConnections: jest.fn(async () => [{ id: 'c1' }]),
}));
jest.mock('@/app-layer/events/audit', () => ({ __esModule: true, logEvent: jest.fn() }));

const NOW = new Date('2026-08-21T12:00:00.000Z');

function bufStream(text: string) {
    const { Readable } = jest.requireActual('node:stream');
    return Readable.from([Buffer.from(text)]);
}

beforeEach(() => {
    jest.clearAllMocks();
    createSignedDownloadUrlMock.mockResolvedValue('https://signed.example/blob');
    readStreamMock.mockImplementation(() => bufStream('bytes'));
    resolveDownloadTokenMock.mockResolvedValue({ fileRecordId: 'file-1', accessRequestId: 'tcar-77' });
    spendDownloadTokenMock.mockResolvedValue(true);
    trustFindUnique.mockResolvedValue({
        id: 'file-1',
        tenantId: 'tenant-1',
        sha256: 'b'.repeat(64),
        // s3, because a locally-stored file is refused on this path: the local
        // provider's URL is an authenticated route (#5615).
        storageProvider: 's3',
        pathKey: 'tenants/tenant-1/trust/soc2.pdf',
        originalName: 'soc2.pdf',
        scanStatus: 'CLEAN',
        status: 'STORED',
        deletedAt: null,
    });
    getTenantCtxMock.mockResolvedValue({ tenantId: 'tenant-1', userId: 'user-9' });
    mockGetPack.mockResolvedValue({
        id: 'p1', name: 'Q2 Audit', status: 'FROZEN', frozenAt: new Date('2026-01-01'),
        items: [{ entityType: 'EVIDENCE', entityId: 'ev1' }, { entityType: 'EVIDENCE', entityId: 'ev2' }],
    });
    mockExport.mockImplementation((_c: any, _i: string, fmt: string) =>
        fmt === 'csv' ? { csv: 'Type,Id\n' } : { pack: { id: 'p1' }, items: [] },
    );
    mockClient.uploadNewFile.mockResolvedValue({ id: 'sp-item-1', webUrl: 'https://sp/pack.zip' });
});

// ════════════════════════════════════════════════════════════════════
describe('trust-center download — the unauthenticated egress is recorded', () => {
    const ctx = { params: Promise.resolve({ token: 'ictc_valid' }) };
    const req = () => new NextRequest('https://example.test/api/trust/download/ictc_valid');

    it('records the distribution with the URL expiry that bounds it', async () => {
        const { GET } = await import('@/app/api/trust/download/[token]/route');

        const res = await GET(req(), ctx);
        expect(res.status).toBe(302);

        expect(recordMock).toHaveBeenCalledTimes(1);
        const arg = recordMock.mock.calls[0][0] as any;
        expect(arg).toMatchObject({
            tenantId: 'tenant-1',
            fileRecordId: 'file-1',
            sha256: 'b'.repeat(64),
            channel: 'TRUST_CENTER_DOWNLOAD',
            // The CONTEXT is the access request, not the document. That is the
            // whole point on this channel: the request row carries the approved
            // requester, so an entry here can name a person. Pointing
            // context at the fileRecordId would repeat what the entry already
            // holds and answer nobody's question.
            contextType: 'TrustCenterAccessRequest',
            contextId: 'tcar-77',
        });
        // The signed URL is the bearer credential from here on. Recording WHEN
        // it dies is what turns "a URL is out there" into a bounded window.
        expect(arg.signedUrlExpiresAt).toBeInstanceOf(Date);
        const ttlSeconds = (arg.signedUrlExpiresAt.getTime() - Date.now()) / 1000;
        expect(ttlSeconds).toBeGreaterThan(240);
        expect(ttlSeconds).toBeLessThanOrEqual(300);
    });

    it('records nothing when the gate refused to serve', async () => {
        trustFindUnique.mockResolvedValueOnce({
            id: 'file-1', tenantId: 'tenant-1', sha256: 'b'.repeat(64), storageProvider: 's3',
            pathKey: 'tenants/tenant-1/trust/soc2.pdf', originalName: 'soc2.pdf',
            scanStatus: 'INFECTED', status: 'STORED', deletedAt: null,
        });
        const { GET } = await import('@/app/api/trust/download/[token]/route');

        const res = await GET(req(), ctx);

        expect(res.status).toBe(404);
        expect(recordMock).not.toHaveBeenCalled();
    });
});

// ════════════════════════════════════════════════════════════════════
describe('evidence download — both serving modes are recorded', () => {
    const ctx = { params: Promise.resolve({ tenantSlug: 'acme', fileId: 'file-1' }) };
    const req = () => new NextRequest('https://example.test/api/t/acme/evidence/files/file-1/download');

    it('records a bounded window for the presigned-URL mode', async () => {
        downloadEvidenceFileMock.mockResolvedValue({
            mode: 'redirect',
            downloadUrl: 'https://signed.example/blob',
            originalName: 'report.pdf',
            mimeType: 'application/pdf',
            sizeBytes: 10,
            sha256: 'c'.repeat(64),
        });
        const { GET } = await import('@/app/api/t/[tenantSlug]/evidence/files/[fileId]/download/route');

        await GET(req(), ctx as any);

        expect(recordMock).toHaveBeenCalledTimes(1);
        const arg = recordMock.mock.calls[0][0] as any;
        expect(arg).toMatchObject({
            tenantId: 'tenant-1',
            fileRecordId: 'file-1',
            sha256: 'c'.repeat(64),
            channel: 'EVIDENCE_DOWNLOAD',
            actorUserId: 'user-9',
        });
        expect(arg.signedUrlExpiresAt).toBeInstanceOf(Date);
    });

    it('records the streamed mode with no expiry — those bytes are already delivered', async () => {
        const nodeStream = bufStream('bytes');
        downloadEvidenceFileMock.mockResolvedValue({
            mode: 'stream',
            stream: nodeStream,
            originalName: 'report.pdf',
            mimeType: 'application/pdf',
            sizeBytes: 5,
            sha256: 'c'.repeat(64),
        });
        const { GET } = await import('@/app/api/t/[tenantSlug]/evidence/files/[fileId]/download/route');

        await GET(req(), ctx as any);

        expect(recordMock).toHaveBeenCalledTimes(1);
        const arg = recordMock.mock.calls[0][0] as any;
        expect(arg.channel).toBe('EVIDENCE_DOWNLOAD');
        expect(arg.signedUrlExpiresAt ?? null).toBeNull();
    });
});

// ════════════════════════════════════════════════════════════════════
describe('audit-pack SharePoint export — the copies we cannot take back', () => {
    const admin = {
        tenantId: 't1', userId: 'u1', role: 'ADMIN', permissions: { canRead: true, canAdmin: true },
        appPermissions: {
            audits: { view: true, manage: true }, evidence: { view: true, download: true }, admin: { agent_registry: true },
        },
    } as any;

    it('records one distribution per BUNDLED file, naming the pack and the drive', async () => {
        mockDb.evidence.findMany.mockResolvedValueOnce([
            { fileRecord: { id: 'f-clean', tenantId: 't1', sha256: 'd'.repeat(64), pathKey: 'tenants/t1/evidence/k1', originalName: 'a.pdf', scanStatus: 'CLEAN', status: 'STORED', deletedAt: null } },
            { fileRecord: { id: 'f-bad', tenantId: 't1', sha256: 'e'.repeat(64), pathKey: 'tenants/t1/evidence/k2', originalName: 'b.pdf', scanStatus: 'INFECTED', status: 'STORED', deletedAt: null } },
        ]);
        const { exportAuditPackToSharePoint } = await import('@/app-layer/usecases/audit-pack-sharepoint-export');

        await exportAuditPackToSharePoint(admin, 'p1', { driveId: 'd1' }, { now: () => NOW });

        expect(recordManyMock).toHaveBeenCalledTimes(1);
        const batch = recordManyMock.mock.calls[0][0] as any[];
        // Only the file that actually went into the ZIP. Recording the blocked
        // one would claim an exposure that never happened.
        expect(batch).toHaveLength(1);
        expect(batch[0]).toMatchObject({
            tenantId: 't1',
            fileRecordId: 'f-clean',
            sha256: 'd'.repeat(64),
            channel: 'AUDIT_PACK_SHAREPOINT',
            contextType: 'AuditPack',
            contextId: 'p1',
            destination: 'd1',
        });
        // A copy in someone else's SharePoint has no expiry — it is permanent.
        expect(batch[0].signedUrlExpiresAt ?? null).toBeNull();
    });

    it('records nothing when the upload never happened', async () => {
        mockClient.uploadNewFile.mockRejectedValueOnce(new Error('graph 500'));
        mockDb.evidence.findMany.mockResolvedValueOnce([
            { fileRecord: { id: 'f-clean', tenantId: 't1', sha256: 'd'.repeat(64), pathKey: 'tenants/t1/evidence/k1', originalName: 'a.pdf', scanStatus: 'CLEAN', status: 'STORED', deletedAt: null } },
        ]);
        const { exportAuditPackToSharePoint } = await import('@/app-layer/usecases/audit-pack-sharepoint-export');

        await expect(
            exportAuditPackToSharePoint(admin, 'p1', { driveId: 'd1' }, { now: () => NOW }),
        ).rejects.toBeDefined();

        expect(recordManyMock).not.toHaveBeenCalled();
    });
});
