/**
 * The assessor's review of one drafted verdict (#6289).
 *
 * PUT: accept the draft, or override it with another verdict and a note.
 * `admin.manage`; the usecase asks the Admin tier again (owner decision,
 * 2026-12-10: administrators review).
 */
import { NextRequest } from 'next/server';
import { z } from 'zod';
import { reviewNis2ExternalVerdict, REVIEWABLE_VERDICTS, REVIEW_NOTE_MAX } from '@/app-layer/usecases/nis2-external-review';
import { requirePermission } from '@/lib/security/permission-middleware';
import { withApiErrorHandling } from '@/lib/errors/api';
import { jsonResponse } from '@/lib/api-response';

const ReviewBody = z.discriminatedUnion('decision', [
    z.object({ decision: z.literal('ACCEPT'), note: z.string().max(REVIEW_NOTE_MAX).nullish() }).strict(),
    z
        .object({
            decision: z.literal('OVERRIDE'),
            verdict: z.enum(REVIEWABLE_VERDICTS),
            note: z.string().min(1).max(REVIEW_NOTE_MAX),
        })
        .strict(),
]);

export const PUT = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; assessmentId: string; questionId: string }>(
        'admin.manage',
        async (req: NextRequest, { params }, ctx) => {
            const body = ReviewBody.parse(await req.json().catch(() => ({})));
            return jsonResponse(await reviewNis2ExternalVerdict(ctx, params.assessmentId, params.questionId, body));
        },
    ),
);
