/**
 * Read one external-assessment file's text into chunks (#6287, epic #6286).
 * The body of the `nis2-external-extract` job.
 *
 *   the file row (must still be PENDING)
 *     → chunkStoredFile: the stored bytes (download gate, size cap, SHA-256
 *       checked against the record) → the deployment's parser → the AI Guard
 *       (guardParsedDocument) → section / paragraph chunks
 *     → one transaction: claim the row out of PENDING, store its chunks
 *
 * The parse runs OUTSIDE any transaction, as the knowledge index does: it can
 * take minutes, and no connection is held across it.
 *
 * ── Every file ends in a named state ───────────────────────────────────
 *
 *   READY       chunks stored; `chunkCount` and `charCount` are their size
 *   UNREADABLE  the bytes could not be read (READ_FAILED), were over the
 *               parser's cap (TOO_LARGE), did not hash to the record
 *               (HASH_MISMATCH) or failed the download gate (SCAN_GATE)
 *   WITHHELD    the AI Guard held the parsed text (GUARD_WITHHELD)
 *   FAILED      the parser refused it (its refusal reason, e.g.
 *               UNSUPPORTED_MEDIA, PARSER_UNAVAILABLE) or found no text
 *               (EMPTY_DOCUMENT)
 *
 * None of them is a success, and a document read as empty is never READY:
 * zero chunks is not a read file (a CHECK holds that too). Nothing here logs a
 * byte of the document.
 *
 * A READY file's passages are then embedded (#6288,
 * `nis2-external-passages.ts`). That is best effort: a refused route or a
 * failed call leaves the file READY with passages the evaluation embeds
 * before it reads them, and is logged with its reason, never thrown.
 *
 * @module app-layer/services/nis2-external-extract
 */
import { buildSystemContext } from '@/app-layer/context-system';
import { chunkStoredFile, type FileChunkDeps } from './knowledge-file-chunks';
import { runInTenantContext } from '@/lib/db-context';
import { deploymentParserRevision } from '@/lib/ai/parsing';
import { recordNis2ExternalExtract } from '@/lib/observability/integration-metrics';
import { logger } from '@/lib/observability/logger';
import { embedAssessmentPassages, type PassageEmbedDeps } from './nis2-external-passages';
import type { RequestContext } from '@/app-layer/types';

export type Nis2ExternalExtractOutcome =
    | 'READY'
    | 'UNREADABLE'
    | 'WITHHELD'
    | 'FAILED'
    /** The row is gone (removed from the assessment) or already read: nothing to do. */
    | 'NOT_PENDING';

export interface Nis2ExternalExtractResult {
    outcome: Nis2ExternalExtractOutcome;
    reason?: string;
    chunks: number;
    chars: number;
}

/** The job's context: the tenant's, as a JOB, writing only this file's rows. */
export function extractContext(tenantId: string): RequestContext {
    return buildSystemContext({
        tenantId,
        job: 'nis2-external-extract',
        permissions: { canRead: true, canWrite: true, canAdmin: false, canAudit: false, canExport: false },
    });
}

/** Mark the row out of PENDING. Returns false when it was no longer PENDING. */
async function settle(
    ctx: RequestContext,
    fileId: string,
    data: { status: 'UNREADABLE' | 'WITHHELD' | 'FAILED'; statusReason: string },
): Promise<boolean> {
    const updated = await runInTenantContext(ctx, (db) =>
        db.nis2ExternalAssessmentFile.updateMany({
            where: { id: fileId, tenantId: ctx.tenantId, status: 'PENDING' },
            data: { ...data, extractedAt: new Date() },
        }),
    );
    return updated.count > 0;
}

export interface Nis2ExternalExtractDeps extends FileChunkDeps {
    readonly embed?: PassageEmbedDeps;
}

export async function extractNis2ExternalFile(
    input: { tenantId: string; fileId: string },
    deps: Nis2ExternalExtractDeps = {},
): Promise<Nis2ExternalExtractResult> {
    const started = performance.now();
    const result = await extract(input, deps);
    recordNis2ExternalExtract({
        outcome: result.outcome,
        reason: result.reason,
        durationMs: performance.now() - started,
    });
    if (result.outcome === 'READY') await embedReadFile(input, deps.embed);
    return result;
}

/** Embed a file just read. Best effort: the evaluation catches up whatever this leaves. */
async function embedReadFile(input: { tenantId: string; fileId: string }, deps?: PassageEmbedDeps): Promise<void> {
    try {
        const embedded = await embedAssessmentPassages(extractContext(input.tenantId), { fileId: input.fileId }, deps);
        if (!embedded.ok) {
            logger.warn('nis2-external: passages not embedded', {
                component: 'nis2-external-extract',
                fileId: input.fileId,
                reason: embedded.reason === 'ROUTE_REFUSED' ? embedded.refusal : embedded.failure,
                embedded: embedded.embedded,
            });
        }
    } catch (err) {
        logger.warn('nis2-external: embedding pass threw', {
            component: 'nis2-external-extract',
            fileId: input.fileId,
            error: err instanceof Error ? err.name : 'unknown',
        });
    }
}

async function extract(
    input: { tenantId: string; fileId: string },
    deps: FileChunkDeps,
): Promise<Nis2ExternalExtractResult> {
    const ctx = extractContext(input.tenantId);
    const row = await runInTenantContext(ctx, (db) =>
        db.nis2ExternalAssessmentFile.findFirst({
            where: { id: input.fileId, tenantId: input.tenantId },
            select: {
                status: true,
                fileRecord: {
                    select: {
                        pathKey: true,
                        storageProvider: true,
                        mimeType: true,
                        sizeBytes: true,
                        sha256: true,
                        scanStatus: true,
                    },
                },
            },
        }),
    );
    if (!row || row.status !== 'PENDING') return { outcome: 'NOT_PENDING', chunks: 0, chars: 0 };

    const cut = await chunkStoredFile(ctx, row.fileRecord, deploymentParserRevision() ?? 'none', deps);

    if (!cut.ok) {
        const { status, reason } =
            cut.outcome === 'SOURCE_UNREADABLE'
                ? { status: 'UNREADABLE' as const, reason: cut.parse.reason ?? 'READ_FAILED' }
                : cut.outcome === 'PARSE_WITHHELD'
                  ? { status: 'WITHHELD' as const, reason: 'GUARD_WITHHELD' }
                  : { status: 'FAILED' as const, reason: cut.parse.reason ?? 'PARSE_FAILED' };
        const settled = await settle(ctx, input.fileId, { status, statusReason: reason });
        return settled ? { outcome: status, reason, chunks: 0, chars: 0 } : { outcome: 'NOT_PENDING', chunks: 0, chars: 0 };
    }

    const chunks = cut.chunks.filter((c) => c.text.trim().length > 0);
    if (chunks.length === 0) {
        const settled = await settle(ctx, input.fileId, { status: 'FAILED', statusReason: 'EMPTY_DOCUMENT' });
        return settled
            ? { outcome: 'FAILED', reason: 'EMPTY_DOCUMENT', chunks: 0, chars: 0 }
            : { outcome: 'NOT_PENDING', chunks: 0, chars: 0 };
    }
    const chars = chunks.reduce((n, c) => n + c.text.length, 0);

    const stored = await runInTenantContext(ctx, async (db) => {
        // Claim first: a file removed or read meanwhile gets no chunks.
        const claimed = await db.nis2ExternalAssessmentFile.updateMany({
            where: { id: input.fileId, tenantId: input.tenantId, status: 'PENDING' },
            data: {
                status: 'READY',
                statusReason: null,
                chunkCount: chunks.length,
                charCount: chars,
                extractedAt: new Date(),
            },
        });
        if (claimed.count === 0) return false;
        // The encryption extension covers createMany (Epic B), so `text` and
        // `sectionPath` are stored encrypted.
        await db.nis2ExternalAssessmentChunk.createMany({
            data: chunks.map((c, i) => ({
                tenantId: input.tenantId,
                fileId: input.fileId,
                position: i,
                kind: c.kind,
                text: c.text,
                page: c.page,
                sectionPath: c.sectionPath,
            })),
        });
        return true;
    });
    return stored
        ? { outcome: 'READY', chunks: chunks.length, chars }
        : { outcome: 'NOT_PENDING', chunks: 0, chars: 0 };
}
