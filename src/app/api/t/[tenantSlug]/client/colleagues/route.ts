/**
 * GET /api/t/[tenantSlug]/client/colleagues — the company's active people, for
 * a Client manager's "Add colleagues" picker (Infleqt Audit 3c, #6238). A
 * contributor is told it is not found.
 */
import { NextRequest } from 'next/server';
import { getClientCtx } from '@/app-layer/context';
import { listClientColleagues } from '@/app-layer/usecases/client-evidence-requests';
import { withApiErrorHandling } from '@/lib/errors/api';
import { jsonResponse } from '@/lib/api-response';

export const GET = withApiErrorHandling(
    async (req: NextRequest, { params }: { params: Promise<{ tenantSlug: string }> }) => {
        const ctx = await getClientCtx(await params, req);
        return jsonResponse(await listClientColleagues(ctx));
    },
);
