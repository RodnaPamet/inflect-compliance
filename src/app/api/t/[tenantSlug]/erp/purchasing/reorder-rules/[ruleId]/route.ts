import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { updateErpReorderRule } from '@/app-layer/usecases/erp/reorder-rules';
import { ErpReorderRuleUpdateBody } from '@/app-layer/schemas/erp/reorder.schemas';

type Params = { tenantSlug: string; ruleId: string };

/** Change a reorder rule, or take it out of use, at the version read (P25.1c). */
export const PATCH = withApiErrorHandling(
    requirePermission<Params>('erp_inventory.purchasing', async (req: NextRequest, { params }, ctx) => {
        const { ruleId } = await params;
        const body = ErpReorderRuleUpdateBody.parse(await req.json());
        return jsonResponse(await updateErpReorderRule(ctx, ruleId, body));
    }),
);
