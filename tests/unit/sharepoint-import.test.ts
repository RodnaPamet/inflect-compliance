/* eslint-disable @typescript-eslint/no-explicit-any -- test-mock pattern. */
/**
 * SP-3 — SharePoint → evidence import + delta sync. The Graph client,
 * uploadEvidenceFile, and the DB are mocked; this locks the import loop
 * (download → upload → mapping upsert), the cap, per-item error isolation, and
 * the delta-sync change/delete handling.
 */
const mockUpload = jest.fn();
const mockGetClient = jest.fn();
const mockDb = {
    integrationSyncMapping: {
        upsert: jest.fn(), findMany: jest.fn(), update: jest.fn(),
        // The CLAIM importOne now takes before it downloads anything.
        // `createMany({ skipDuplicates })` returning count 1 means this
        // caller won the item; 0 means another pass owns it.
        createMany: jest.fn().mockResolvedValue({ count: 1 }),
        findUnique: jest.fn().mockResolvedValue(null),
        deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    integrationConnection: { findFirst: jest.fn(), update: jest.fn() },
};
jest.mock('@/lib/db-context', () => ({
    __esModule: true,
    runInTenantContext: (_ctx: any, fn: (db: any) => any) => fn(mockDb),
}));
jest.mock('@/app-layer/usecases/evidence', () => ({
    __esModule: true,
    uploadEvidenceFile: (...a: unknown[]) => mockUpload(...a),
}));
// The control-link rule (#4326). Its own decision is tested in
// tests/unit/usecases/evidence-control-link-permission.test.ts; here, only
// that the import asks it, once, before touching SharePoint.
const mockAssertMayChangeLinks = jest.fn();
jest.mock('@/app-layer/usecases/evidence-control-links', () => ({
    __esModule: true,
    assertMayChangeEvidenceControlLinks: (...a: unknown[]) => mockAssertMayChangeLinks(...a),
}));
jest.mock('@/app-layer/integrations/providers/sharepoint/service', () => ({
    __esModule: true,
    getSharePointClient: (...a: unknown[]) => mockGetClient(...a),
}));
jest.mock('@/lib/observability/edge-logger', () => ({
    __esModule: true,
    edgeLogger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

import { FILE_MAX_SIZE_BYTES } from '@/lib/storage';
import { MAX_IN_MEMORY_BYTES } from '@/lib/storage/in-memory-limit';
import { importSharePointItems, runSharePointDeltaSync, SP_IMPORT_MAX_ITEMS } from '@/app-layer/integrations/providers/sharepoint/import';

const ctx = { tenantId: 't1', userId: 'u1', permissions: { canWrite: true } } as any;

function fakeClient(over: any = {}) {
    return {
        getItem: jest.fn(async (_d: string, itemId: string) => ({
            id: itemId,
            name: `${itemId}.pdf`,
            file: { mimeType: 'application/pdf' },
            eTag: `etag-${itemId}`,
            webUrl: `https://sp/${itemId}`,
            lastModifiedDateTime: '2026-01-01T00:00:00Z',
        })),
        downloadItemContent: jest.fn(async () => new ArrayBuffer(8)),
        getDelta: jest.fn(async () => ({ items: [], deltaToken: 'TK' })),
        ...over,
    };
}

beforeEach(() => {
    jest.clearAllMocks();
    mockUpload.mockResolvedValue({ id: 'ev-new' });
    mockAssertMayChangeLinks.mockResolvedValue(undefined);
    mockDb.integrationSyncMapping.upsert.mockResolvedValue({});
    // Restated every test: `clearAllMocks` resets CALLS, not implementations,
    // so the lost-claim test's `{ count: 0 }` would otherwise leak into every
    // test after it.
    mockDb.integrationSyncMapping.createMany.mockResolvedValue({ count: 1 });
    mockDb.integrationSyncMapping.findUnique.mockResolvedValue(null);
    mockDb.integrationSyncMapping.deleteMany.mockResolvedValue({ count: 1 });
    mockDb.integrationConnection.findFirst.mockResolvedValue({ configJson: {} });
    mockDb.integrationConnection.update.mockResolvedValue({});
});

describe('importSharePointItems', () => {
    it('LOSING the claim downloads and stores NOTHING', async () => {
        // uploadEvidenceFile is NOT idempotent — it AV-scans and stores a new
        // object and mints a new Evidence row every time. Before the claim, two
        // overlapping delta syncs both downloaded and both stored, with the
        // mapping that would have deduped them arriving too late to prevent
        // either.
        //
        // Asserted explicitly because a surviving mutation showed the claim's
        // return value could be ignored entirely while every other test in this
        // file still passed.
        mockGetClient.mockResolvedValue(fakeClient());
        mockDb.integrationSyncMapping.createMany.mockResolvedValue({ count: 0 });
        mockDb.integrationSyncMapping.findUnique.mockResolvedValue({
            localEntityId: 'ev-already-imported',
            syncStatus: 'SYNCED',
        });

        const r = await importSharePointItems(ctx, {
            connectionId: 'c1',
            items: [{ driveId: 'd1', itemId: 'a' }],
        });

        expect(mockUpload).not.toHaveBeenCalled();
        // An already-imported item is a no-op that reports success — a repeat
        // sync should be boring, not a failure.
        expect(r.imported).toBe(1);
        expect(r.failed).toBe(0);
    });

    it('downloads, uploads, and maps each item', async () => {
        mockGetClient.mockResolvedValue(fakeClient());
        const r = await importSharePointItems(ctx, {
            connectionId: 'c1',
            items: [{ driveId: 'd1', itemId: 'a' }, { driveId: 'd1', itemId: 'b' }],
            controlId: 'ctrl1',
        });
        expect(r.imported).toBe(2);
        expect(r.failed).toBe(0);
        expect(mockUpload).toHaveBeenCalledTimes(2);
        expect(mockUpload.mock.calls[0][2]).toMatchObject({ controlIds: ['ctrl1'] });
        expect(mockDb.integrationSyncMapping.upsert).toHaveBeenCalledTimes(2);
        // mapping carries the SharePoint webUrl as sourceUrl
        const upsertArg = mockDb.integrationSyncMapping.upsert.mock.calls[0][0];
        expect(upsertArg.create.sourceUrl).toBe('https://sp/a');
        expect(upsertArg.create.remoteEntityId).toBe('d1:a');
    });

    it('downloads a file, held in memory whole, under the lower of its two limits', async () => {
        const client = fakeClient();
        mockGetClient.mockResolvedValue(client);
        await importSharePointItems(ctx, { connectionId: 'c1', items: [{ driveId: 'd1', itemId: 'a' }] });
        // An import keeps the deployment's own limit, which an upload from a page no longer has.
        expect(FILE_MAX_SIZE_BYTES).toBeLessThan(MAX_IN_MEMORY_BYTES);
        expect(client.downloadItemContent).toHaveBeenCalledWith('d1', 'a', FILE_MAX_SIZE_BYTES);
    });

    it('forwards the destination folder the user picked', async () => {
        // `folder` is declared on SpImportInput, accepted by the route schema
        // and persisted by importOne as `folder: target.folder ?? null` — but
        // importSharePointItems built its `target` from controlId + category
        // only, so the folder chosen in the upload modal silently became null.
        // Nothing errored, which is why the happy-path coverage never saw it.
        mockGetClient.mockResolvedValue(fakeClient());
        const r = await importSharePointItems(ctx, {
            connectionId: 'c1',
            items: [{ driveId: 'd1', itemId: 'a' }],
            controlId: 'ctrl1',
            category: 'policies',
            folder: 'SOC2/2026/Access reviews',
        });
        expect(r.imported).toBe(1);
        expect(mockUpload.mock.calls[0][2]).toMatchObject({
            controlIds: ['ctrl1'],
            category: 'policies',
            folder: 'SOC2/2026/Access reviews',
        });
    });

    it('leaves the folder null when the caller picked none', async () => {
        // The absent case must stay null rather than becoming `undefined` —
        // importOne's `?? null` is what the Evidence row stores.
        mockGetClient.mockResolvedValue(fakeClient());
        await importSharePointItems(ctx, {
            connectionId: 'c1',
            items: [{ driveId: 'd1', itemId: 'a' }],
        });
        expect(mockUpload.mock.calls[0][2]).toMatchObject({ folder: null });
    });

    it('isolates per-item failures', async () => {
        const client = fakeClient();
        client.downloadItemContent.mockRejectedValueOnce(new Error('graph 500'));
        mockGetClient.mockResolvedValue(client);
        const r = await importSharePointItems(ctx, {
            connectionId: 'c1',
            items: [{ driveId: 'd1', itemId: 'a' }, { driveId: 'd1', itemId: 'b' }],
        });
        expect(r.imported).toBe(1);
        expect(r.failed).toBe(1);
        expect(r.errors[0].itemId).toBe('a');
    });

    it('rejects oversized batches', async () => {
        mockGetClient.mockResolvedValue(fakeClient());
        const items = Array.from({ length: SP_IMPORT_MAX_ITEMS + 1 }, (_, i) => ({ driveId: 'd1', itemId: String(i) }));
        await expect(importSharePointItems(ctx, { connectionId: 'c1', items })).rejects.toThrow(/at most/i);
    });

    it('no-ops on an empty selection', async () => {
        const r = await importSharePointItems(ctx, { connectionId: 'c1', items: [] });
        expect(r).toEqual({ imported: 0, failed: 0, evidenceIds: [], errors: [] });
    });

    it('a chosen control is checked ONCE, before anything is claimed or downloaded, and a refusal stops the import', async () => {
        // The control links every imported record, so it takes the control
        // side's rule (#4326). `uploadEvidenceFile` would refuse each file in
        // turn, after its download; asking here refuses the import whole.
        const refusal = Object.assign(new Error('You do not have permission to link evidence to controls.'), { status: 403 });
        mockAssertMayChangeLinks.mockRejectedValueOnce(refusal);
        mockGetClient.mockResolvedValue(fakeClient());

        await expect(
            importSharePointItems(ctx, {
                connectionId: 'c1',
                items: [{ driveId: 'd1', itemId: 'a' }, { driveId: 'd1', itemId: 'b' }],
                controlId: 'ctrl1',
            }),
        ).rejects.toBe(refusal);
        expect(mockAssertMayChangeLinks).toHaveBeenCalledTimes(1);
        expect(mockAssertMayChangeLinks.mock.calls[0][0]).toBe(ctx);
        expect(mockGetClient).not.toHaveBeenCalled();
        expect(mockDb.integrationSyncMapping.createMany).not.toHaveBeenCalled();
        expect(mockUpload).not.toHaveBeenCalled();
    });

    it('an import with no control does not ask the control-link rule', async () => {
        mockGetClient.mockResolvedValue(fakeClient());
        await importSharePointItems(ctx, { connectionId: 'c1', items: [{ driveId: 'd1', itemId: 'a' }] });
        expect(mockAssertMayChangeLinks).not.toHaveBeenCalled();
        expect(mockUpload).toHaveBeenCalledTimes(1);
    });
});

describe('runSharePointDeltaSync', () => {
    it('re-imports changed files (eTag differs) and marks deleted ones stale', async () => {
        mockDb.integrationSyncMapping.findMany.mockResolvedValue([
            { id: 'm1', remoteEntityId: 'd1:a', remoteDataJson: { eTag: 'old' }, localEntityId: 'ev1' },
            { id: 'm2', remoteEntityId: 'd1:b', remoteDataJson: { eTag: 'same' }, localEntityId: 'ev2' },
            { id: 'm3', remoteEntityId: 'd1:c', remoteDataJson: { eTag: 'x' }, localEntityId: 'ev3' },
        ]);
        const client = fakeClient({
            getDelta: jest.fn(async () => ({
                items: [
                    { id: 'a', eTag: 'NEW', file: { mimeType: 'application/pdf' }, name: 'a.pdf' }, // changed
                    { id: 'b', eTag: 'same' }, // unchanged
                    { id: 'c', deleted: { state: 'deleted' } }, // deleted
                ],
                deltaToken: 'TK2',
            })),
        });
        mockGetClient.mockResolvedValue(client);

        const r = await runSharePointDeltaSync(ctx, 'c1');
        expect(r.drivesSynced).toBe(1);
        expect(r.reimported).toBe(1); // only 'a'
        expect(r.staled).toBe(1); // only 'c'
        // 'c' marked STALE
        expect(mockDb.integrationSyncMapping.update).toHaveBeenCalledWith(
            expect.objectContaining({ where: { id: 'm3' }, data: expect.objectContaining({ syncStatus: 'STALE' }) }),
        );
        // new delta token persisted
        expect(mockDb.integrationConnection.update).toHaveBeenCalled();
    });

    it('uses cTag (content tag) — a metadata-only eTag bump does NOT re-import', async () => {
        mockDb.integrationSyncMapping.findMany.mockResolvedValue([
            { id: 'm1', remoteEntityId: 'd1:a', remoteDataJson: { cTag: 'C1', eTag: 'E1' }, localEntityId: 'ev1' },
            { id: 'm2', remoteEntityId: 'd1:b', remoteDataJson: { cTag: 'C1', eTag: 'E1' }, localEntityId: 'ev2' },
        ]);
        const client = fakeClient({
            getDelta: jest.fn(async () => ({
                items: [
                    { id: 'a', cTag: 'C1', eTag: 'E2', file: { mimeType: 'application/pdf' }, name: 'a.pdf' }, // metadata touch only
                    { id: 'b', cTag: 'C2', eTag: 'E2', file: { mimeType: 'application/pdf' }, name: 'b.pdf' }, // content changed
                ],
                deltaToken: 'TK',
            })),
        });
        mockGetClient.mockResolvedValue(client);
        const r = await runSharePointDeltaSync(ctx, 'c1');
        expect(r.reimported).toBe(1); // only 'b' (cTag changed); 'a' (eTag-only) skipped
    });
});
