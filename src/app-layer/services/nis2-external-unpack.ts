/**
 * A ZIP uploaded into an external NIS2 assessment (#6294): the rules
 * `archive-import` unpacks it by, and what its own row says at the end.
 *
 * Each document in it is taken into the assessment as if it had been uploaded
 * on its own, against the same 500-file cap, and every entry is named with its
 * outcome. Zero is never complete: an archive from which no document was taken
 * or found already present ends FAILED `NO_USABLE_ENTRY`, never UNPACKED with
 * nothing in it. The archive itself stays stored, because an assessment knows
 * by it that the same archive was uploaded before.
 *
 * @module app-layer/services/nis2-external-unpack
 */
import type { ArchiveImport } from '@prisma/client';
import { withTenantDb, type PrismaTx } from '@/lib/db-context';
import { notFound } from '@/lib/errors/types';
import { recordNis2ExternalUnpack } from '@/lib/observability/integration-metrics';
import { sanitizePlainText } from '@/lib/security/sanitize';
import { isDownloadAllowed } from '@/lib/storage/av-scan';
import type { ArchiveImportFailure, EntryLeftOut } from '@/lib/upload/archive-import';
import { buildSystemContext } from '../context-system';
import { logEvent } from '../events/audit';
import {
    assertMayAddNis2ExternalFile,
    enqueueNis2ExternalExtraction,
    MAX_FILES_PER_ASSESSMENT,
    recordNis2ExternalFileInTx,
    type ArchiveEntryRefusalCode,
    type Nis2ExternalArchiveEntry,
} from '../usecases/nis2-external-assessment';
import { isLargeArchive, readReport, typeByExtension, type ArchiveImportRules } from './archive-import-kind';
import { recordStoredFileInTx } from './stored-upload';

/** Why an archive as a whole was not unpacked, as its row says it. */
const FAILURES = {
    NOT_PERMITTED: 'UPLOADER_NOT_AUTHORISED',
    STARTER_LEFT: 'UPLOADER_NOT_ACTIVE',
    TARGET_GONE: 'NOT_COLLECTING',
    ARCHIVE_UNREADABLE: 'ARCHIVE_UNREADABLE',
    ARCHIVE_EMPTY: 'NO_USABLE_ENTRY',
    TOO_MANY_FILES: 'TOO_MANY_ENTRIES',
    TOO_LARGE_UNPACKED: 'UNPACKS_TOO_LARGE',
    ARCHIVE_UNSAFE: 'ARCHIVE_UNSAFE',
    NO_SPACE: 'NO_SPACE',
    IMPORT_FAILED: 'ARCHIVE_UNAVAILABLE',
} as const satisfies Record<ArchiveImportFailure, string>;

const REFUSALS: Readonly<Record<EntryLeftOut, ArchiveEntryRefusalCode>> = {
    'unsafe-path': 'UNSAFE_PATH',
    'not-a-file': 'NOT_A_FILE',
    encrypted: 'ENCRYPTED',
    'unknown-compression': 'UNKNOWN_COMPRESSION',
    'zip-bomb-ratio': 'ZIP_BOMB_RATIO',
    'nested-archive': 'NESTED_ARCHIVE',
    'extension-not-allowed': 'FILE_TYPE_NOT_ALLOWED',
    empty: 'EMPTY_FILE',
    'duplicate-name': 'DUPLICATE_NAME',
    damaged: 'ENTRY_UNREADABLE',
    infected: 'FILE_INFECTED',
    'not-saved': 'STORE_FAILED',
    'no-room-in-target': 'ASSESSMENT_FULL',
};

/** Every reason an archive or an entry of one gives, each worded under `nis2External.reason`. */
export const NIS2_ARCHIVE_REASONS: readonly string[] = [...new Set<string>([...Object.values(FAILURES), ...Object.values(REFUSALS)])];

/** The documents an entry may be, by extension: the types the assessment reads. */
const DOCUMENT_TYPES: Readonly<Record<string, string>> = {
    pdf: 'application/pdf',
    doc: 'application/msword',
    docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    txt: 'text/plain',
    csv: 'text/csv',
};

const MAX_FILES = 1000;

/** The name an entry is shown and cited under: its path in the archive, sanitised. */
function entryDisplayName(path: string): string {
    return (sanitizePlainText(path).trim() || 'unnamed').slice(0, 255);
}

async function archiveRow(db: PrismaTx, { tenantId, targetId }: Pick<ArchiveImport, 'tenantId' | 'targetId'>) {
    const row = await db.nis2ExternalAssessmentArchive.findFirst({
        where: { id: targetId ?? '', tenantId },
        select: { assessmentId: true, fileRecord: { select: { pathKey: true, storageProvider: true, sizeBytes: true, scanStatus: true } } },
    });
    // It goes with its assessment.
    if (!row) throw notFound('External assessment not found');
    return row;
}

export const NIS2_EXTERNAL_IMPORT: ArchiveImportRules = {
    maxFiles: MAX_FILES,
    reports: 'ALL',
    maxReported: MAX_FILES,
    archiveOf: async (row) => {
        const { fileRecord } = await withTenantDb(row.tenantId, (db) => archiveRow(db, row));
        return isDownloadAllowed(fileRecord.scanStatus) ? fileRecord : null;
    },
    authorize: async (ctx, row) => {
        const { assessmentId } = await withTenantDb(row.tenantId, (db) => archiveRow(db, row));
        await assertMayAddNis2ExternalFile(ctx, assessmentId);
    },
    typeOf: (name) => typeByExtension(DOCUMENT_TYPES, name),
    record: async (db, ctx, row, stored, path) => {
        const { assessmentId } = await archiveRow(db, row);
        const held = await db.nis2ExternalAssessmentFile.count({ where: { tenantId: ctx.tenantId, assessmentId } });
        if (held >= MAX_FILES_PER_ASSESSMENT) return { leftOut: 'no-room-in-target', bytesRedundant: true };
        const file = await recordStoredFileInTx(db, ctx, stored);
        const taken = await recordNis2ExternalFileInTx(db, ctx, assessmentId, file, entryDisplayName(path), { archiveId: row.targetId! });
        // Filled, or the record it would share deleted, since the looks above: another try sees which.
        if (taken.kind === 'refused') throw new Error(`nis2-external: an unpacked file was not taken (${taken.code})`);
        return { ...(taken.kind === 'added' && { recordId: taken.id }), bytesRedundant: file.deduplicated };
    },
    after: (ctx, _row, recordId) => enqueueNis2ExternalExtraction(ctx, recordId),
    ended: async (db, row, failure) => {
        const entries = readReport(row.reportJson).map((entry): Nis2ExternalArchiveEntry => ({
            name: entryDisplayName(entry.path),
            ...(entry.outcome === 'LEFT_OUT'
                ? { outcome: 'REFUSED', code: REFUSALS[entry.reason ?? 'not-saved'] }
                : { outcome: entry.outcome === 'IMPORTED' ? 'ADDED' : 'DUPLICATE' }),
        }));
        const tally = (outcome: Nis2ExternalArchiveEntry['outcome']) => entries.filter((entry) => entry.outcome === outcome).length;
        const counts = { entries: entries.length, added: tally('ADDED'), duplicates: tally('DUPLICATE'), refused: tally('REFUSED') };
        const reason = failure ? FAILURES[failure] : counts.added + counts.duplicates === 0 ? FAILURES.ARCHIVE_EMPTY : null;
        const status = reason ? 'FAILED' : 'UNPACKED';
        const { count } = await db.nis2ExternalAssessmentArchive.updateMany({
            where: { id: row.targetId!, tenantId: row.tenantId, status: 'PENDING' },
            data: {
                status, statusReason: reason, entryCount: counts.entries, addedCount: counts.added, duplicateCount: counts.duplicates,
                refusedCount: counts.refused, entriesJson: JSON.stringify(entries), finishedAt: new Date(),
            },
        });
        if (count === 0) return;
        const { assessmentId } = await archiveRow(db, row);
        await logEvent(db, unpackContext(row.tenantId), {
            action: 'NIS2_EXTERNAL_ASSESSMENT_ARCHIVE_UNPACKED',
            entityType: 'Nis2ExternalAssessment',
            entityId: assessmentId,
            detailsJson: {
                category: 'custom', event: 'nis2_external_assessment_archive_unpacked', archiveId: row.targetId, status, ...(reason && { reason }), ...counts,
            },
        });
        recordNis2ExternalUnpack({ outcome: status, reason: reason ?? undefined, entries: counts.entries, durationMs: Date.now() - row.createdAt.getTime() });
    },
};

/** Who settles an archive's row: the job itself. */
function unpackContext(tenantId: string) {
    return buildSystemContext({
        tenantId,
        job: 'nis2-external-unpack',
        permissions: { canRead: true, canWrite: true, canAdmin: false, canAudit: false, canExport: false },
    });
}

/** The import of an assessment's archive, made on its first run; `null` when the archive is not waiting to be unpacked. */
export async function importOfNis2Archive({ tenantId, archiveId }: { tenantId: string; archiveId: string }): Promise<string | null> {
    return withTenantDb(tenantId, async (db) => {
        const archive = await db.nis2ExternalAssessmentArchive.findFirst({
            where: { id: archiveId, tenantId, status: 'PENDING' },
            select: { uploadedById: true, originalName: true, fileRecord: { select: { sizeBytes: true } } },
        });
        if (!archive) return null;
        // The archive names its uploader without a foreign key, so the account may be gone.
        const uploader = await db.user.findFirst({ where: { id: archive.uploadedById ?? '' }, select: { id: true } });
        const row = await db.archiveImport.upsert({
            where: { tenantId_importKind_targetId: { tenantId, importKind: 'NIS2_EXTERNAL', targetId: archiveId } },
            create: {
                tenantId, importKind: 'NIS2_EXTERNAL', targetId: archiveId, startedByUserId: uploader?.id ?? null, archiveName: archive.originalName,
                isLarge: isLargeArchive({ packedBytes: archive.fileRecord.sizeBytes }),
            },
            update: {},
            select: { id: true },
        });
        return row.id;
    });
}
