import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { listErpBankFeeds } from '@/app-layer/usecases/erp/bank-feeds';

type Params = { tenantSlug: string; bookId: string };

/** The bank feeds of a book, revoked ones too (P20.1). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp.bank_view', async (_req: NextRequest, { params }, ctx) => {
        const { bookId } = await params;
        return jsonResponse(await listErpBankFeeds(ctx, bookId));
    }),
);
