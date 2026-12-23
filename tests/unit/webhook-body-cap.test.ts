/**
 * A webhook body is read under a cap before its signature can be checked.
 *
 * The sender is anonymous at that point, so the read stops at the cap whatever
 * the sender declares, and nothing of the delivery is looked at.
 */
import { NextRequest } from 'next/server';
import { WEBHOOK_MAX_BODY_BYTES } from '@/lib/security/webhook-admission';

const mockConstructWebhookEvent = jest.fn();
jest.mock('@/lib/stripe', () => ({
    constructWebhookEvent: (...args: unknown[]) => mockConstructWebhookEvent(...args),
    handleWebhookEvent: jest.fn(),
    SubscriptionRefetchError: class SubscriptionRefetchError extends Error {},
}));

import { POST as avWebhook } from '@/app/api/storage/av-webhook/route';
import { POST as stripeWebhook } from '@/app/api/stripe/webhook/route';

const CHUNK = 64 * 1024;
const CHUNKS = (4 * WEBHOOK_MAX_BODY_BYTES) / CHUNK;

/** A chunked body of four times the cap, declaring no length. */
function oversized(path: string, headers: Record<string, string>) {
    let pulled = 0;
    const body = new ReadableStream<Uint8Array>(
        {
            pull(controller) {
                if (pulled >= CHUNKS) return controller.close();
                pulled += 1;
                controller.enqueue(new Uint8Array(CHUNK).fill(97));
            },
        },
        { highWaterMark: 0 },
    );
    const init = { method: 'POST', body, headers, duplex: 'half' };
    return {
        req: new NextRequest(
            `https://ic.example${path}`,
            init as ConstructorParameters<typeof NextRequest>[1],
        ),
        pulled: () => pulled,
    };
}

describe('webhook body cap', () => {
    it.each([
        ['the antivirus webhook', avWebhook, '/api/storage/av-webhook', { 'x-av-signature': 'x' }],
        ['the Stripe webhook', stripeWebhook, '/api/stripe/webhook', { 'stripe-signature': 'x' }],
    ] as const)('%s answers 413 and stops reading', async (_name, POST, path, headers) => {
        const { req, pulled } = oversized(path, headers);
        const res = await POST(req);
        expect(res.status).toBe(413);
        expect(pulled()).toBeLessThan(CHUNKS / 2);
        expect(mockConstructWebhookEvent).not.toHaveBeenCalled();
    });
});
