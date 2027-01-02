import { NextRequest } from 'next/server';

import { SetCompanyPaperStandingSchema } from '@/app-layer/schemas/company-papers.schemas';
import { setCompanyPaperStanding } from '@/app-layer/usecases/company-papers';
import { jsonResponse } from '@/lib/api-response';
import { companyPaper } from '@/lib/company-papers/catalogue';
import { withApiErrorHandling } from '@/lib/errors/api';
import { notFound } from '@/lib/errors/types';
import { requirePermission } from '@/lib/security/permission-middleware';
import { parseJsonBody } from '@/lib/validation/route';

/** Record that a paper does not apply to this company, and until when, or that it does. */
export const PUT = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; paperKey: string }>('tasks.edit', async (req: NextRequest, { params }, ctx) => {
        const paper = companyPaper(params.paperKey);
        if (!paper) throw notFound('Company paper not found');
        const body = await parseJsonBody(req, SetCompanyPaperStandingSchema);
        await setCompanyPaperStanding(ctx, paper.key, body);
        return jsonResponse({ ok: true });
    }),
);
