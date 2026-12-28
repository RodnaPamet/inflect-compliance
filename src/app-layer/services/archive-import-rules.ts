/**
 * What a ZIP may be imported into. Each kind of import has its rules: who may,
 * what an entry may be, and the record one becomes. An entry is held to exactly
 * what the same file uploaded on its own is.
 *
 * A new kind is an entry here and its name in `ARCHIVE_IMPORT_KINDS` and in the
 * CHECK `ArchiveImport_kind_shape`.
 *
 * @module app-layer/services/archive-import-rules
 */
import type { ArchiveImport } from '@prisma/client';
import { runInTenantContext, withTenantDb } from '@/lib/db-context';
import type { ArchiveImportKind } from '@/lib/upload/archive-import';
import { EvidenceArchiveDetailsSchema, type EvidenceArchiveDetails } from '../schemas/stored-upload.schemas';
import { assertEvidenceUploadTargets, assertMayUploadEvidence, recordEvidenceFileInTx } from '../usecases/evidence';
import { typeByExtension, type ArchiveImportRules } from './archive-import-kind';
import { afterEvidenceRecorded } from './evidence-file-recorded';
import { NIS2_EXTERNAL_IMPORT } from './nis2-external-unpack';

/** The types the evidence upload takes, by the extension an entry's name has. */
const EVIDENCE_TYPES: Readonly<Record<string, string>> = {
    pdf: 'application/pdf',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    png: 'image/png',
    gif: 'image/gif',
    webp: 'image/webp',
    csv: 'text/csv',
    txt: 'text/plain',
    doc: 'application/msword',
    docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    xls: 'application/vnd.ms-excel',
    xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    json: 'application/json',
};

const SURFACE = { method: 'JOB', path: 'evidence-import' } as const;
const optionsOf = (row: ArchiveImport): EvidenceArchiveDetails => EvidenceArchiveDetailsSchema.parse(JSON.parse(row.importOptions ?? '{}'));

const EVIDENCE_IMPORT: ArchiveImportRules = {
    maxFiles: 10_000,
    reports: 'LEFT_OUT',
    maxReported: 500,
    archiveOf: ({ tenantId, archiveFileRecordId }) => withTenantDb(tenantId, (db) => db.fileRecord.findFirst({
        where: { id: archiveFileRecordId ?? '', tenantId, status: 'STORED' },
        select: { pathKey: true, storageProvider: true, sizeBytes: true },
    })),
    authorize: async (ctx, row) => {
        const { controlId } = optionsOf(row);
        await assertMayUploadEvidence(ctx, { controlId }, SURFACE);
        await runInTenantContext(ctx, (db) => assertEvidenceUploadTargets(db, ctx, { controlId }));
    },
    typeOf: (name) => typeByExtension(EVIDENCE_TYPES, name),
    record: async (db, ctx, row, stored) => {
        const { controlId, category, folder, retentionUntil } = optionsOf(row);
        const evidence = await recordEvidenceFileInTx(db, ctx, stored, { title: stored.originalName, controlId, category, folder });
        if (retentionUntil) {
            await db.evidence.update({
                where: { id: evidence.id, tenantId: ctx.tenantId },
                data: { retentionUntil: new Date(retentionUntil), retentionPolicy: 'FIXED_DATE' },
            });
        }
        return { recordId: evidence.id, bytesRedundant: evidence.fileRecord.deduplicated };
    },
    after: (ctx, row, recordId) => afterEvidenceRecorded(ctx, recordId, optionsOf(row).controlId !== undefined),
    ended: async () => undefined,
};

export const ARCHIVE_IMPORT_RULES: Readonly<Record<ArchiveImportKind, ArchiveImportRules>> = {
    EVIDENCE: EVIDENCE_IMPORT,
    NIS2_EXTERNAL: NIS2_EXTERNAL_IMPORT,
};
