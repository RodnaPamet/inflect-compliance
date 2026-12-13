import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { suggestCrmLeadMatches } from '@/app-layer/usecases/crm/leads';

/**
 * What a lead might already be: accounts carrying its company number verified
 * first, then names that look alike and shared contact points, offered as
 * suggestions for a person to judge. Never a record the caller cannot see.
 */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, leadId: string }>('crm.view', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await suggestCrmLeadMatches(ctx, params.leadId));
    }),
);
