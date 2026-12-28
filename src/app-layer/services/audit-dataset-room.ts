/**
 * WHETHER A CHECKED FILE FITS (Infleqt Audit 6c), asked before its first line is
 * stored and again when a run goes on: in the workspace, and on the disk, where
 * the database is too. It leaves what a large upload must leave.
 */
import type { PrismaTx } from '@/lib/db-context';
import { DATASET_DISK_BYTES_PER_LINE, WORKSPACE_LINES_MAX } from '@/lib/audit-datasets/limits';
import type { DatasetFailedCode } from '@/lib/audit-datasets/refusals';
import { logger } from '@/lib/observability/logger';
import { AuditDatasetRepository } from '../repositories/AuditDatasetRepository';
import type { RequestContext } from '../types';
import { diskReserveBytes, ownDisk } from './upload-disk-room';

/** Why these lines may not be stored, or null. `held` is what the workspace holds without them. The log line's component is its own, because `VM check` counts by it. */
export async function noRoomFor(db: PrismaTx, ctx: Pick<RequestContext, 'tenantId'>, lines: number): Promise<{ code: DatasetFailedCode; held?: number } | null> {
    const held = await AuditDatasetRepository.countLinesHeld(db, ctx);
    if (held + lines > WORKSPACE_LINES_MAX) return { code: 'WORKSPACE_FULL', held };
    const { freeBytes, totalBytes } = await ownDisk();
    const reserveBytes = diskReserveBytes(totalBytes);
    if (freeBytes - lines * DATASET_DISK_BYTES_PER_LINE >= reserveBytes) return null;
    logger.error('audit dataset: too little free disk to store its lines', { component: 'audit-datasets.disk', tenantId: ctx.tenantId, freeBytes, reserveBytes, neededBytes: lines * DATASET_DISK_BYTES_PER_LINE });
    return { code: 'NO_DISK_ROOM' };
}
