/**
 * Evidence from a ZIP: take the archive in, and say how its import stands.
 *
 * An archive small enough for one request arrives here; a larger one arrives in
 * pieces (`EVIDENCE_ARCHIVE`, services/stored-upload-purposes.ts). Both end in
 * the same row and the same job, `services/archive-import.ts`.
 *
 * @module app-layer/usecases/evidence-bulk-import
 */
import { Readable } from 'node:stream';
import type { ArchiveImport } from '@prisma/client';
import { runInTenantContext } from '@/lib/db-context';
import { notFound } from '@/lib/errors/types';
import { buildTenantObjectKey, getStorageProvider } from '@/lib/storage';
import type { ArchiveImportFailure, EvidenceImportListed, EvidenceImportView } from '@/lib/upload/archive-import';
import type { EvidenceArchiveDetails } from '../schemas/stored-upload.schemas';
import { archiveImportFailureMessage } from '../services/archive-import-failure';
import { readReport } from '../services/archive-import-kind';
import { askToImport, assertMayStartImport, recordEvidenceArchiveInTx } from '../services/archive-import-start';
import { runWithWrittenFile } from '../services/written-file';
import type { RequestContext } from '../types';
import { assertEvidenceUploadTargets, assertMayUploadEvidence } from './evidence';

const STATES = { WAITING: 'waiting', RUNNING: 'active', DONE: 'completed', FAILED: 'failed' } as const;
const SURFACE = { method: 'POST', path: '/api/t/[tenantSlug]/evidence/imports' } as const;
/** An import that said nothing for this long is asked for again. */
const SILENCE_MS = 2 * 60_000;
/** How long an ended import stays in the person's list. */
const ENDED_SHOWN_MS = 48 * 60 * 60_000;
const ENDED_LISTED = 20;
/** Far more than the ten a person may have unfinished, so none is ever cut. */
const UNFINISHED_LISTED = 100;

/** A list reads neither: they are encrypted, and the report of a large archive is long. */
const UNLISTED = { reportJson: true, importOptions: true } as const;

function toListed(row: Omit<ArchiveImport, keyof typeof UNLISTED>): EvidenceImportListed {
    const counts = { extracted: row.importedCount, skipped: row.skippedCount, errored: row.erroredCount };
    const message = row.failureCode ? archiveImportFailureMessage(row.failureCode as ArchiveImportFailure) : null;
    return {
        jobId: row.id,
        fileName: row.archiveName,
        state: STATES[row.status as keyof typeof STATES],
        progress: row.entryCount === null ? null : { ...counts, totalEntries: row.entryCount },
        waitsForRoom: row.endedAt === null && row.roomShortSince !== null,
        result: row.endedAt ? { details: counts } : null,
        failure: message ? { code: row.failureCode as ArchiveImportFailure, message } : null,
        failedReason: message,
        createdAt: row.createdAt,
        endedAt: row.endedAt,
    };
}

function toView(row: ArchiveImport): EvidenceImportView {
    const { result, ...listed } = toListed(row);
    const skipReasons = readReport(row.reportJson).map(({ path, reason }) => ({ path, reason: reason ?? 'not-saved' as const }));
    return { ...listed, result: result && { details: { ...result.details, skipReasons } } };
}

/** Store an archive that came in one request and queue its import. */
export async function startEvidenceImport(ctx: RequestContext, file: File, options: EvidenceArchiveDetails): Promise<{ import: EvidenceImportView; sizeBytes: number }> {
    await assertMayUploadEvidence(ctx, options, SURFACE);
    await runInTenantContext(ctx, (db) => assertEvidenceUploadTargets(db, ctx, { controlId: options.controlId }));
    await assertMayStartImport(ctx);

    const storage = getStorageProvider();
    const originalName = file.name || 'archive.zip';
    const mimeType = 'application/zip';
    const pathKey = buildTenantObjectKey(ctx.tenantId, 'temp', originalName);
    const written = await storage.write(pathKey, Readable.from(Buffer.from(await file.arrayBuffer())), { mimeType });
    const row = await runWithWrittenFile(ctx, { storage, pathKey }, (db) => recordEvidenceArchiveInTx(
        db, ctx, { pathKey, originalName, mimeType, storageProvider: storage.name, ...written }, options,
    ));
    await askToImport(row);
    return { import: toView(row), sizeBytes: written.sizeBytes };
}

/** Ask again for the job of an import that said nothing for a while. Asking for one that is still there adds nothing. */
async function askIfQuiet(row: Omit<ArchiveImport, keyof typeof UNLISTED>): Promise<void> {
    if (!row.endedAt && Date.now() - row.updatedAt.getTime() > SILENCE_MS) await askToImport(row);
}

/** One evidence import of the workspace. */
export async function getEvidenceImport(ctx: RequestContext, importId: string): Promise<EvidenceImportView> {
    await assertMayUploadEvidence(ctx, {});
    const row = await runInTenantContext(ctx, (db) => db.archiveImport.findFirst({ where: { id: importId, tenantId: ctx.tenantId, importKind: 'EVIDENCE' } }));
    if (!row) throw notFound('Import not found.');
    await askIfQuiet(row);
    return toView(row);
}

/**
 * The person's own imports: all that are not over, then the ones that ended
 * last. Read apart, so that a long one is not pushed off the list by many
 * short ones begun after it. `endedCut` says that more ended lately than fit.
 */
export async function listEvidenceImports(ctx: RequestContext): Promise<{ imports: EvidenceImportListed[]; endedCut: boolean }> {
    await assertMayUploadEvidence(ctx, {});
    const mine = { tenantId: ctx.tenantId, startedByUserId: ctx.userId, importKind: 'EVIDENCE' };
    const { unfinished, ended } = await runInTenantContext(ctx, async (db) => ({
        // First, so that one ending between the two reads is in both rather than in neither.
        unfinished: await db.archiveImport.findMany({
            where: { ...mine, endedAt: null },
            orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
            take: UNFINISHED_LISTED,
            omit: UNLISTED,
        }),
        ended: await db.archiveImport.findMany({
            where: { ...mine, endedAt: { gt: new Date(Date.now() - ENDED_SHOWN_MS) } },
            orderBy: [{ endedAt: 'desc' }, { id: 'asc' }],
            take: ENDED_LISTED + 1,
            omit: UNLISTED,
        }),
    }));
    for (const row of unfinished) await askIfQuiet(row);
    const over = ended.slice(0, ENDED_LISTED);
    const underWay = unfinished.filter((row) => !over.some(({ id }) => id === row.id));
    return { imports: [...underWay, ...over].map(toListed), endedCut: ended.length > ENDED_LISTED };
}
