import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { readErpStatementCatalogue } from '@/app-layer/usecases/erp/statements/mappings';

type Params = { tenantSlug: string; bookId: string };

/** The statement lines with their labels in both languages (P18.3). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (_req: NextRequest, { params }, ctx) => {
        const { bookId } = await params;
        return jsonResponse(await readErpStatementCatalogue(ctx, bookId));
    }),
);
