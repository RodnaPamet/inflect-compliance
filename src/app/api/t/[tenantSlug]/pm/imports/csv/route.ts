/**
 * A CSV file to a new import: the request's body is the file itself, written once to the
 * staging volume and read by the dry run, never stored, scanned or served. `?name=` is the
 * file's name, `?previousImportId=` the import it imports again. The body must be as long
 * as its `Content-Length`: Next.js hands a route no more than the first 10 MB of a longer
 * one, and half a file must not import as a whole.
 *
 * (Islestone module A39a; Islestone's route of the same path, same licensor.)
 * Under `pm_admin.manage`, a signed-in person's; a 404 while the deployment's
 * `PM_IMPORTS` is closed.
 */
import type { NextRequest } from 'next/server';

import { ImportCsvUploadQuerySchema } from '@/app-layer/schemas/pm/import.schemas';
import { createCsvImport } from '@/app-layer/usecases/pm/work-import';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { badRequest } from '@/lib/errors/types';
import { refuseCrossSite } from '@/lib/pm/files/http';
import { whenPmImportsOpen } from '@/lib/pm/import/http';
import { requirePermission } from '@/lib/security/permission-middleware';

async function* chunksOf(body: ReadableStream<Uint8Array>): AsyncIterable<Uint8Array> {
    const reader = body.getReader();
    try {
        for (;;) {
            const { done, value } = await reader.read();
            if (done) return;
            if (value) yield value;
        }
    } finally {
        reader.releaseLock();
    }
}

export const POST = withApiErrorHandling(
    whenPmImportsOpen(
        requirePermission<{ tenantSlug: string }>('pm_admin.manage', async (req: NextRequest, _args, ctx) => {
            refuseCrossSite(req);
            const query = ImportCsvUploadQuerySchema.parse(Object.fromEntries(req.nextUrl.searchParams));
            const length = req.headers.get('content-length');
            if (!req.body || !length || !/^\d{1,12}$/.test(length)) throw badRequest('Send the file as the request body, with its length.', { reason: 'IMPORT_CSV_FILE_EMPTY' });
            const created = await createCsvImport(ctx, chunksOf(req.body), { fileName: query.name, declaredBytes: Number(length), previousImportId: query.previousImportId ?? null });
            return jsonResponse(created, { status: 201 });
        }),
    ),
);
