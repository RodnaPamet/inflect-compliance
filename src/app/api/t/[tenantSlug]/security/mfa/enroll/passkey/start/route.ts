import { NextRequest } from 'next/server';
import { getTenantCtx } from '@/app-layer/context';
import { startPasskeyEnrollment } from '@/app-layer/usecases/passkeys';
import { withApiErrorHandling } from '@/lib/errors/api';
import { jsonResponse } from '@/lib/api-response';
import { passkeyHostOf } from '@/lib/auth/passkey-host';
import { brandForRequest } from '@/lib/edition/request-brand';
import { currentSessionIdOf } from '@/lib/security/session-tracker';

/**
 * POST /api/t/[tenantSlug]/security/mfa/enroll/passkey/start
 *
 * What the caller's browser needs to make a passkey for this workspace: the
 * WebAuthn creation options, with a challenge good for five minutes and one
 * answer. Only for oneself, and not before giving a second factor one already
 * has here (`assertMayAddSecondFactor`).
 */
export const POST = withApiErrorHandling(async (
    req: NextRequest,
    { params: paramsPromise }: { params: Promise<{ tenantSlug: string }> },
) => {
    const ctx = await getTenantCtx(await paramsPromise, req);
    const options = await startPasskeyEnrollment(ctx, {
        host: passkeyHostOf(req.headers),
        sessionId: await currentSessionIdOf(req),
        productName: brandForRequest(req.headers).name,
    });
    return jsonResponse({ options });
});
