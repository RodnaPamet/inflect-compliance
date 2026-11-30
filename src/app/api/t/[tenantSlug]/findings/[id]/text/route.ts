import { NextRequest } from 'next/server';
import { updateFindingText } from '@/app-layer/usecases/finding-review';
import { parseJsonBody } from '@/lib/validation/route';
import { FindingTextSchema } from '@/lib/schemas';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';

/**
 * A finding's text — title, description, type, severity (#6036). The Auditor
 * changes the text of findings it raised through audit fieldwork; a register
 * editor uses `PUT /findings/:id`. Frozen once the finding is prepared.
 */
export const PUT = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; id: string }>('audits.fieldwork', async (req: NextRequest, { params }, ctx) => {
        const { id } = await params;
        const body = await parseJsonBody(req, FindingTextSchema);
        return jsonResponse(await updateFindingText(ctx, id, body));
    }),
);
