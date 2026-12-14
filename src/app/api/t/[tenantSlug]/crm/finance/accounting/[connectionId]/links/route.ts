import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { parseJsonBody } from '@/lib/validation/route';
import { jsonResponse } from '@/lib/api-response';
import { badRequest } from '@/lib/errors/types';
import { CrmAccountingLinkBody, CrmAccountingLinkListQuery } from '@/app-layer/schemas/crm/accounting.schemas';
import { listCrmAccountingLinks, setCrmAccountingLink } from '@/app-layer/usecases/crm/accounting-links';

/** A connection's customer or item links, newest first (P07.2). */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, connectionId: string }>('crm.finance_review', async (req: NextRequest, { params }, ctx) => {
        const query = CrmAccountingLinkListQuery.parse(Object.fromEntries(req.nextUrl.searchParams.entries()));
        return jsonResponse(await listCrmAccountingLinks(ctx, params.connectionId, query));
    }),
);

/**
 * Link an account or product to the book's id, replace its link, or remove it
 * (`externalId: null`), naming the effective link it replaces. The book is
 * asked first. 201 `LINKED` / `UNLINKED`; 200 `UNCHANGED` or the same command
 * again; 409 `CRM_ACCOUNTING_LINK_CHANGED` with the current link,
 * `CRM_ACCOUNTING_EXTERNAL_TAKEN`, `CRM_ACCOUNTING_EXTERNAL_UNKNOWN` or
 * `CRM_ACCOUNTING_BOOK_UNANSWERED`.
 */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, connectionId: string }>('crm.finance_review', async (req: NextRequest, { params }, ctx) => {
        const body = await parseJsonBody(req, CrmAccountingLinkBody);
        const commandId = body.commandId ?? req.headers.get('idempotency-key') ?? undefined;
        if (!commandId) {
            throw badRequest('Send a command id with the link, in the body or the Idempotency-Key header.', {
                reason: 'CRM_COMMAND_ID_REQUIRED',
            });
        }
        const result = await setCrmAccountingLink(ctx, params.connectionId, { ...body, commandId });
        return jsonResponse(result, { status: result.replayed || result.outcome === 'UNCHANGED' ? 200 : 201 });
    }),
);
