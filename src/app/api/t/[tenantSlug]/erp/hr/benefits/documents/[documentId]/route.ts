import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { payResponse } from '@/lib/erp/pay-response';
import { changeBenefitDocument, readBenefitDocument } from '@/app-layer/usecases/erp/hr/benefits/documents';
import { BenefitDocumentChangeBody } from '@/app-layer/schemas/erp/benefits.schemas';

type Params = { tenantSlug: string; documentId: string };

/** One paper, what it still needs and its certificates; the read goes on record (P24.2). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_hr.view', async (_req: NextRequest, { params }, ctx) => {
        const { documentId } = await params;
        return payResponse(await readBenefitDocument(ctx, documentId));
    }),
);

/** Correct what was typed, link the absence or state the insured service (P24.2). */
export const PATCH = withApiErrorHandling(
    requirePermission<Params>('erp_hr.manage', async (req: NextRequest, { params }, ctx) => {
        const { documentId } = await params;
        return payResponse(await changeBenefitDocument(ctx, documentId, BenefitDocumentChangeBody.parse(await req.json())));
    }),
);
