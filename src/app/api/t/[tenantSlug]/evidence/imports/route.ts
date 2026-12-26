/**
 * /api/t/[tenantSlug]/evidence/imports — Epic 43.3
 *
 * POST takes a ZIP small enough for one request and queues its import: the
 * worker unpacks it into evidence, a file at a time. A larger one is sent in
 * pieces instead (`/uploads`, purpose EVIDENCE_ARCHIVE). GET lists the person's
 * own imports that are not over and the ones that ended lately, so a page that
 * was closed finds them again.
 *
 * The worker reads the person's permission again when it runs and while it
 * goes. A request made with an API key is run as that key AND its person (#4369).
 */
import { NextRequest } from 'next/server';

import { getTenantCtx } from '@/app-layer/context';
import { EvidenceArchiveDetailsSchema } from '@/app-layer/schemas/stored-upload.schemas';
import { listEvidenceImports, startEvidenceImport } from '@/app-layer/usecases/evidence-bulk-import';
import { assertMayUploadEvidence } from '@/app-layer/usecases/evidence';
import { withApiErrorHandling } from '@/lib/errors/api';
import { jsonResponse } from '@/lib/api-response';
import { readUploadForm } from '@/lib/http/read-upload-form';
import { MAX_UPLOAD_FILE_BYTES } from '@/lib/upload-size';

type Params = { params: Promise<{ tenantSlug: string }> };

const ALLOWED_ARCHIVE_MIMES = new Set([
    'application/zip',
    'application/x-zip-compressed',
    'application/octet-stream', // some browsers flag .zip this way
]);

const OPTIONS = ['controlId', 'category', 'folder', 'retentionUntil'] as const;

export const GET = withApiErrorHandling(async (req: NextRequest, { params }: Params) => {
    const ctx = await getTenantCtx(await params, req);
    return jsonResponse({ imports: await listEvidenceImports(ctx) });
});

export const POST = withApiErrorHandling(async (req: NextRequest, { params }: Params) => {
    const ctx = await getTenantCtx(await params, req);
    // Before the archive is read.
    await assertMayUploadEvidence(ctx, {});

    const formData = await readUploadForm(req);
    const options = EvidenceArchiveDetailsSchema.parse(Object.fromEntries(
        OPTIONS.map((name) => [name, formData.get(name)] as const).filter(([, value]) => typeof value === 'string' && value !== ''),
    ));

    const file = formData.get('file');
    if (!(file instanceof File)) return jsonResponse({ error: 'Missing or invalid file in form data' }, { status: 400 });
    if (file.size === 0) return jsonResponse({ error: 'Archive is empty' }, { status: 400 });
    if (file.size > MAX_UPLOAD_FILE_BYTES) {
        return jsonResponse({ error: `Archive exceeds the ${MAX_UPLOAD_FILE_BYTES / 1024 / 1024} MB cap` }, { status: 413 });
    }
    if (!file.name.toLowerCase().endsWith('.zip')) return jsonResponse({ error: 'Only .zip archives are accepted' }, { status: 415 });
    if (file.type && !ALLOWED_ARCHIVE_MIMES.has(file.type.toLowerCase())) {
        return jsonResponse({ error: `Archive MIME "${file.type}" is not accepted` }, { status: 415 });
    }

    const { import: started, sizeBytes } = await startEvidenceImport(ctx, file, options);
    return jsonResponse({ ...started, sizeBytes, status: 'queued' }, { status: 202 });
});
