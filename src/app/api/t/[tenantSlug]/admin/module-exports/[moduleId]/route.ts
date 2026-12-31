import { Readable } from 'node:stream';

import { NextRequest, NextResponse } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { contentDispositionHeaderWithLetters } from '@/lib/http/content-disposition';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { exportModuleFile, exportModuleRecordsPage, readModuleExportStatus } from '@/app-layer/usecases/module-owner-export';
import type { ModuleExportedBytes } from '@/lib/modules/export-types';

/**
 * A workspace owner's export of a module's records (Inflect Business P12.2a),
 * a Platform route beside the module's own, so it answers while the module's
 * routes are refused: during a lapse, a suspension, and the exit window after
 * the organization's right ends.
 *
 *   GET …/admin/module-exports/:moduleId                 whether an export is open, and its kinds
 *   GET …/admin/module-exports/:moduleId?kind=…&cursor=… one page of one kind
 *   GET …/admin/module-exports/:moduleId?file=…          the bytes of one file the export names
 *
 * `admin.tenant_lifecycle` (the workspace's owner); the usecase refuses an
 * API key, an agent and a job, and asks the commercial term again on every
 * page and for every file.
 */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; moduleId: string }>(
        'admin.tenant_lifecycle',
        async (req: NextRequest, { params }, ctx) => {
            const asked = req.nextUrl.searchParams;
            const file = asked.get('file');
            if (file !== null) return fileAnswer(await exportModuleFile(ctx, params.moduleId, file));
            const kind = asked.get('kind');
            if (kind === null) return jsonResponse(await readModuleExportStatus(ctx, params.moduleId));
            return jsonResponse(await exportModuleRecordsPage(ctx, params.moduleId, kind, asked.get('cursor')));
        },
    ),
);

/** A download, never a page: the store's own link, or the bytes with headers under which a browser runs nothing. */
function fileAnswer(file: ModuleExportedBytes): Response {
    if (file.kind === 'link') {
        return new NextResponse(null, {
            status: 302,
            headers: { Location: file.url, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' },
        });
    }
    return new Response(Readable.toWeb(file.body) as ReadableStream<Uint8Array>, {
        headers: {
            'Content-Type': 'application/octet-stream',
            'Content-Disposition': contentDispositionHeaderWithLetters(file.fileName, 'attachment'),
            'Content-Security-Policy': "default-src 'none'; sandbox",
            'Cross-Origin-Resource-Policy': 'same-origin',
            'X-Content-Type-Options': 'nosniff',
            'Cache-Control': 'private, no-store',
            ...(file.byteCount !== null && { 'Content-Length': String(file.byteCount) }),
        },
    });
}
