/**
 * Room for a file on the local disk.
 *
 * An upload in pieces has no size limit, and a local store is a disk that
 * something else needs: on the production machine the database is on it too,
 * and a database that cannot write stops the product. So a large file is
 * refused while it would leave less than the reserve, by name and before a byte
 * is sent. A bucket has no such limit.
 *
 * @module app-layer/services/upload-disk-room
 */
import { prisma } from '@/lib/prisma';
import { getProviderByName } from '@/lib/storage';
import type { StorageProvider } from '@/lib/storage/types';

const GIB = 1024 ** 3;

/** What an upload must leave free: 10 GiB, or a fifth of a disk under 50 GiB. */
export function diskReserveBytes(totalBytes: number): number {
    return Math.min(10 * GIB, totalBytes / 5);
}

/** Open uploads whose sent bytes are counted one by one; the rest count as if nothing had arrived. */
const COUNTED_UPLOADS = 200;

/** Bytes that open uploads, in any workspace, have announced and not yet sent to this disk. */
async function announcedBytes(now: Date): Promise<number> {
    const where = { status: 'OPEN', storageProvider: 'local', expiresAt: { gt: now } };
    const [total, largest] = await Promise.all([
        prisma.storedUpload.aggregate({ where, _sum: { sizeBytes: true } }),
        prisma.storedUpload.findMany({ where, orderBy: [{ sizeBytes: 'desc' }, { id: 'asc' }], take: COUNTED_UPLOADS, select: { pathKey: true, storeUploadRef: true } }),
    ]);
    let sent = 0;
    for (const upload of largest) {
        if (!upload.storeUploadRef) continue;
        const parts = await getProviderByName('local').listParts({ pathKey: upload.pathKey, ref: upload.storeUploadRef });
        for (const part of parts ?? []) sent += part.sizeBytes;
    }
    return Math.max(0, (total._sum.sizeBytes ?? 0) - sent);
}

/** Whether a file of this size fits beside the open uploads and the reserve. */
export async function hasRoomForUpload(store: Pick<StorageProvider, 'diskSpace'>, sizeBytes: number, now = new Date()): Promise<boolean> {
    const disk = await store.diskSpace();
    if (!disk) return true;
    return disk.freeBytes - (await announcedBytes(now)) - sizeBytes >= diskReserveBytes(disk.totalBytes);
}

/** Whether the next piece still fits: the disk also fills from elsewhere. */
export async function hasRoomForPart(store: Pick<StorageProvider, 'diskSpace'>, partBytes: number): Promise<boolean> {
    const disk = await store.diskSpace();
    return !disk || disk.freeBytes - partBytes >= diskReserveBytes(disk.totalBytes);
}
