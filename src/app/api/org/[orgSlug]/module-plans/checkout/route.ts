/**
 * Buy seats of a module offer by card, as the organization's owner.
 *
 *   POST /api/org/[orgSlug]/module-plans/checkout  { offer, seats } → { url }
 *
 * The answer is the address of Stripe's payment page. Nothing is bought by
 * asking for it: a plan begins when Stripe's webhook says that it is paid.
 * Takes `canManageModules` (refused through `requireOrgPermission` with an
 * `ORG_AUTHZ_DENIED` row); the command then admits an OWNER only. 409
 * `MODULE_PAID_CHECKOUT_OFF` while nobody can pay by card (U07).
 */
import { NextResponse } from 'next/server';
import { z } from 'zod';

import { openModuleCheckoutAsOwner } from '@/app-layer/usecases/module-card-payments';
import { signInBaseUrl } from '@/lib/auth/sign-in-origin';
import { MODULE_PLAN_BOUNDS, SOLD_OFFERS } from '@/lib/billing/module-plans';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requireOrgPermission } from '@/lib/security/org-permission-middleware';
import { parseJsonBody } from '@/lib/validation/route';

// STRICT: an unknown key is a 400. The price is the deployment's, never the caller's.
const CheckoutSchema = z
    .object({
        offer: z.enum(SOLD_OFFERS),
        seats: z.number().int().min(MODULE_PLAN_BOUNDS.seats.min).max(MODULE_PLAN_BOUNDS.seats.max),
    })
    .strict();

export const POST = withApiErrorHandling(
    requireOrgPermission<{ orgSlug: string }>('canManageModules', async (req, _args, ctx) => {
        const body = await parseJsonBody(req, CheckoutSchema);
        const pageUrl = `${signInBaseUrl(req)}/org/${ctx.orgSlug}/modules`;
        return NextResponse.json(await openModuleCheckoutAsOwner(ctx, { ...body, pageUrl }));
    }),
);
