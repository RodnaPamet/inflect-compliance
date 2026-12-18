/**
 * GET /api/org/[orgSlug]/request-fields — an audit firm's three request
 * fields with their lists (Infleqt Audit 4Ug), for anybody who sees the firm.
 */
import { NextRequest, NextResponse } from 'next/server';

import { getOrgCtx } from '@/app-layer/context';
import { getFirmRequestFields } from '@/app-layer/usecases/firm-request-fields';
import { withApiErrorHandling } from '@/lib/errors/api';

interface RouteContext {
    params: Promise<{ orgSlug: string }>;
}

export const GET = withApiErrorHandling(async (req: NextRequest, routeCtx: RouteContext) => {
    const ctx = await getOrgCtx(await routeCtx.params, req);
    return NextResponse.json(await getFirmRequestFields(ctx));
});
