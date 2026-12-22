/**
 * Resend's inbound email webhook (Islestone module A9c; Islestone's
 * `POST /api/intake/email/resend`, sub-phase 2.6c, same licensor; its owner
 * decisions 98, 120 and 122): an `email.received` event, signed the Svix way.
 * Public at the edge (`PUBLIC_API_REGEXES`), so its only method's gate is
 * `admitResendWebhook` (the deployment's switch, a per-IP bound, a capped
 * body, the signature); then the usecase, which records the delivery and
 * enqueues the fetch. POST only (`tests/guards/pm-public-intake-boundary.test.ts`).
 * The wrapper's mutation limit is off: the gate has its own.
 */
import type { NextRequest } from 'next/server';

import { receiveInboundEmailEvent } from '@/app-layer/usecases/pm/intake-email';
import { withApiErrorHandling } from '@/lib/errors/api';
import { admitResendWebhook, resendWebhookReceived } from '@/lib/pm/intake/email/http';

export const POST = withApiErrorHandling(
    async (req: NextRequest) => {
        const admitted = await admitResendWebhook(req);
        if (admitted.answer) return admitted.answer;
        return resendWebhookReceived(await receiveInboundEmailEvent(admitted.input));
    },
    { rateLimit: false },
);
