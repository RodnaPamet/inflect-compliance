import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { runErpDueReminders } from '@/app-layer/usecases/erp/open-items';
import { ErpDueRemindersBody } from '@/app-layer/schemas/erp/open-items.schemas';

type Params = { tenantSlug: string; bookId: string };

/** Write the reminders due on a day and deliver them to the test sink (P16.3b). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_manage', async (req: NextRequest, { params }, ctx) => {
        const { bookId } = await params;
        const input = ErpDueRemindersBody.parse(await req.json());
        return jsonResponse(await runErpDueReminders(ctx, bookId, input));
    }),
);
