import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { parseJsonBody } from '@/lib/validation/route';
import { addCrmPrivateNote, listCrmPrivateNotes } from '@/app-layer/usecases/crm/private-notes';
import { CrmPrivateNoteCreateBody, CrmPrivateNoteListQuery } from '@/app-layer/schemas/crm/task.schemas';

/**
 * The caller's OWN private notes on an account (or one of its deals), and a
 * new one. Nobody else's note is ever listed, the workspace owner included,
 * and a note is never on the account's timeline.
 */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, accountId: string }>('crm.view', async (req: NextRequest, { params }, ctx) => {
        const query = CrmPrivateNoteListQuery.parse(Object.fromEntries(req.nextUrl.searchParams.entries()));
        return jsonResponse(await listCrmPrivateNotes(ctx, { ...query, accountId: params.accountId }));
    }),
);

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, accountId: string }>('crm.accounts_manage', async (req: NextRequest, { params }, ctx) => {
        const body = await parseJsonBody(req, CrmPrivateNoteCreateBody);
        return jsonResponse(await addCrmPrivateNote(ctx, { ...body, accountId: params.accountId }), { status: 201 });
    }),
);
