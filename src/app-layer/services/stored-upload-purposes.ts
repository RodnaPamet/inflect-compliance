/**
 * What a file sent in pieces may be for, and the rules of each purpose.
 *
 * Each purpose names an upload the product already has. Its `authorize` makes
 * that upload's own permission and target checks, its `record` runs that
 * upload's own recording function, and `after` does what follows its commit, so
 * a large file is held to exactly what a small one is.
 *
 * A new purpose is an entry here, its name in `STORED_UPLOAD_PURPOSES` and in
 * the CHECK `StoredUpload_purpose_known`, and the door that offers it
 * (`UploadDoor`, usecases/stored-uploads.ts).
 *
 * @module app-layer/services/stored-upload-purposes
 */
import type { StoredUpload } from '@prisma/client';
import type { z } from 'zod';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { isAllowedMime } from '@/lib/storage';
import { assertPermission } from '@/lib/security/assert-permission';
import type { StoredUploadPurpose, StoredUploadResultKind } from '@/lib/upload/stored-upload';
import { notFound } from '@/lib/errors/types';
import { ControlEvidenceDetailsSchema, EvidenceArchiveDetailsSchema, EvidenceFileDetailsSchema } from '../schemas/stored-upload.schemas';
import type { RequestContext } from '../types';
import {
    assertEvidenceUploadTargets,
    assertMayUploadEvidence,
    readReplaceableEvidence,
    recordEvidenceFileInTx,
    recordEvidenceReplacementInTx,
    type EvidenceUploadMetadata,
} from '../usecases/evidence';
import {
    assertMayAddNis2ExternalArchive,
    assertMayAddNis2ExternalFile,
    displayName,
    enqueueNis2ExternalExtraction,
    enqueueNis2ExternalUnpack,
    EXTERNAL_ASSESSMENT_MIME_TYPES,
    isZipUpload,
    recordNis2ExternalArchiveInTx,
    recordNis2ExternalFileInTx,
} from '../usecases/nis2-external-assessment';
import { askToImport, assertMayStartImport, recordEvidenceArchiveInTx } from './archive-import-start';
import { afterEvidenceFileReplaced, afterEvidenceRecorded } from './evidence-file-recorded';
import { recordStoredFileInTx } from './stored-upload';
import { uploadRefusal } from './stored-upload-failure';
import type { StoredBytes } from './written-file';

/** What an upload is about: the record it names and what the person wrote beside the file. */
export interface UploadSubject {
    readonly targetId: string | null;
    readonly details: unknown;
}

export interface UploadRecorded {
    readonly recordId: string;
    readonly kind: StoredUploadResultKind;
    /** An older record already holds the same bytes, so the copy just sent is not needed. */
    readonly bytesRedundant: boolean;
}

export interface UploadPurposeRules {
    /** The file is an archive: unpacking it takes at least its own size again, while it is still there. */
    readonly isUnpacked?: boolean;
    /** What else is asked before the first piece, and not again. */
    mayStart?(ctx: RequestContext): Promise<void>;
    accepts(file: { name: string; type: string }): boolean;
    /** The permission and the target. Asked at every request and again when the file is recorded. */
    authorize(ctx: RequestContext, subject: UploadSubject, surface: { method: string; path: string }): Promise<void>;
    record(db: PrismaTx, ctx: RequestContext, subject: UploadSubject, stored: StoredBytes): Promise<UploadRecorded>;
    /** What follows the commit. Safe to repeat. */
    after(ctx: RequestContext, subject: UploadSubject, recorded: Pick<UploadRecorded, 'recordId' | 'kind'>): Promise<void>;
}

export function subjectOf(row: Pick<StoredUpload, 'targetId' | 'uploadDetails'>): UploadSubject {
    return { targetId: row.targetId, details: row.uploadDetails ? JSON.parse(row.uploadDetails) : null };
}

/** The record a purpose names. The database refuses a row without one. */
function target(subject: UploadSubject): string {
    if (!subject.targetId) throw notFound('Upload not found');
    return subject.targetId;
}

/** A new evidence file, with the links the purpose gives it. */
function evidencePurpose(metadataOf: (subject: UploadSubject) => EvidenceUploadMetadata): UploadPurposeRules {
    return {
        accepts: (file) => isAllowedMime(file.type),
        authorize: async (ctx, subject, surface) => {
            const metadata = metadataOf(subject);
            await assertMayUploadEvidence(ctx, metadata, surface);
            await runInTenantContext(ctx, (db) => assertEvidenceUploadTargets(db, ctx, metadata));
        },
        record: async (db, ctx, subject, stored) => {
            const evidence = await recordEvidenceFileInTx(db, ctx, stored, metadataOf(subject));
            return { recordId: evidence.id, kind: 'CREATED', bytesRedundant: evidence.fileRecord.deduplicated };
        },
        after: async (ctx, subject, { recordId }) => {
            const { controlId, controlIds } = metadataOf(subject);
            await afterEvidenceRecorded(ctx, recordId, Boolean(controlId || controlIds?.length));
        },
    };
}

const parsed = <T>(schema: z.ZodType<T>, details: unknown): T => schema.parse(details ?? {});

/** Some browsers know no type for a ZIP, so its name decides too. */
const ZIP_TYPES: ReadonlySet<string> = new Set(['application/zip', 'application/octet-stream']);
const isZipFile = (file: { name: string; type: string }) => /\.zip$/i.test(file.name) && ZIP_TYPES.has(file.type);

const mayAddToAssessment: UploadPurposeRules['authorize'] = async (ctx, subject, surface) => {
    // The key the assessment's upload route takes, denial row included.
    await assertPermission(ctx, 'admin.manage', surface);
    await assertMayAddNis2ExternalFile(ctx, target(subject));
};

export const UPLOAD_PURPOSES: Readonly<Record<StoredUploadPurpose, UploadPurposeRules>> = {
    EVIDENCE_FILE: evidencePurpose((subject) => parsed(EvidenceFileDetailsSchema, subject.details)),
    CONTROL_EVIDENCE: evidencePurpose((subject) => ({ ...parsed(ControlEvidenceDetailsSchema, subject.details), controlId: target(subject) })),

    EVIDENCE_ARCHIVE: {
        isUnpacked: true,
        mayStart: assertMayStartImport,
        accepts: isZipFile,
        authorize: async (ctx, subject, surface) => {
            const { controlId } = parsed(EvidenceArchiveDetailsSchema, subject.details);
            await assertMayUploadEvidence(ctx, { controlId }, surface);
            await runInTenantContext(ctx, (db) => assertEvidenceUploadTargets(db, ctx, { controlId }));
        },
        // The record is the import, which removes the archive when it ends.
        record: async (db, ctx, subject, stored) => {
            const { id } = await recordEvidenceArchiveInTx(db, ctx, { ...stored, mimeType: 'application/zip' }, parsed(EvidenceArchiveDetailsSchema, subject.details));
            return { recordId: id, kind: 'CREATED', bytesRedundant: false };
        },
        after: ({ tenantId }, _subject, { recordId }) => askToImport({ id: recordId, tenantId, importKind: 'EVIDENCE', targetId: null }),
    },

    EVIDENCE_REPLACEMENT: {
        accepts: (file) => isAllowedMime(file.type),
        authorize: async (ctx, subject, surface) => {
            await assertMayUploadEvidence(ctx, {}, surface);
            await runInTenantContext(ctx, (db) => readReplaceableEvidence(db, ctx, target(subject)));
        },
        record: async (db, ctx, subject, stored) => {
            const evidenceId = target(subject);
            await recordEvidenceReplacementInTx(db, ctx, evidenceId, stored);
            return { recordId: evidenceId, kind: 'REPLACED', bytesRedundant: false };
        },
        after: async (ctx, _subject, { recordId }) => {
            const row = await runInTenantContext(ctx, (db) => db.evidence.findFirst({
                where: { id: recordId, tenantId: ctx.tenantId },
                select: { fileRecord: { select: { id: true, previousFileRecordId: true } } },
            }));
            if (row?.fileRecord) await afterEvidenceFileReplaced(ctx, row.fileRecord);
        },
    },

    NIS2_EXTERNAL_FILE: {
        // An archive has a purpose of its own.
        accepts: (file) => isAllowedMime(file.type) && EXTERNAL_ASSESSMENT_MIME_TYPES.has(file.type) && !isZipUpload(file),
        authorize: mayAddToAssessment,
        record: async (db, ctx, subject, stored) => {
            const file = await recordStoredFileInTx(db, ctx, stored);
            const taken = await recordNis2ExternalFileInTx(db, ctx, target(subject), file, displayName({ name: stored.originalName }));
            if (taken.kind === 'refused') {
                throw taken.code === 'ASSESSMENT_FULL'
                    ? uploadRefusal('ASSESSMENT_FULL')
                    // The record it would share was deleted meanwhile: a new try stores its own.
                    : new Error('nis2-external: the stored record is being deleted');
            }
            return { recordId: taken.id, kind: taken.kind === 'added' ? 'CREATED' : 'DUPLICATE', bytesRedundant: file.deduplicated };
        },
        after: async (ctx, _subject, { recordId, kind }) => {
            if (kind === 'CREATED') await enqueueNis2ExternalExtraction(ctx, recordId);
        },
    },
    NIS2_EXTERNAL_ARCHIVE: {
        isUnpacked: true,
        mayStart: assertMayAddNis2ExternalArchive,
        accepts: isZipFile,
        authorize: mayAddToAssessment,
        record: async (db, ctx, subject, stored) => {
            const file = await recordStoredFileInTx(db, ctx, { ...stored, mimeType: 'application/zip' });
            const taken = await recordNis2ExternalArchiveInTx(db, ctx, target(subject), file, displayName({ name: stored.originalName }));
            // The record it would share was deleted meanwhile: a new try stores its own.
            if (taken.kind === 'refused') throw new Error('nis2-external: the stored record is being deleted');
            return { recordId: taken.id, kind: taken.kind === 'staged' ? 'CREATED' : 'DUPLICATE', bytesRedundant: file.deduplicated };
        },
        after: async (ctx, _subject, { recordId, kind }) => {
            if (kind === 'CREATED') await enqueueNis2ExternalUnpack(ctx, recordId);
        },
    },
};
