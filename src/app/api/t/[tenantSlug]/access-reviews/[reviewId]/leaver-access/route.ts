/**
 * GET /api/t/[tenantSlug]/access-reviews/[reviewId]/leaver-access
 *
 * What stops, and what goes on, when this campaign closes and the people it
 * revokes leave: asked by the dialog that closes it.
 */
import { previewAccessReviewClose } from '@/app-layer/usecases/leaver-access-views';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; reviewId: string }>('access_reviews.close', async (_req, { params }, ctx) =>
        jsonResponse(await previewAccessReviewClose(ctx, params.reviewId)),
    ),
);
