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
import type { ArchiveImportFailure, EntryLeftOut } from '@/lib/upload/archive-import';
import type { EvidenceArchiveDetails } from '../schemas/stored-upload.schemas';
import { archiveImportFailureMessage } from '../services/archive-import-failure';
import { readReport } from '../services/archive-import-kind';
import { askToImport, assertMayStartImport, recordEvidenceArchiveInTx } from '../services/archive-import-start';
import { runWithWrittenFile } from '../services/written-file';
import type { RequestContext } from '../types';
import { assertEvidenceUploadTargets, assertMayUploadEvidence } from './evidence';

/** How an import stands, in the words the import page has always polled for. */
export interface EvidenceImportView {
    /** The import's id. */
    jobId: string;
    fileName: string;
    state: 'waiting' | 'active' | 'completed' | 'failed';
    /** Null until the archive's list of files was read. */
    progress: { extracted: number; skipped: number; errored: number; totalEntries: number } | null;
    /** It goes on by itself once the server has room for the next file, and ends if it has none for a day. */
    waitsForRoom: boolean;
    /** Once it has ended, whichever way. */
    result: { details: { extracted: number; skipped: number; errored: number; skipReasons: Array<{ path: string; reason: EntryLeftOut }> } } | null;
    failure: { code: ArchiveImportFailure; message: string } | null;
    /** The failure's sentence, or null. */
    failedReason: string | null;
    createdAt: Date;
    endedAt: Date | null;
}

const STATES = { WAITING: 'waiting', RUNNING: 'active', DONE: 'completed', FAILED: 'failed' } as const;
const SURFACE = { method: 'POST', path: '/api/t/[tenantSlug]/evidence/imports' } as const;
/** An import that said nothing for this long is asked for again. */
const SILENCE_MS = 2 * 60_000;
/** How long an ended import stays in the person's list. */
const ENDED_SHOWN_MS = 48 * 60 * 60_000;
const LISTED = 20;

function toView(row: ArchiveImport): EvidenceImportView {
    const counts = { extracted: row.importedCount, skipped: row.skippedCount, errored: row.erroredCount };
    const message = row.failureCode ? archiveImportFailureMessage(row.failureCode as ArchiveImportFailure) : null;
    return {
        jobId: row.id,
        fileName: row.archiveName,
        state: STATES[row.status as keyof typeof STATES],
        progress: row.entryCount === null ? null : { ...counts, totalEntries: row.entryCount },
        waitsForRoom: row.endedAt === null && row.roomShortSince !== null,
        result: row.endedAt
            ? { details: { ...counts, skipReasons: readReport(row.reportJson).map(({ path, reason }) => ({ path, reason: reason ?? 'not-saved' })) } }
            : null,
        failure: message ? { code: row.failureCode as ArchiveImportFailure, message } : null,
        failedReason: message,
        createdAt: row.createdAt,
        endedAt: row.endedAt,
    };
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

/** One evidence import of the workspace. Asks for its job again when it has gone quiet. */
export async function getEvidenceImport(ctx: RequestContext, importId: string): Promise<EvidenceImportView> {
    await assertMayUploadEvidence(ctx, {});
    const row = await runInTenantContext(ctx, (db) => db.archiveImport.findFirst({ where: { id: importId, tenantId: ctx.tenantId, importKind: 'EVIDENCE' } }));
    if (!row) throw notFound('Import not found.');
    if (!row.endedAt && Date.now() - row.updatedAt.getTime() > SILENCE_MS) await askToImport(row);
    return toView(row);
}

/** The person's own imports that are not over, and the ones that ended lately. */
export async function listEvidenceImports(ctx: RequestContext): Promise<EvidenceImportView[]> {
    await assertMayUploadEvidence(ctx, {});
    const rows = await runInTenantContext(ctx, (db) => db.archiveImport.findMany({
        where: {
            tenantId: ctx.tenantId, startedByUserId: ctx.userId, importKind: 'EVIDENCE',
            OR: [{ endedAt: null }, { endedAt: { gt: new Date(Date.now() - ENDED_SHOWN_MS) } }],
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
        take: LISTED,
    }));
    return rows.map(toView);
}
