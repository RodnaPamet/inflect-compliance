import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { getCrmCampaignDeliveryReport } from '@/app-layer/usecases/crm/campaign-outcomes';

/**
 * A frozen campaign's delivery report (P09.3a): every recipient of the frozen
 * audience counted into one bucket (excluded, queued, sending, awaiting a
 * result, delivered, failed, not sent), the events the sink reported, and
 * whether the buckets add up to the frozen audience. Aggregates only: no
 * person's outcome is read out. A marketer or an approver reads it; the
 * route admits every CRM reader.
 */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, campaignId: string }>('crm.view', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await getCrmCampaignDeliveryReport(ctx, params.campaignId));
    }),
);
