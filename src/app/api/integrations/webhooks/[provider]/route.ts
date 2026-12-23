/**
 * POST /api/integrations/webhooks/[provider]
 *
 * Generic webhook receiver for the integration framework.
 * Routes incoming webhooks to the correct provider handler.
 *
 * Security:
 *   - Per-address budget (429), then the body is read under a cap (413)
 *   - Reads raw body for signature verification (not parsed JSON)
 *   - Resolves tenant from IntegrationConnection (never from caller)
 *   - Validates signature before anything of the delivery is stored
 *   - Returns 200 for valid events (even if processing fails) to prevent retries
 *   - Never exposes internal errors in responses
 *
 * Flow:
 *   1. Extract provider from URL params
 *   2. Charge the per-address budget, read the capped body and the headers
 *   3. Verify the signature with each connection's webhook secret, which
 *      resolves IntegrationConnection → tenant
 *   4. Persist the event as IntegrationWebhookEvent (status: received)
 *   5. Dispatch to provider-specific handler
 *   6. Update event status (processed/ignored/error)
 */
import { NextRequest, NextResponse } from 'next/server';
import { processIncomingWebhook } from '@/app-layer/usecases/webhook-processor';
import { logger } from '@/lib/observability/logger';
import { admitWebhook } from '@/lib/security/webhook-admission';
import { jsonResponse } from '@/lib/api-response';

interface RouteParams {
    params: Promise<{ provider: string }>;
}

export async function POST(req: NextRequest, props: RouteParams): Promise<NextResponse> {
    const params = await props.params;
    const { provider } = params;

    if (!provider || typeof provider !== 'string') {
        return jsonResponse({ error: 'Missing provider' }, { status: 400 });
    }

    try {
        // The raw body, never parsed here — needed for signature verification
        const admission = await admitWebhook(req, 'integration-webhook');
        if (!admission.ok) return admission.response;
        const { rawBody } = admission;

        // Collect relevant headers (lowercase keys)
        const headers: Record<string, string> = {};
        req.headers.forEach((value, key) => {
            headers[key.toLowerCase()] = value;
        });

        // Dispatch to processing usecase
        const result = await processIncomingWebhook({
            provider,
            rawBody,
            headers,
        });

        // Always return 200 for valid requests (prevent webhook retries on processing errors)
        // Only return 4xx for auth/validation failures
        if (result.status === 'auth_failed') {
            return jsonResponse(
                { error: 'Webhook authentication failed' },
                { status: 401 }
            );
        }

        if (result.status === 'invalid_provider') {
            return jsonResponse(
                { error: 'Unknown integration provider' },
                { status: 404 }
            );
        }

        return jsonResponse({
            received: true,
            eventId: result.eventId,
            status: result.status,
        });
    } catch (err) {
        // Never expose internal errors
        logger.error('Webhook route: unexpected error', {
            component: 'integrations',
            provider,
            err: err instanceof Error ? err : new Error(String(err)),
        });
        return jsonResponse(
            { error: 'Internal server error' },
            { status: 500 }
        );
    }
}
