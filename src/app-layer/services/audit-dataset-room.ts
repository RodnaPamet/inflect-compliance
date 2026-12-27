/**
 * WHETHER A CHECKED FILE FITS (Infleqt Audit 6c), asked before its first line is
 * stored and again when a run goes on: in the workspace, and on the disk. The
 * database is on the machine's one disk, and when that is full the whole product
 * stops, so the last tenth of it is not an import's to use.
 */
import { statfs } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import type { PrismaTx } from '@/lib/db-context';
import { DATASET_DISK_BYTES_PER_LINE, WORKSPACE_LINES_MAX } from '@/lib/audit-datasets/limits';
import type { DatasetFailedCode } from '@/lib/audit-datasets/refusals';
import { logger } from '@/lib/observability/logger';
import { AuditDatasetRepository } from '../repositories/AuditDatasetRepository';
import type { RequestContext } from '../types';
import { diskReserveBytes } from './upload-disk-room';

/**
 * The disk this process runs on, which Postgres shares. Not the file store's
 * `diskSpace`: that has no answer once the files are in a bucket.
 */
export async function ownDisk(): Promise<{ freeBytes: number; totalBytes: number }> {
    const disk = await statfs(tmpdir());
    return { freeBytes: disk.bavail * disk.bsize, totalBytes: disk.blocks * disk.bsize };
}

/** Why these lines may not be stored, or null. `held` is what the workspace holds without them. */
export async function noRoomFor(db: PrismaTx, ctx: Pick<RequestContext, 'tenantId'>, lines: number): Promise<{ code: DatasetFailedCode; held?: number } | null> {
    const held = await AuditDatasetRepository.countLinesHeld(db, ctx);
    if (held + lines > WORKSPACE_LINES_MAX) return { code: 'WORKSPACE_FULL', held };
    const { freeBytes, totalBytes } = await ownDisk();
    const reserveBytes = diskReserveBytes(totalBytes);
    if (freeBytes - lines * DATASET_DISK_BYTES_PER_LINE >= reserveBytes) return null;
    logger.error('audit dataset: too little free disk to store its lines', { component: 'audit-datasets', tenantId: ctx.tenantId, freeBytes, reserveBytes, neededBytes: lines * DATASET_DISK_BYTES_PER_LINE });
    return { code: 'NO_DISK_ROOM' };
}
