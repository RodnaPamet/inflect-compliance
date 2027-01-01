import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { previewErpDueReminders, sendErpDueReminders } from '@/app-layer/usecases/erp/due-reminders';
import { ErpDueRemindersQuery, ErpSendRemindersBody } from '@/app-layer/schemas/erp/open-items.schemas';

type Params = { tenantSlug: string; bookId: string };

/** The reminders due on a day, each exactly as it would be sent (P31). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (req: NextRequest, { params }, ctx) => {
        const { bookId } = await params;
        const input = ErpDueRemindersQuery.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await previewErpDueReminders(ctx, bookId, input));
    }),
);

/** Send the reminders a person read and ticked, to the test sink. */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_manage', async (req: NextRequest, { params }, ctx) => {
        const { bookId } = await params;
        const input = ErpSendRemindersBody.parse(await req.json());
        return jsonResponse(await sendErpDueReminders(ctx, bookId, input));
    }),
);
