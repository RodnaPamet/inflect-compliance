/**
 * POST /api/auth/passkey-phone/answer   body: { token, response }
 *
 * Checks the passkey the phone made or used for a QR code (`passkey-phone.ts`)
 * and answers the number to type on the computer. Nothing counts until it is
 * typed there. The secret from the code is the credential, as for `open`.
 */
import { withApiErrorHandling } from '@/lib/errors/api';
import { withValidatedBody } from '@/lib/validation/route';
import { jsonResponse } from '@/lib/api-response';
import { AnswerPhonePasskeyInput } from '@/app-layer/schemas/mfa.schemas';
import { answerPhoneLink } from '@/app-layer/usecases/passkey-phone';
import { passkeyHostOf } from '@/lib/auth/passkey-host';

export const POST = withApiErrorHandling(
    withValidatedBody(AnswerPhonePasskeyInput, async (req, _ctx, body) => {
        const number = await answerPhoneLink({
            token: body.token,
            host: passkeyHostOf(req.headers),
            response: body.response,
        });
        return jsonResponse({ number });
    }),
);
