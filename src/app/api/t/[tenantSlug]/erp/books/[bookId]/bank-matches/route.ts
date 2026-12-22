import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { listErpBankMatches, proposeErpBankMatch } from '@/app-layer/usecases/erp/bank-matches';
import { ErpBankMatchBody, ErpBankMatchesQuery } from '@/app-layer/schemas/erp/bank.schemas';

type Params = { tenantSlug: string; bookId: string };

/** A book's bank matches, newest first (P20.2). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp.bank_view', async (req: NextRequest, { params }, ctx) => {
        const { bookId } = await params;
        return jsonResponse(await listErpBankMatches(ctx, bookId, ErpBankMatchesQuery.parse(Object.fromEntries(req.nextUrl.searchParams.entries()))));
    }),
);

/** Propose what bank transactions paid, for another person to approve (P20.2). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp.bank_view', async (req: NextRequest, { params }, ctx) => {
        const { bookId } = await params;
        return jsonResponse(await proposeErpBankMatch(ctx, bookId, ErpBankMatchBody.parse(await req.json())));
    }),
);
