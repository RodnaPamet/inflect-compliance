/**
 * POST /api/auth/passkey-phone/open   body: { token }
 *
 * The phone's side of a passkey by QR code (`passkey-phone.ts`): whose link it
 * is, and what the phone's browser needs to make or use the passkey. Nobody is
 * signed in on the phone; the secret from the code is the credential. A link
 * that is unknown, expired or answered gets one and the same answer.
 */
import { withApiErrorHandling } from '@/lib/errors/api';
import { withValidatedBody } from '@/lib/validation/route';
import { jsonResponse } from '@/lib/api-response';
import { OpenPhonePasskeyInput } from '@/app-layer/schemas/mfa.schemas';
import { openPhoneLink } from '@/app-layer/usecases/passkey-phone';
import { passkeyHostOf } from '@/lib/auth/passkey-host';
import { brandForRequest } from '@/lib/edition/request-brand';

export const POST = withApiErrorHandling(
    withValidatedBody(OpenPhonePasskeyInput, async (req, _ctx, body) => {
        const link = await openPhoneLink({
            token: body.token,
            host: passkeyHostOf(req.headers),
            productName: brandForRequest(req.headers).name,
        });
        return jsonResponse({ link });
    }),
);
