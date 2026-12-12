/**
 * The files a person at the audited company uploads to an evidence request
 * (Infleqt Audit 3b, #6237): the shared parts of serving one, used by the
 * Client's download (`usecases/client-evidence-requests.ts`) and the auditors'
 * (`usecases/audit-evidence-requests.ts`).
 *
 * `serveClientItemFile` READS NOTHING: each caller reads the item beside its
 * own gate on the request (the Client's scope, or the auditor side's read of
 * the request) and hands it here, so no path reaches a file without having
 * asked who may see the request first.
 */
import type { Prisma } from '@prisma/client';

import type { PrismaTx } from '@/lib/db-context';
import { forbidden, notFound } from '@/lib/errors/types';
import { evidenceRequestLabel } from '@/lib/audit-evidence-requests/rules';
import { assertTenantKey } from '@/lib/storage';
import { getBlockedReason, isDownloadAllowed } from '@/lib/storage/av-scan';
import { SIGNED_DOWNLOAD_URL_TTL_SECONDS } from '@/lib/storage/signed-url-policy';
import { logEvent } from '../events/audit';
import type { RequestContext } from '../types';

/** At most this many items the company provides on one request. */
export const CLIENT_ITEM_CAP = 50;

/** What a client item's file read selects: enough to gate and serve it. */
export const CLIENT_ITEM_FILE_SELECT = {
    id: true,
    fileRecord: {
        select: {
            id: true,
            status: true,
            pathKey: true,
            originalName: true,
            mimeType: true,
            sizeBytes: true,
            sha256: true,
            scanStatus: true,
            storageProvider: true,
        },
    },
} satisfies Prisma.AuditEvidenceRequestClientItemSelect;

export type ClientItemFile = Prisma.AuditEvidenceRequestClientItemGetPayload<{ select: typeof CLIENT_ITEM_FILE_SELECT }>;

/**
 * Serve an item's file that its caller has already read beside its own gate on
 * the request (the Client's scope, or an auditor's read of the request). It
 * reads nothing itself: a STORED record, the tenant key, the AV verdict, then
 * the record of the read (`EVIDENCE_REQUEST_CLIENT_FILE_DOWNLOADED`).
 */
export async function serveClientItemFile(
    db: PrismaTx,
    ctx: RequestContext,
    row: { id: string; number: number },
    item: ClientItemFile | null,
) {
    const file = item?.fileRecord;
    if (!item || !file || file.status !== 'STORED') throw notFound('File not found');
    assertTenantKey(file.pathKey, ctx.tenantId);
    if (!isDownloadAllowed(file.scanStatus)) throw forbidden(getBlockedReason(file.scanStatus));
    await logEvent(db, ctx, {
        action: 'EVIDENCE_REQUEST_CLIENT_FILE_DOWNLOADED',
        entityType: 'AuditEvidenceRequest',
        entityId: row.id,
        details: `File downloaded from ${evidenceRequestLabel(row.number)}`,
        detailsJson: {
            category: 'access',
            event: 'evidence_request_client_file_downloaded',
            itemId: item.id,
            fileRecordId: file.id,
        },
    });
    const { getProviderByName } = await import('@/lib/storage/index');
    const provider = getProviderByName((file.storageProvider || 'local') as import('@/lib/storage/types').StorageProviderType);
    const base = {
        fileRecordId: file.id,
        originalName: file.originalName,
        mimeType: file.mimeType,
        sizeBytes: file.sizeBytes,
        sha256: file.sha256,
    };
    if (provider.name === 's3') {
        const downloadUrl = await provider.createSignedDownloadUrl(file.pathKey, {
            expiresIn: SIGNED_DOWNLOAD_URL_TTL_SECONDS,
            downloadFilename: file.originalName,
        });
        return { ...base, mode: 'redirect' as const, downloadUrl };
    }
    return { ...base, mode: 'stream' as const, stream: provider.readStream(file.pathKey) };
}

