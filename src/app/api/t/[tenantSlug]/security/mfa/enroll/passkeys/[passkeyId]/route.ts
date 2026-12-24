import { NextRequest } from 'next/server';
import { getTenantCtx } from '@/app-layer/context';
import { removePasskey } from '@/app-layer/usecases/passkeys';
import { withApiErrorHandling } from '@/lib/errors/api';
import { jsonResponse } from '@/lib/api-response';

/**
 * DELETE /api/t/[tenantSlug]/security/mfa/enroll/passkeys/[passkeyId]
 *
 * Removes one of the caller's OWN passkeys in this workspace; anybody else's
 * is a 404. An admin resets a member through DELETE …/security/mfa/enroll.
 */
export const DELETE = withApiErrorHandling(async (
    req: NextRequest,
    { params: paramsPromise }: { params: Promise<{ tenantSlug: string; passkeyId: string }> },
) => {
    const params = await paramsPromise;
    const ctx = await getTenantCtx(params, req);
    await removePasskey(ctx, params.passkeyId);
    return jsonResponse({ success: true });
});
