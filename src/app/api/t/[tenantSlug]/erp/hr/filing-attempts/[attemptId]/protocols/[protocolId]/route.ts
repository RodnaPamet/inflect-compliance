import { NextRequest, NextResponse } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { contentDispositionHeader } from '@/lib/http/content-disposition';
import { readProtocol } from '@/app-layer/usecases/erp/hr/declarations/outcomes';

type Params = { tenantSlug: string; attemptId: string; protocolId: string };

/** Download a kept protocol, never shown in the page; the read goes on record (P24). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_hr.view', async (_req: NextRequest, { params }, ctx) => {
        const { attemptId, protocolId } = await params;
        const { bytes, filename } = await readProtocol(ctx, attemptId, protocolId);
        return new NextResponse(new Uint8Array(bytes), {
            headers: {
                'Content-Type': 'application/octet-stream', 'Content-Disposition': contentDispositionHeader(filename), 'Cache-Control': 'private, no-store',
                'X-Content-Type-Options': 'nosniff',
            },
        });
    }),
);
