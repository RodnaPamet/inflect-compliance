import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { sideDoorTenantWhere } from '@/lib/edition/edition';
import prisma from '@/lib/prisma';
import { enqueue } from '@/app-layer/jobs/queue';
import { edgeLogger } from '@/lib/observability/edge-logger';
import { readCappedBody } from '@/lib/http/read-capped-body';
import {
    WEBHOOK_MAX_BODY_BYTES,
    equalInConstantTime,
    webhookBodyTooLarge,
    webhookRateLimited,
} from '@/lib/security/webhook-admission';

/**
 * SP-4 — Microsoft Graph change-notification receiver for policy sync.
 *
 * Two modes:
 *   1. **Validation handshake** — on subscription creation Graph POSTs with a
 *      `?validationToken=...` query param and expects it echoed back as
 *      `text/plain` within 10s.
 *   2. **Notifications** — `{ value: [{ subscriptionId, clientState, ... }] }`.
 *      We verify `clientState` (`<tenantId>:<policyId>`) against the stored
 *      `policy.spSubscriptionId` (anti-spoof), persist an IntegrationWebhookEvent,
 *      and enqueue one `sharepoint-policy-pull` job per verified policy.
 *
 * Unauthenticated by design (Graph is the caller); trust is established via the
 * opaque `clientState` + the stored subscription id, not a session. So both are
 * read as text or not at all, one request asks for a bounded number of pulls,
 * and one address makes a bounded number of requests, the handshake included.
 */

/** How many policies one request may ask to be pulled. */
const MAX_POLICIES_PER_REQUEST = 100;

const NotificationBatchSchema = z.object({ value: z.array(z.unknown()).default([]) });

/** The two members we read. Graph sends more, and may add to them. */
const NotificationSchema = z.object({
    subscriptionId: z.string().min(1).max(200),
    clientState: z.string().max(255).regex(/^[^:]+:[^:]+$/),
});
type Notification = z.infer<typeof NotificationSchema>;

export async function POST(req: NextRequest): Promise<NextResponse> {
    const limited = webhookRateLimited(req, 'sharepoint-webhook');
    if (limited) return limited;

    // 1. Subscription validation handshake.
    const validationToken = req.nextUrl.searchParams.get('validationToken');
    if (validationToken) {
        return new NextResponse(validationToken, {
            status: 200,
            headers: { 'Content-Type': 'text/plain' },
        });
    }

    // 2. Real notifications.
    const read = await readCappedBody(req, WEBHOOK_MAX_BODY_BYTES);
    if (!read.ok) return webhookBodyTooLarge();
    let batch: z.infer<typeof NotificationBatchSchema>;
    try {
        batch = NotificationBatchSchema.parse(JSON.parse(read.body));
    } catch {
        return NextResponse.json({ error: 'invalid body' }, { status: 400 });
    }

    // Several changes to one file are one pull, so repeats go before the bound.
    const notes = new Map<string, Notification>();
    let malformed = 0;
    for (const item of batch.value) {
        const note = NotificationSchema.safeParse(item);
        if (note.success) notes.set(JSON.stringify([note.data.clientState, note.data.subscriptionId]), note.data);
        else malformed += 1;
    }
    const considered = [...notes.values()].slice(0, MAX_POLICIES_PER_REQUEST).map((note) => {
        const [tenantId, policyId] = note.clientState.split(':');
        return { tenantId, policyId, subscriptionId: note.subscriptionId };
    });
    if (malformed > 0 || notes.size > considered.length) {
        edgeLogger.warn('SharePoint webhook: dropped notifications', {
            component: 'sharepoint',
            malformed,
            overBound: notes.size - considered.length,
        });
    }
    if (considered.length === 0) return NextResponse.json({ received: true });

    const policies = await prisma.policy.findMany({
        // Infleqt Audit has no policies or integrations (0H): a policy in an
        // audit-edition workspace reads as unverified.
        where: {
            id: { in: considered.map((note) => note.policyId) },
            spSubscriptionId: { not: null },
            tenant: sideDoorTenantWhere('integration-inbound'),
        },
        select: { id: true, tenantId: true, spSubscriptionId: true },
        take: MAX_POLICIES_PER_REQUEST,
    });
    const policyById = new Map(policies.map((policy) => [policy.id, policy]));

    for (const { tenantId, policyId, subscriptionId } of considered) {
        // Anti-spoof: the clientState must name a policy whose stored
        // subscription id is the notification's own.
        const policy = policyById.get(policyId);
        if (
            !policy?.spSubscriptionId ||
            policy.tenantId !== tenantId ||
            !equalInConstantTime(policy.spSubscriptionId, subscriptionId)
        ) {
            edgeLogger.warn('SharePoint webhook: unverified notification', { component: 'sharepoint' });
            continue;
        }

        try {
            await prisma.integrationWebhookEvent.create({
                data: {
                    tenantId,
                    provider: 'sharepoint',
                    eventType: 'policy.updated',
                    payloadJson: { policyId, subscriptionId },
                    status: 'received',
                },
            });
            await enqueue('sharepoint-policy-pull', { tenantId, policyId });
        } catch (err) {
            edgeLogger.error('SharePoint webhook: enqueue failed', {
                component: 'sharepoint',
                error: err instanceof Error ? err.message : String(err),
            });
        }
    }

    // Always 200 so Graph doesn't retry on our processing errors.
    return NextResponse.json({ received: true });
}
