import { NextRequest } from 'next/server';
import { getTenantCtx } from '@/app-layer/context';
import { FinishPhonePasskeyInput } from '@/app-layer/schemas/mfa.schemas';
import { finishPhoneEnrollment } from '@/app-layer/usecases/passkey-phone';
import { withApiErrorHandling } from '@/lib/errors/api';
import { withValidatedBody } from '@/lib/validation/route';
import { jsonResponse } from '@/lib/api-response';
import { passkeyHostOf } from '@/lib/auth/passkey-host';
import { currentSessionIdOf } from '@/lib/security/session-tracker';

/**
 * POST /api/t/[tenantSlug]/security/mfa/enroll/passkey/phone/verify
 *
 * Adds the passkey the caller's phone made, for the number that phone shows. It
 * counts as this session's pass here. Five tries at the number per link, kept
 * on the link itself.
 *
 * Body: { token, number }
 */
export const POST = withApiErrorHandling(withValidatedBody(
    FinishPhonePasskeyInput,
    async (req: NextRequest, { params: paramsPromise }: { params: Promise<{ tenantSlug: string }> }, body) => {
        const ctx = await getTenantCtx(await paramsPromise, req);
        return jsonResponse(
            await finishPhoneEnrollment(ctx, {
                host: passkeyHostOf(req.headers),
                sessionId: await currentSessionIdOf(req),
                ...body,
            }),
        );
    },
));
