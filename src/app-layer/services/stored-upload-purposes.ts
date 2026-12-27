/**
 * What a file sent in pieces may be for, and the rules of each purpose.
 *
 * Each purpose names an upload the product already has. Its `authorize` makes
 * that upload's own permission and target checks, its `record` runs that
 * upload's own recording function, and `after` does what follows its commit, so
 * a large file is held to exactly what a small one is.
 *
 * The staff's are here. A Client's file on an evidence request and the firm's
 * template file on one are beside the ordinary uploads they follow
 * (`CLIENT_UPLOADS`, `REQUEST_TEMPLATE_UPLOADS`), each with a door of its own.
 *
 * A new purpose is an entry in its door (`UploadDoor`, `stored-upload-rules`)
 * and its name in `STORED_UPLOAD_PURPOSES` and in the CHECK
 * `StoredUpload_purpose_known`.
 *
 * @module app-layer/services/stored-upload-purposes
 */
import { runInTenantContext } from '@/lib/db-context';
import { isAllowedMime } from '@/lib/storage';
import { assertPermission } from '@/lib/security/assert-permission';
import type { StoredUploadPurpose } from '@/lib/upload/stored-upload';
import { ControlEvidenceDetailsSchema, EvidenceFileDetailsSchema } from '../schemas/stored-upload.schemas';
import {
    assertEvidenceUploadTargets,
    assertMayUploadEvidence,
    readReplaceableEvidence,
    recordEvidenceFileInTx,
    recordEvidenceReplacementInTx,
    type EvidenceUploadMetadata,
} from '../usecases/evidence';
import {
    assertMayAddNis2ExternalFile,
    displayName,
    enqueueNis2ExternalExtraction,
    EXTERNAL_ASSESSMENT_MIME_TYPES,
    isZipUpload,
    recordNis2ExternalFileInTx,
} from '../usecases/nis2-external-assessment';
import { assertCanRead } from '../policies/common';
import { CLIENT_UPLOADS } from '../usecases/client-evidence-requests';
import { REQUEST_TEMPLATE_UPLOADS } from '../usecases/evidence-request-templates';
import { afterEvidenceFileRecorded, afterEvidenceFileReplaced } from './evidence-file-recorded';
import { recordStoredFileInTx } from './stored-upload';
import { uploadRefusal } from './stored-upload-failure';
import { detailsOf, targetOf, type UploadDoor, type UploadPurposeRules, type UploadSubject } from './stored-upload-rules';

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
            const row = await runInTenantContext(ctx, (db) => db.evidence.findFirst({
                where: { id: recordId, tenantId: ctx.tenantId },
                select: { fileRecordId: true },
            }));
            if (row?.fileRecordId) await afterEvidenceFileRecorded(ctx, row.fileRecordId, Boolean(controlId || controlIds?.length));
        },
    };
}

/** What the staff pages send, each held to its own page's permission. */
const STAFF_PURPOSES = {
    EVIDENCE_FILE: evidencePurpose((subject) => detailsOf(EvidenceFileDetailsSchema, subject)),
    CONTROL_EVIDENCE: evidencePurpose((subject) => ({ ...detailsOf(ControlEvidenceDetailsSchema, subject), controlId: targetOf(subject) })),

    EVIDENCE_REPLACEMENT: {
        accepts: (file) => isAllowedMime(file.type),
        authorize: async (ctx, subject, surface) => {
            await assertMayUploadEvidence(ctx, {}, surface);
            await runInTenantContext(ctx, (db) => readReplaceableEvidence(db, ctx, targetOf(subject)));
        },
        record: async (db, ctx, subject, stored) => {
            const evidenceId = targetOf(subject);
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
        // An archive is unpacked in memory, so it keeps the upload of its own.
        accepts: (file) => isAllowedMime(file.type) && EXTERNAL_ASSESSMENT_MIME_TYPES.has(file.type) && !isZipUpload(file),
        authorize: async (ctx, subject, surface) => {
            // The key the assessment's upload route takes, denial row included.
            await assertPermission(ctx, 'admin.manage', surface);
            await assertMayAddNis2ExternalFile(ctx, targetOf(subject));
        },
        record: async (db, ctx, subject, stored) => {
            const file = await recordStoredFileInTx(db, ctx, stored);
            const taken = await recordNis2ExternalFileInTx(db, ctx, targetOf(subject), file, displayName({ name: stored.originalName }));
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
} satisfies UploadDoor['purposes'];

/** The staff routes, `/api/t/:slug/uploads`. */
export const STAFF_UPLOADS: UploadDoor = {
    purposes: STAFF_PURPOSES,
    assertMayEnter: assertCanRead,
    partPath: (ctx, uploadId, partNumber) => `/api/t/${ctx.tenantSlug}/uploads/${uploadId}/parts/${partNumber}`,
};

/** Every purpose, for the finishing job. A route reads its own door's. */
export const UPLOAD_PURPOSES: Readonly<Record<StoredUploadPurpose, UploadPurposeRules>> = {
    ...STAFF_PURPOSES,
    ...CLIENT_UPLOADS.purposes,
    ...REQUEST_TEMPLATE_UPLOADS.purposes,
};
