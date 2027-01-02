/**
 * `/api/t/:slug/admin/dsar-requests/:id/exports/:exportId/download` (F4 step
 * 7): the releaser's single download, when the link cannot be used. It is the
 * export's one delivery: the file is deleted as it is handed over, and the
 * link then opens nothing. A POST, so that nothing fetches it by accident.
 */
import { NextRequest, NextResponse } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { contentDispositionHeader } from '@/lib/http/content-disposition';
import { requirePermission } from '@/lib/security/permission-middleware';
import { downloadPersonExport } from '@/app-layer/usecases/person-export/person-exports';

type Params = { tenantSlug: string; id: string; exportId: string };

export const POST = withApiErrorHandling(
    requirePermission<Params>('admin.compliance_dsar_manage', async (_req: NextRequest, { params }, ctx) => {
        const { exportId } = await params;
        const file = await downloadPersonExport(ctx, exportId);
        return new NextResponse(new Uint8Array(file.bytes), {
            status: 200,
            headers: {
                'Content-Type': 'application/zip',
                'Content-Disposition': contentDispositionHeader(file.fileName, 'attachment'),
                'Content-Length': String(file.bytes.length),
                'Cache-Control': 'private, no-store',
                'X-Content-Type-Options': 'nosniff',
            },
        });
    }),
);
