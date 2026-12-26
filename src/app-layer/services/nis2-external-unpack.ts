/**
 * The body of the `nis2-external-unpack` job (#6294): open one ZIP uploaded
 * into an external NIS2 assessment and take each document in it into the
 * assessment, as if it had been uploaded on its own.
 *
 *   archive row PENDING ──► the uploader, read again (ACTIVE, admin tier)
 *   ──► the assessment still collecting ──► the stored bytes ──► central
 *   directory: entry count, declared total ──► per entry: path, ratio,
 *   nested archive, type, size ──► bounded inflation ──► the upload's own intake
 *   (type, size, virus scan, known-infected hash, dedup, the 500-file cap)
 *   ──► UNPACKED / FAILED, every entry named with its outcome
 *
 * It reuses the evidence bulk import's safety helpers rather than a second
 * copy of them: the path check, the ratio check, and inflation that counts
 * bytes as they arrive and stops past what the archive declared.
 *
 * Each entry goes through `takeNis2ExternalAssessmentFile`, the function an
 * upload calls, so a document from a ZIP is scanned, deduplicated and counted
 * against the assessment's cap exactly as one uploaded on its own.
 *
 * Zero is never complete: an archive from which no document was taken or found
 * already present ends FAILED `NO_USABLE_ENTRY`, never UNPACKED with nothing in
 * it. A false size claim stops the archive (`SIZE_CLAIM_FALSE`); documents
 * already taken from it stay, since each passed every check on its own.
 *
 * The job acts as the person who uploaded the archive, read again when it
 * runs (`resolveInitiatorContext`): a stored file names its uploader, and an
 * uploader who has left, or lost the admin tier, while the archive waited
 * unpacks nothing (`UPLOADER_NOT_ACTIVE` / `UPLOADER_NOT_AUTHORISED`).
 *
 * @module app-layer/services/nis2-external-unpack
 */
import type { Readable } from 'node:stream';
import JSZip from 'jszip';
import { buildSystemContext, resolveInitiatorContext } from '@/app-layer/context-system';
import {
    entryInflateLimit,
    isLikelyZipBombEntry,
    isOversizeEntry,
    isUnsafeZipEntryPath,
    MAX_ENTRIES,
    MAX_UNCOMPRESSED_BYTES,
    safeBasename,
} from '@/app-layer/jobs/evidence-import';
import {
    enqueueNis2ExternalExtraction,
    takeNis2ExternalAssessmentFile,
    type ArchiveEntryRefusalCode,
    type Nis2ExternalArchiveEntry,
} from '@/app-layer/usecases/nis2-external-assessment';
import { assertCanRunNis2ExternalAssessment } from '@/app-layer/policies/nis2-external-assessment.policies';
import { logEvent } from '@/app-layer/events/audit';
import type { RequestContext } from '@/app-layer/types';
import { ArchiveSizeClaimError, inflateEntryBounded, type InflatedEntry } from '@/lib/archive/inflate-entry';
import { runInTenantContext } from '@/lib/db-context';
import { sanitizePlainText } from '@/lib/security/sanitize';
import { isDownloadAllowed } from '@/lib/storage/av-scan';
import { MAX_IN_MEMORY_BYTES } from '@/lib/storage/in-memory-limit';
import { getProviderByName } from '@/lib/storage/index';
import type { StorageProviderType } from '@/lib/storage/types';
import { logger } from '@/lib/observability/logger';
import { recordNis2ExternalUnpack } from '@/lib/observability/integration-metrics';

/** Why an archive as a whole was not unpacked. */
export type Nis2ExternalUnpackFailure =
    | 'UPLOADER_NOT_ACTIVE'
    | 'UPLOADER_NOT_AUTHORISED'
    | 'NOT_COLLECTING'
    | 'ARCHIVE_UNAVAILABLE'
    | 'ARCHIVE_UNREADABLE'
    /** The stored archive is larger than one process takes into memory. */
    | 'ARCHIVE_OVER_LIMIT'
    | 'TOO_MANY_ENTRIES'
    | 'ARCHIVE_TOO_LARGE'
    | 'SIZE_CLAIM_FALSE'
    | 'NO_USABLE_ENTRY';

export interface Nis2ExternalUnpackResult {
    outcome: 'UNPACKED' | 'FAILED' | 'NOT_PENDING';
    reason?: Nis2ExternalUnpackFailure;
    entries: number;
    added: number;
    duplicates: number;
    refused: number;
}

/** The documents an entry may be, by extension: the types the assessment reads. */
const ENTRY_MIME_BY_EXTENSION: Readonly<Record<string, string>> = {
    pdf: 'application/pdf',
    doc: 'application/msword',
    docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    txt: 'text/plain',
    csv: 'text/csv',
};

/** Archives inside the archive: named, and not unpacked. */
const NESTED_ARCHIVE_EXTENSIONS: ReadonlySet<string> = new Set([
    'zip', '7z', 'rar', 'tar', 'gz', 'tgz', 'bz2', 'xz', 'cab', 'jar',
]);

function extensionOf(name: string): string {
    const dot = name.lastIndexOf('.');
    return dot >= 0 ? name.slice(dot + 1).toLowerCase() : '';
}

/** Operating-system litter that is no one's evidence: skipped, never reported. */
function isMetadataEntry(path: string): boolean {
    return path.startsWith('__MACOSX/') || path.endsWith('.DS_Store') || (path.split('/').pop() ?? '').startsWith('._');
}

/** The name an entry is shown and cited under: its path in the archive, sanitised. */
function entryDisplayName(path: string): string {
    const clean = sanitizePlainText(path).trim();
    return (clean || 'unnamed').slice(0, 255);
}

/** The job's own context: reads and settles the archive row, and nothing else. */
function unpackContext(tenantId: string): RequestContext {
    return buildSystemContext({
        tenantId,
        job: 'nis2-external-unpack',
        permissions: { canRead: true, canWrite: true, canAdmin: false, canAudit: false, canExport: false },
    });
}

export interface Nis2ExternalUnpackDeps {
    /** The stored archive's bytes. Tests supply them; production reads storage. */
    readonly readArchive?: (file: { pathKey: string; storageProvider: string | null }) => Promise<Buffer>;
}

async function readStoredArchive(file: { pathKey: string; storageProvider: string | null }): Promise<Buffer> {
    const provider = getProviderByName((file.storageProvider || 'local') as StorageProviderType);
    const stream: Readable = provider.readStream(file.pathKey);
    const parts: Buffer[] = [];
    for await (const chunk of stream) {
        parts.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array));
    }
    return Buffer.concat(parts);
}

export async function unpackNis2ExternalArchive(
    input: { tenantId: string; archiveId: string; requestId?: string },
    deps: Nis2ExternalUnpackDeps = {},
): Promise<Nis2ExternalUnpackResult> {
    const started = performance.now();
    const result = await unpack(input, deps);
    recordNis2ExternalUnpack({
        outcome: result.outcome,
        reason: result.reason,
        entries: result.entries,
        durationMs: performance.now() - started,
    });
    return result;
}

async function unpack(
    input: { tenantId: string; archiveId: string; requestId?: string },
    deps: Nis2ExternalUnpackDeps,
): Promise<Nis2ExternalUnpackResult> {
    const jobCtx = unpackContext(input.tenantId);
    const archive = await runInTenantContext(jobCtx, (db) =>
        db.nis2ExternalAssessmentArchive.findFirst({
            where: { id: input.archiveId, tenantId: input.tenantId },
            select: {
                status: true,
                assessmentId: true,
                uploadedById: true,
                assessment: { select: { status: true } },
                fileRecord: { select: { pathKey: true, storageProvider: true, scanStatus: true, sizeBytes: true } },
            },
        }),
    );
    if (!archive || archive.status !== 'PENDING') return tally('NOT_PENDING');

    const fail = async (
        reason: Nis2ExternalUnpackFailure,
        entries: Nis2ExternalArchiveEntry[] = [],
    ): Promise<Nis2ExternalUnpackResult> => settle(jobCtx, input.archiveId, archive.assessmentId, 'FAILED', reason, entries);

    const uploader = archive.uploadedById
        ? await resolveInitiatorContext({
              tenantId: input.tenantId,
              userId: archive.uploadedById,
              requestId: input.requestId ?? `nis2-external-unpack-${input.archiveId}`,
          })
        : null;
    if (!uploader) return fail('UPLOADER_NOT_ACTIVE');
    try {
        assertCanRunNis2ExternalAssessment(uploader);
    } catch {
        return fail('UPLOADER_NOT_AUTHORISED');
    }
    if (archive.assessment.status !== 'DRAFT') return fail('NOT_COLLECTING');
    if (!isDownloadAllowed(archive.fileRecord.scanStatus)) return fail('ARCHIVE_UNAVAILABLE');
    if (archive.fileRecord.sizeBytes > MAX_IN_MEMORY_BYTES) return fail('ARCHIVE_OVER_LIMIT');

    let bytes: Buffer;
    try {
        bytes = await (deps.readArchive ?? readStoredArchive)(archive.fileRecord);
    } catch (err) {
        logger.warn('nis2-external: reading a stored archive failed', {
            component: 'nis2-external-unpack',
            archiveId: input.archiveId,
            error: err instanceof Error ? err.name : 'unknown',
        });
        return fail('ARCHIVE_UNAVAILABLE');
    }

    let zip: JSZip;
    try {
        zip = await JSZip.loadAsync(bytes);
    } catch {
        return fail('ARCHIVE_UNREADABLE');
    }

    // The central directory's own claims, before anything is inflated.
    const listed: Array<{ path: string; compressedSize: number; uncompressedSize: number; obj: JSZip.JSZipObject }> = [];
    zip.forEach((path, obj) => {
        if (obj.dir || isMetadataEntry(path)) return;
        const data = (obj as unknown as { _data?: { uncompressedSize?: number; compressedSize?: number } })._data;
        listed.push({
            path,
            compressedSize: data?.compressedSize ?? 0,
            uncompressedSize: data?.uncompressedSize ?? 0,
            obj,
        });
    });
    if (listed.length > MAX_ENTRIES) return fail('TOO_MANY_ENTRIES');
    const declared = listed.reduce((n, e) => n + (e.uncompressedSize || 0), 0);
    if (declared > MAX_UNCOMPRESSED_BYTES) return fail('ARCHIVE_TOO_LARGE');

    const entries: Nis2ExternalArchiveEntry[] = [];
    const toExtract: string[] = [];
    const refuse = (name: string, code: ArchiveEntryRefusalCode) => entries.push({ name, outcome: 'REFUSED', code });
    let inflated = 0;
    let sizeClaimFalse = false;

    for (const entry of listed) { // guardrail-allow: n+1 — each entry is stored before its row is checked; at most MAX_ENTRIES
        const name = entryDisplayName(entry.path);
        const basename = isUnsafeZipEntryPath(entry.path) ? null : safeBasename(entry.path);
        if (!basename) {
            refuse(name, 'UNSAFE_PATH');
            continue;
        }
        if (isLikelyZipBombEntry(entry)) {
            refuse(name, 'ZIP_BOMB_RATIO');
            continue;
        }
        const ext = extensionOf(basename);
        if (NESTED_ARCHIVE_EXTENSIONS.has(ext)) {
            refuse(name, 'NESTED_ARCHIVE');
            continue;
        }
        const mimeType = ENTRY_MIME_BY_EXTENSION[ext];
        if (!mimeType) {
            refuse(name, 'FILE_TYPE_NOT_ALLOWED');
            continue;
        }
        if (isOversizeEntry(entry)) {
            refuse(name, 'FILE_TOO_LARGE');
            continue;
        }

        let content: InflatedEntry;
        try {
            content = await inflateEntryBounded(entry.obj, entryInflateLimit(entry, inflated), entry.path);
        } catch (err) {
            if (err instanceof ArchiveSizeClaimError) {
                // Every check above read the archive's own claims, and one was
                // false: nothing further in it is taken.
                refuse(name, 'ENTRY_UNREADABLE');
                sizeClaimFalse = true;
                break;
            }
            refuse(name, 'ENTRY_UNREADABLE');
            continue;
        }
        inflated += content.size;

        const file = new File(content.chunks, basename, { type: mimeType });
        const taken = await takeNis2ExternalAssessmentFile(uploader, archive.assessmentId, file, name, {
            archiveId: input.archiveId,
        });
        if (taken.kind === 'added') {
            entries.push({ name, outcome: 'ADDED' });
            toExtract.push(taken.id);
        } else if (taken.kind === 'duplicate') {
            entries.push({ name, outcome: 'DUPLICATE' });
        } else {
            refuse(name, taken.code);
        }
    }

    // After every row has committed: the extraction reads the row it is given.
    for (const fileId of toExtract) {
        await enqueueNis2ExternalExtraction(uploader, fileId);
    }

    if (sizeClaimFalse) return fail('SIZE_CLAIM_FALSE', entries);
    const usable = entries.filter((e) => e.outcome !== 'REFUSED').length;
    if (usable === 0) return fail('NO_USABLE_ENTRY', entries);
    return settle(jobCtx, input.archiveId, archive.assessmentId, 'UNPACKED', null, entries);
}

function tally(
    outcome: Nis2ExternalUnpackResult['outcome'],
    entries: readonly Nis2ExternalArchiveEntry[] = [],
    reason?: Nis2ExternalUnpackFailure,
): Nis2ExternalUnpackResult {
    return {
        outcome,
        ...(reason ? { reason } : {}),
        entries: entries.length,
        added: entries.filter((e) => e.outcome === 'ADDED').length,
        duplicates: entries.filter((e) => e.outcome === 'DUPLICATE').length,
        refused: entries.filter((e) => e.outcome === 'REFUSED').length,
    };
}

/** Write the archive's ending, once: an archive no longer PENDING is left alone. */
async function settle(
    ctx: RequestContext,
    archiveId: string,
    assessmentId: string,
    status: 'UNPACKED' | 'FAILED',
    reason: Nis2ExternalUnpackFailure | null,
    entries: readonly Nis2ExternalArchiveEntry[],
): Promise<Nis2ExternalUnpackResult> {
    const result = tally(status, entries, reason ?? undefined);
    const settled = await runInTenantContext(ctx, async (db) => {
        const updated = await db.nis2ExternalAssessmentArchive.updateMany({
            where: { id: archiveId, tenantId: ctx.tenantId, status: 'PENDING' },
            data: {
                status,
                statusReason: reason,
                entryCount: result.entries,
                addedCount: result.added,
                duplicateCount: result.duplicates,
                refusedCount: result.refused,
                entriesJson: JSON.stringify(entries),
                finishedAt: new Date(),
            },
        });
        if (updated.count === 0) return false;
        await logEvent(db, ctx, {
            action: 'NIS2_EXTERNAL_ASSESSMENT_ARCHIVE_UNPACKED',
            entityType: 'Nis2ExternalAssessment',
            entityId: assessmentId,
            detailsJson: {
                category: 'custom',
                event: 'nis2_external_assessment_archive_unpacked',
                archiveId,
                status,
                ...(reason ? { reason } : {}),
                entries: result.entries,
                added: result.added,
                duplicates: result.duplicates,
                refused: result.refused,
            },
        });
        return true;
    });
    return settled ? result : tally('NOT_PENDING');
}
