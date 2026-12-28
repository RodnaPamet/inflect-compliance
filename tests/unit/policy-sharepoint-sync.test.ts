/* eslint-disable @typescript-eslint/no-explicit-any -- test-mock pattern. */
/**
 * SP-4 — bidirectional policy ↔ SharePoint sync. DB, the Graph client,
 * createPolicyVersion, audit + env are mocked; this locks link/unlink (incl.
 * subscription create/delete), push (upload + eTag), pull (new version + eTag),
 * and conflict detection.
 */
const mockDb = { policy: { findFirst: jest.fn(), update: jest.fn() } };
const mockClient = {
    getItem: jest.fn(),
    createSubscription: jest.fn(),
    deleteSubscription: jest.fn(),
    uploadItemContent: jest.fn(),
    downloadItemContent: jest.fn(),
};
const mockCreateVersion = jest.fn();

jest.mock('@/lib/db-context', () => ({
    __esModule: true,
    runInTenantContext: (_ctx: any, fn: (db: any) => any) => fn(mockDb),
}));
jest.mock('@/app-layer/integrations/providers/sharepoint', () => ({
    __esModule: true,
    getSharePointClient: jest.fn(async () => mockClient),
    listSharePointConnections: jest.fn(async () => [{ id: 'c1' }]),
}));
jest.mock('@/app-layer/usecases/policy', () => ({
    __esModule: true,
    createPolicyVersion: (...a: unknown[]) => mockCreateVersion(...a),
}));
jest.mock('@/app-layer/integrations/providers/sharepoint/docx', () => ({
    __esModule: true,
    isDocxItem: (name?: string) => !!name && /\.docx$/i.test(name),
    docxToPolicyHtml: jest.fn(async () => '<h1>from docx</h1>'),
}));
jest.mock('@/app-layer/events/audit', () => ({ __esModule: true, logEvent: jest.fn() }));
jest.mock('@/env', () => ({ __esModule: true, env: { APP_URL: 'https://ic.example' } }));
jest.mock('@/lib/observability/edge-logger', () => ({
    __esModule: true,
    edgeLogger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

import { getSharePointClient, listSharePointConnections } from '@/app-layer/integrations/providers/sharepoint';
import { badRequest } from '@/lib/errors/types';
import { edgeLogger } from '@/lib/observability/edge-logger';
import { MAX_IN_MEMORY_BYTES } from '@/lib/storage/in-memory-limit';
import {
    getPolicySharePointStatus,
    getSharePointClientForTenant,
    pullPolicyByIdFromSharePoint,
    linkPolicyToSharePoint,
    unlinkPolicyFromSharePoint,
    pushPolicyToSharePoint,
    pullPolicyFromSharePoint,
    getPolicySharePointConflict,
    policyClientState,
} from '@/app-layer/usecases/policy-sharepoint-sync';

const ctx = { tenantId: 't1', userId: 'u1', permissions: { canRead: true, canWrite: true } } as any;

beforeEach(() => {
    jest.clearAllMocks();
    mockDb.policy.findFirst.mockResolvedValue({ id: 'p1' });
    mockDb.policy.update.mockResolvedValue({});
    mockClient.getItem.mockResolvedValue({ eTag: 'etag-1', webUrl: 'https://sp/doc' });
    mockClient.createSubscription.mockResolvedValue({ id: 'sub-1' });
    mockClient.uploadItemContent.mockResolvedValue({ eTag: 'etag-2' });
    mockClient.downloadItemContent.mockResolvedValue(new TextEncoder().encode('# Policy body').buffer);
});

describe('policyClientState', () => {
    it('encodes tenantId:policyId', () => {
        expect(policyClientState('t1', 'p1')).toBe('t1:p1');
    });
});

describe('linkPolicyToSharePoint', () => {
    it('stores the link + registers a subscription with the right clientState', async () => {
        const r = await linkPolicyToSharePoint(ctx, 'p1', { connectionId: 'c1', driveId: 'd1', itemId: 'i1' });
        expect(r.webUrl).toBe('https://sp/doc');
        expect(mockClient.createSubscription).toHaveBeenCalledWith(
            expect.objectContaining({
                driveId: 'd1',
                notificationUrl: 'https://ic.example/api/webhooks/sharepoint',
                clientState: 't1:p1',
            }),
        );
        const data = mockDb.policy.update.mock.calls[0][0].data;
        expect(data).toMatchObject({ spDriveId: 'd1', spItemId: 'i1', spItemETag: 'etag-1', spSubscriptionId: 'sub-1', spConnectionId: 'c1' });
    });

    it('still links if subscription creation fails (manual sync remains)', async () => {
        mockClient.createSubscription.mockRejectedValueOnce(new Error('no public url'));
        await linkPolicyToSharePoint(ctx, 'p1', { connectionId: 'c1', driveId: 'd1', itemId: 'i1' });
        const data = mockDb.policy.update.mock.calls[0][0].data;
        expect(data.spSubscriptionId).toBeNull();
        expect(data.spDriveId).toBe('d1');
    });
});

describe('pushPolicyToSharePoint', () => {
    it('uploads the current content + records the new eTag', async () => {
        mockDb.policy.findFirst.mockResolvedValueOnce({
            spDriveId: 'd1',
            spItemId: 'i1',
            spConnectionId: 'conn-X',
            currentVersion: { contentText: '# body' },
        });
        await pushPolicyToSharePoint(ctx, 'p1');
        expect(mockClient.uploadItemContent).toHaveBeenCalledWith('d1', 'i1', '# body', 'text/markdown');
        // SP-F1 — resolves the policy's OWN connection, not just the first.
        expect(getSharePointClient).toHaveBeenCalledWith(ctx, 'conn-X');
        expect(mockDb.policy.update.mock.calls[0][0].data.spItemETag).toBe('etag-2');
    });

    it('is a no-op when the policy is not linked', async () => {
        mockDb.policy.findFirst.mockResolvedValueOnce({ spDriveId: null, spItemId: null, currentVersion: null });
        await pushPolicyToSharePoint(ctx, 'p1');
        expect(mockClient.uploadItemContent).not.toHaveBeenCalled();
    });

    it('SP-F3 — skips push for a Word-linked policy (SharePoint-authoritative)', async () => {
        mockDb.policy.findFirst.mockResolvedValueOnce({
            spDriveId: 'd1', spItemId: 'i1', spConnectionId: 'c1', currentVersion: { contentText: '# body' },
        });
        mockClient.getItem.mockResolvedValueOnce({ name: 'Policy.docx', eTag: 'e1' });
        await pushPolicyToSharePoint(ctx, 'p1');
        expect(mockClient.uploadItemContent).not.toHaveBeenCalled();
    });
});

describe('pullPolicyFromSharePoint', () => {
    it('creates a new MARKDOWN version from the SP content', async () => {
        mockDb.policy.findFirst.mockResolvedValueOnce({ id: 'p1' });
        const r = await pullPolicyFromSharePoint(ctx, { driveId: 'd1', itemId: 'i1' });
        expect(r.pulled).toBe(true);
        expect(mockCreateVersion).toHaveBeenCalledWith(
            ctx,
            'p1',
            expect.objectContaining({ contentType: 'MARKDOWN', changeSummary: 'Synced from SharePoint' }),
            { proposeOnly: true },
        );
        // Held in memory whole, so read under that limit.
        expect(mockClient.downloadItemContent).toHaveBeenCalledWith('d1', 'i1', MAX_IN_MEMORY_BYTES);
    });

    it('keeps the version it had when the file is over the limit', async () => {
        mockDb.policy.findFirst.mockResolvedValueOnce({ id: 'p1' });
        mockClient.downloadItemContent.mockRejectedValueOnce(badRequest('FILE_TOO_LARGE'));
        await expect(pullPolicyFromSharePoint(ctx, { driveId: 'd1', itemId: 'i1' })).rejects.toThrow('FILE_TOO_LARGE');
        expect(mockCreateVersion).not.toHaveBeenCalled();
        expect(mockDb.policy.update).not.toHaveBeenCalled();
    });

    it('skips an item whose eTag is the one already synced — the echo of our own push (#5148)', async () => {
        mockDb.policy.findFirst.mockResolvedValueOnce({ id: 'p1', spItemETag: 'etag-1' });
        const r = await pullPolicyFromSharePoint(ctx, { driveId: 'd1', itemId: 'i1' });
        expect(r.pulled).toBe(false);
        expect(mockClient.downloadItemContent).not.toHaveBeenCalled();
        expect(mockCreateVersion).not.toHaveBeenCalled();
    });

    it('pulls when the eTag moved since the last sync', async () => {
        mockDb.policy.findFirst.mockResolvedValueOnce({ id: 'p1', spItemETag: 'etag-0' });
        const r = await pullPolicyFromSharePoint(ctx, { driveId: 'd1', itemId: 'i1' });
        expect(r.pulled).toBe(true);
        expect(mockCreateVersion).toHaveBeenCalledTimes(1);
    });

    it('no-ops when no policy matches the drive/item', async () => {
        mockDb.policy.findFirst.mockResolvedValueOnce(null);
        const r = await pullPolicyFromSharePoint(ctx, { driveId: 'd1', itemId: 'i1' });
        expect(r.pulled).toBe(false);
        expect(mockCreateVersion).not.toHaveBeenCalled();
    });

    it('SP-F3 — a Word file pulls as an HTML version (mammoth)', async () => {
        mockDb.policy.findFirst.mockResolvedValueOnce({ id: 'p1' });
        mockClient.getItem.mockResolvedValueOnce({ name: 'Policy.docx', eTag: 'e1' });
        const r = await pullPolicyFromSharePoint(ctx, { driveId: 'd1', itemId: 'i1' });
        expect(r.pulled).toBe(true);
        expect(mockCreateVersion).toHaveBeenCalledWith(
            ctx,
            'p1',
            expect.objectContaining({ contentType: 'HTML', changeSummary: 'Synced from SharePoint (Word)' }),
            { proposeOnly: true },
        );
    });
});

describe('unlinkPolicyFromSharePoint', () => {
    it('deletes the subscription + clears the fields', async () => {
        mockDb.policy.findFirst.mockResolvedValueOnce({ id: 'p1', spSubscriptionId: 'sub-1' });
        await unlinkPolicyFromSharePoint(ctx, 'p1');
        expect(mockClient.deleteSubscription).toHaveBeenCalledWith('sub-1');
        const data = mockDb.policy.update.mock.calls[0][0].data;
        expect(data).toMatchObject({ spDriveId: null, spSubscriptionId: null });
    });
});

describe('getPolicySharePointConflict', () => {
    it('true when the live eTag differs from the stored one', async () => {
        mockDb.policy.findFirst.mockResolvedValueOnce({ spDriveId: 'd1', spItemId: 'i1', spItemETag: 'old' });
        mockClient.getItem.mockResolvedValueOnce({ eTag: 'new' });
        expect(await getPolicySharePointConflict(ctx, 'p1')).toBe(true);
    });
    it('false when not linked', async () => {
        mockDb.policy.findFirst.mockResolvedValueOnce({ spDriveId: null, spItemId: null, spItemETag: null });
        expect(await getPolicySharePointConflict(ctx, 'p1')).toBe(false);
    });
});

describe('getSharePointClientForTenant', () => {
    it("resolves the tenant's first connection", async () => {
        await expect(getSharePointClientForTenant(ctx)).resolves.toBe(mockClient);
        expect(getSharePointClient).toHaveBeenCalledWith(ctx, 'c1');
    });

    it('refuses when the tenant has no SharePoint connection', async () => {
        (listSharePointConnections as jest.Mock).mockResolvedValueOnce([]);
        await expect(getSharePointClientForTenant(ctx)).rejects.toThrow('No SharePoint connection configured');
        expect(getSharePointClient).not.toHaveBeenCalled();
    });
});

describe('linkPolicyToSharePoint — the item says little, the policy is gone', () => {
    it('stores nulls for an item with no eTag or address, and logs a non-Error failure as text', async () => {
        mockClient.getItem.mockResolvedValueOnce({});
        mockClient.createSubscription.mockRejectedValueOnce('quota');
        const r = await linkPolicyToSharePoint(ctx, 'p1', { connectionId: 'c1', driveId: 'd1', itemId: 'i1' });

        expect(r.webUrl).toBeUndefined();
        expect(mockDb.policy.update.mock.calls[0][0].data).toMatchObject({ spItemETag: null, spWebUrl: null, spSubscriptionId: null });
        expect((edgeLogger.warn as jest.Mock).mock.calls[0][1]).toMatchObject({ error: 'quota' });
    });

    it('refuses a policy that is not this tenant’s, writing nothing', async () => {
        mockDb.policy.findFirst.mockResolvedValueOnce(null);
        await expect(
            linkPolicyToSharePoint(ctx, 'p-foreign', { connectionId: 'c1', driveId: 'd1', itemId: 'i1' }),
        ).rejects.toThrow('Policy not found');
        expect(mockDb.policy.update).not.toHaveBeenCalled();
    });
});

describe('unlinkPolicyFromSharePoint — what it does without a subscription', () => {
    it('refuses a policy that is not this tenant’s', async () => {
        mockDb.policy.findFirst.mockResolvedValueOnce(null);
        await expect(unlinkPolicyFromSharePoint(ctx, 'p-foreign')).rejects.toThrow('Policy not found');
        expect(mockDb.policy.update).not.toHaveBeenCalled();
    });

    it('clears the link without calling Graph when no subscription was registered', async () => {
        mockDb.policy.findFirst.mockResolvedValueOnce({ id: 'p1', spSubscriptionId: null, spConnectionId: 'c1' });
        await unlinkPolicyFromSharePoint(ctx, 'p1');
        expect(mockClient.deleteSubscription).not.toHaveBeenCalled();
        expect(mockDb.policy.update).toHaveBeenCalledTimes(1);
    });

    it('still unlinks when the subscription delete fails, using its own connection', async () => {
        mockDb.policy.findFirst.mockResolvedValueOnce({ id: 'p1', spSubscriptionId: 'sub-1', spConnectionId: 'conn-X' });
        mockClient.deleteSubscription.mockRejectedValueOnce(new Error('gone'));
        await unlinkPolicyFromSharePoint(ctx, 'p1');
        expect(getSharePointClient).toHaveBeenCalledWith(ctx, 'conn-X');
        expect((edgeLogger.warn as jest.Mock).mock.calls[0][1]).toMatchObject({ error: 'gone' });
        expect(mockDb.policy.update).toHaveBeenCalledTimes(1);
    });
});

describe('pushPolicyToSharePoint — an empty policy and a silent eTag', () => {
    it('uploads an empty body for a policy with no current version, and stores a null eTag', async () => {
        mockDb.policy.findFirst.mockResolvedValueOnce({ spDriveId: 'd1', spItemId: 'i1', spConnectionId: null, currentVersion: null });
        mockClient.uploadItemContent.mockResolvedValueOnce({});
        await pushPolicyToSharePoint(ctx, 'p1');
        expect(mockClient.uploadItemContent).toHaveBeenCalledWith('d1', 'i1', '', 'text/markdown');
        // No connection of its own: the tenant's first.
        expect(getSharePointClient).toHaveBeenCalledWith(ctx, 'c1');
        expect(mockDb.policy.update.mock.calls[0][0].data.spItemETag).toBeNull();
    });
});

describe('pullPolicyByIdFromSharePoint', () => {
    it('pulls the drive item the policy is linked to', async () => {
        mockDb.policy.findFirst
            .mockResolvedValueOnce({ spDriveId: 'd1', spItemId: 'i1' })
            .mockResolvedValueOnce({ id: 'p1', spConnectionId: 'conn-X' });
        await expect(pullPolicyByIdFromSharePoint(ctx, 'p1')).resolves.toEqual({ pulled: true });
        expect(mockClient.getItem).toHaveBeenCalledWith('d1', 'i1');
    });

    it.each([
        ['no policy', null],
        ['no drive', { spDriveId: null, spItemId: 'i1' }],
        ['no item', { spDriveId: 'd1', spItemId: null }],
    ])('refuses a policy with %s', async (_label, row) => {
        mockDb.policy.findFirst.mockResolvedValueOnce(row);
        await expect(pullPolicyByIdFromSharePoint(ctx, 'p1')).rejects.toThrow('Policy is not linked to SharePoint');
        expect(mockClient.getItem).not.toHaveBeenCalled();
    });

    it('refuses a reader', async () => {
        const reader = { ...ctx, permissions: { canRead: true, canWrite: false } };
        await expect(pullPolicyByIdFromSharePoint(reader, 'p1')).rejects.toThrow();
        expect(mockDb.policy.findFirst).not.toHaveBeenCalled();
    });
});

describe('getPolicySharePointStatus', () => {
    it.each([
        ['no policy', null],
        ['no drive', { spDriveId: null, spItemId: 'i1' }],
        ['no item', { spDriveId: 'd1', spItemId: null }],
    ])('reads %s as not linked, without asking Graph', async (_label, row) => {
        mockDb.policy.findFirst.mockResolvedValueOnce(row);
        await expect(getPolicySharePointStatus(ctx, 'p1')).resolves.toEqual({ linked: false, webUrl: null, conflict: false });
        expect(mockClient.getItem).not.toHaveBeenCalled();
    });

    const linked = { spDriveId: 'd1', spItemId: 'i1', spItemETag: 'etag-1', spWebUrl: 'https://sp/doc', spConnectionId: 'conn-X' };

    it('reports a conflict when the live eTag moved, through the policy’s own connection', async () => {
        mockDb.policy.findFirst.mockResolvedValueOnce(linked);
        mockClient.getItem.mockResolvedValueOnce({ eTag: 'etag-9' });
        await expect(getPolicySharePointStatus(ctx, 'p1')).resolves.toEqual({ linked: true, webUrl: 'https://sp/doc', conflict: true });
        expect(getSharePointClient).toHaveBeenCalledWith(ctx, 'conn-X');
    });

    it('reports no conflict when the eTag is the one synced, or Graph gives none', async () => {
        mockDb.policy.findFirst.mockResolvedValueOnce(linked);
        expect((await getPolicySharePointStatus(ctx, 'p1')).conflict).toBe(false);

        mockDb.policy.findFirst.mockResolvedValueOnce({ ...linked, spConnectionId: null });
        mockClient.getItem.mockResolvedValueOnce({});
        expect((await getPolicySharePointStatus(ctx, 'p1')).conflict).toBe(false);
    });

    it('reports no conflict, still linked, when Graph cannot be reached', async () => {
        mockDb.policy.findFirst.mockResolvedValueOnce(linked);
        mockClient.getItem.mockRejectedValueOnce(new Error('Graph 503'));
        await expect(getPolicySharePointStatus(ctx, 'p1')).resolves.toEqual({ linked: true, webUrl: 'https://sp/doc', conflict: false });
    });
});
