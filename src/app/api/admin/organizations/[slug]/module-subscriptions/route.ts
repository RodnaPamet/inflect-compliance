/**
 * /api/admin/organizations/:slug/module-subscriptions — an organization's
 * commercial right to each module offer (Inflect Business P12.1a).
 *
 *   GET  the subscriptions, each module's commercial term now, and the event log.
 *   POST one module billing event (a sandbox or operator event; paid checkout
 *        is off until U07 is decided). Its provider and event id make it
 *        idempotent: the same event again answers what it answered first.
 *
 * Platform key only; there is no session or organization-admin path to it.
 * A subscription decides eligibility and nothing else: the module grant and
 * each workspace's own switch still decide whether a workspace holds it.
 */
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { withApiErrorHandling } from '@/lib/errors/api';
import { verifyPlatformApiKey, PlatformAdminError } from '@/lib/auth/platform-admin';
import {
    OPERATOR_BILLING_PROVIDERS,
    getOrganizationModuleSubscriptionsAsPlatform,
    recordModuleBillingEvent,
} from '@/app-layer/usecases/module-subscriptions';
import { MODULE_OFFERS, MODULE_PLAN_BOUNDS } from '@/lib/billing/module-plans';
import { MODULE_BILLING_EVENT_KINDS } from '@/lib/billing/module-subscription-transitions';

const days = (b: { min: number; max: number }) => z.number().int().min(b.min).max(b.max).nullable().optional();

const Body = z
    .object({
        provider: z.enum(OPERATOR_BILLING_PROVIDERS),
        eventId: z
            .string()
            .min(1)
            .max(200)
            .regex(/^[A-Za-z0-9_.:-]+$/),
        offer: z.enum(MODULE_OFFERS),
        kind: z.enum(MODULE_BILLING_EVENT_KINDS),
        /** When the event happened; the server's clock when absent. */
        occurredAt: z.string().datetime({ offset: true }).optional(),
        seats: z.number().int().min(MODULE_PLAN_BOUNDS.seats.min).max(MODULE_PLAN_BOUNDS.seats.max).nullable().optional(),
        trialDays: days(MODULE_PLAN_BOUNDS.trialDays),
        graceDays: days(MODULE_PLAN_BOUNDS.graceDays),
        exitWindowDays: days(MODULE_PLAN_BOUNDS.exitWindowDays),
    })
    .strict();

function guard(req: NextRequest): NextResponse | null {
    try {
        verifyPlatformApiKey(req);
        return null;
    } catch (err) {
        if (err instanceof PlatformAdminError) {
            return NextResponse.json({ error: err.message }, { status: err.status });
        }
        throw err;
    }
}

export const GET = withApiErrorHandling(
    async (req: NextRequest, ctx: { params: Promise<{ slug: string }> }) => {
        const refused = guard(req);
        if (refused) return refused;
        const { slug } = await ctx.params;
        return NextResponse.json(await getOrganizationModuleSubscriptionsAsPlatform({ organizationSlug: slug }));
    },
);

export const POST = withApiErrorHandling(
    async (req: NextRequest, ctx: { params: Promise<{ slug: string }> }) => {
        const refused = guard(req);
        if (refused) return refused;
        const { slug } = await ctx.params;
        const body = Body.parse(await req.json());
        const result = await recordModuleBillingEvent({
            organizationSlug: slug,
            provider: body.provider,
            providerEventId: body.eventId,
            offer: body.offer,
            kind: body.kind,
            occurredAt: body.occurredAt ? new Date(body.occurredAt) : new Date(),
            seats: body.seats,
            trialDays: body.trialDays,
            graceDays: body.graceDays,
            exitWindowDays: body.exitWindowDays,
            requestId: req.headers.get('x-request-id'),
        });
        return NextResponse.json(result, { status: result.duplicate ? 200 : 201 });
    },
);
