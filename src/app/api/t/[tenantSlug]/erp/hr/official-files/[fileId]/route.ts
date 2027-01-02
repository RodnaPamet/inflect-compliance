import { NextRequest, NextResponse } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { contentDispositionHeader } from '@/lib/http/content-disposition';
import { downloadOfficialFile } from '@/app-layer/usecases/erp/hr/official-files';

type Params = { tenantSlug: string; fileId: string };

/** The kept bytes of an official file, as they were written (P32). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_hr.view', async (_req: NextRequest, { params }, ctx) => {
        const { fileId } = await params;
        const { name, bytes } = await downloadOfficialFile(ctx, fileId);
        return new NextResponse(new Uint8Array(bytes), {
            headers: { 'Content-Type': 'application/octet-stream', 'Content-Disposition': contentDispositionHeader(name), 'Cache-Control': 'private, no-store' },
        });
    }),
);
