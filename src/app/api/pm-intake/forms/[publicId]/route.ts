/**
 * The PM module's public intake submit (Islestone module A9b; Islestone's
 * `POST /api/intake/forms/<publicId>`, sub-phase 2.6b, same licensor; its
 * owner decisions 86, 88 and 98; decision 848 here): one request through a
 * form published for anyone with the link. Public at the edge
 * (`PUBLIC_API_REGEXES`), so its only method's gate is
 * `admitPublicIntakeRequest` (per-IP and per-form limits, cross-site refusal,
 * JSON only, a 64 KB capped body); then the usecase asks the signed token,
 * proof-of-work, trap, schema and daily caps. POST only: the edge opens a
 * path, not a method, so no other method may be exported
 * (`tests/guards/pm-public-intake-boundary.test.ts`).
 *
 * The wrapper's default mutation limit is off: the gate charges its own
 * per-form budgets, and a shared anonymous IP bucket would let one form's
 * traffic spend another's.
 */
import type { NextRequest } from 'next/server';

import { submitPublicIntakeRequest } from '@/app-layer/usecases/pm/intake-public';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { admitPublicIntakeRequest } from '@/lib/pm/intake/public/http';

export const POST = withApiErrorHandling(
    async (req: NextRequest, { params }: { params: Promise<{ publicId: string }> }) => {
        const { publicId } = await params;
        const admitted = await admitPublicIntakeRequest(req, publicId);
        if (admitted.limited) return admitted.limited;
        return jsonResponse(await submitPublicIntakeRequest(publicId, admitted.input), { status: 201 });
    },
    { rateLimit: false },
);
