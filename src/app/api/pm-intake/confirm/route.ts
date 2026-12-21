/**
 * A PM public form's requester confirms their address (Islestone module A9b;
 * Islestone's `POST /api/intake/confirm`, sub-phase 2.6b, same licensor; its
 * owner decisions 89 and 98): the POST behind the emailed link's page, never
 * a GET (mail scanners follow links). Public at the edge
 * (`PUBLIC_API_REGEXES`), so its only method's gate is
 * `admitAddressConfirmation` (a per-IP limit, cross-site refusal, JSON only, a
 * 4 KB capped body); then the usecase. POST only
 * (`tests/guards/pm-public-intake-boundary.test.ts`).
 */
import type { NextRequest } from 'next/server';

import { confirmIntakeRequesterAddress } from '@/app-layer/usecases/pm/intake-public';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { admitAddressConfirmation } from '@/lib/pm/intake/public/http';

export const POST = withApiErrorHandling(
    async (req: NextRequest) => {
        const admitted = await admitAddressConfirmation(req);
        if (admitted.limited) return admitted.limited;
        return jsonResponse(await confirmIntakeRequesterAddress(admitted.input));
    },
    { rateLimit: false },
);
