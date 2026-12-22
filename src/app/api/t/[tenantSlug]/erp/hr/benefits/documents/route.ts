import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { payResponse } from '@/lib/erp/pay-response';
import { listBenefitDocuments, recordBenefitDocument } from '@/app-layer/usecases/erp/hr/benefits/documents';
import { BenefitDocumentBody, BenefitDocumentListQuery } from '@/app-layer/schemas/erp/benefits.schemas';

type Params = { tenantSlug: string };

/** Sick notes and benefit applications with their due days and steps, never what they say (P24.2). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_hr.view', async (req: NextRequest, _c, ctx) => {
        return payResponse(await listBenefitDocuments(ctx, BenefitDocumentListQuery.parse(Object.fromEntries(req.nextUrl.searchParams))));
    }),
);

/** Record a paper the employer was handed; the same command replays (P24.2). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_hr.manage', async (req: NextRequest, _c, ctx) => {
        const { commandId, ...input } = BenefitDocumentBody.parse(await req.json());
        const row = await recordBenefitDocument(ctx, { ...input, commandId: commandId ?? req.headers.get('idempotency-key') ?? '' });
        return payResponse(row, row.replayed ? 200 : 201);
    }),
);
