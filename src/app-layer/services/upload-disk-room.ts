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
import { statfs } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { prisma } from '@/lib/prisma';
import { getProviderByName } from '@/lib/storage';
import type { StorageProvider } from '@/lib/storage/types';

const GIB = 1024 ** 3;

/** What an upload must leave free: 10 GiB, or a fifth of a disk under 50 GiB. */
export function diskReserveBytes(totalBytes: number): number {
    return Math.min(10 * GIB, totalBytes / 5);
}

/**
 * The disk this process runs on, which in production Postgres shares. Not the
 * store's `diskSpace`: that has no answer once the files are in a bucket.
 */
export async function ownDisk(): Promise<{ freeBytes: number; totalBytes: number }> {
    const disk = await statfs(tmpdir());
    return { freeBytes: disk.bavail * disk.bsize, totalBytes: disk.blocks * disk.bsize };
}

/** The largest open uploads, which are the ones that decide; each is read from the disk. */
const COUNTED_UPLOADS = 200;

/**
 * Bytes to keep for the open uploads on this disk, in any workspace, beyond
 * what they have sent: all that is left of the person's own, and of anybody
 * else's no more than they have sent already. Announcing costs nothing, so an
 * announcement alone never holds back another person or workspace.
 */
async function expectedBytes(personId: string, now: Date): Promise<number> {
    const open = { status: 'OPEN', storageProvider: 'local', expiresAt: { gt: now } };
    const select = { sizeBytes: true, pathKey: true, storeUploadRef: true };
    const orderBy = [{ sizeBytes: 'desc' as const }, { id: 'asc' as const }];
    const [own, others] = await Promise.all([
        prisma.storedUpload.findMany({ where: { ...open, uploadedByUserId: personId }, orderBy, take: COUNTED_UPLOADS, select }),
        prisma.storedUpload.findMany({
            where: { ...open, OR: [{ uploadedByUserId: null }, { uploadedByUserId: { not: personId } }] }, orderBy, take: COUNTED_UPLOADS, select,
        }),
    ]);
    let expected = 0;
    for (const upload of own) expected += upload.sizeBytes - (await sentBytes(upload));
    for (const upload of others) {
        const sent = await sentBytes(upload);
        expected += Math.min(sent, upload.sizeBytes - sent);
    }
    return expected;
}

async function sentBytes({ pathKey, storeUploadRef: ref }: { pathKey: string; storeUploadRef: string | null }): Promise<number> {
    const parts = ref ? await getProviderByName('local').listParts({ pathKey, ref }) : null;
    return (parts ?? []).reduce((sum, part) => sum + part.sizeBytes, 0);
}

/**
 * Whether a file of this size, sent by this person, fits beside the open
 * uploads and the reserve. A forecast: what protects the disk is the same
 * question before every part (`hasRoomForPart`).
 */
export async function hasRoomForUpload(store: Pick<StorageProvider, 'diskSpace'>, personId: string, sizeBytes: number, now = new Date()): Promise<boolean> {
    const disk = await store.diskSpace();
    if (!disk) return true;
    return disk.freeBytes - (await expectedBytes(personId, now)) - sizeBytes >= diskReserveBytes(disk.totalBytes);
}

/** Whether a disk with nothing else on it would have the room. */
export async function couldEverFit(store: Pick<StorageProvider, 'diskSpace'>, sizeBytes: number): Promise<boolean> {
    const disk = await store.diskSpace();
    return !disk || disk.totalBytes - sizeBytes >= diskReserveBytes(disk.totalBytes);
}

/** Whether the next piece still fits: the disk also fills from elsewhere. */
export async function hasRoomForPart(store: Pick<StorageProvider, 'diskSpace'>, partBytes: number): Promise<boolean> {
    const disk = await store.diskSpace();
    return !disk || disk.freeBytes - partBytes >= diskReserveBytes(disk.totalBytes);
}
