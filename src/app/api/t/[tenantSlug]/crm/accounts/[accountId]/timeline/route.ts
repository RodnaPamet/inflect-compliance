import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { parseJsonBody } from '@/lib/validation/route';
import { addCrmNote, listCrmTimeline } from '@/app-layer/usecases/crm/timeline';
import { CrmNoteBody, CrmTimelineQuery } from '@/app-layer/schemas/crm/seller.schemas';

/**
 * An account's timeline, newest first, and a note kept on it. The timeline is
 * append-only.
 */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, accountId: string }>('crm.view', async (req: NextRequest, { params }, ctx) => {
        return jsonResponse(
            await listCrmTimeline(ctx, { accountId: params.accountId }, CrmTimelineQuery.parse(Object.fromEntries(req.nextUrl.searchParams.entries()))),
        );
    }),
);

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, accountId: string }>('crm.accounts_manage', async (req: NextRequest, { params }, ctx) => {
        const body = await parseJsonBody(req, CrmNoteBody);
        return jsonResponse(await addCrmNote(ctx, { accountId: params.accountId }, body.text), { status: 201 });
    }),
);
