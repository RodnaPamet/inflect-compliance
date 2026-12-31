/**
 * Change what a card pays for, as the organization's owner.
 *
 *   POST /api/org/[orgSlug]/module-plans/portal → { url }
 *
 * The answer is the address of Stripe's customer portal, where the card, the
 * seats and the offer are changed, invoices are read and a plan is cancelled.
 * Takes `canManageModules`; the command then admits an OWNER only. Open while
 * checkout is off too: who pays must be able to stop. 409
 * `MODULE_NOTHING_PAID_BY_CARD` where no card ever paid.
 */
import { NextResponse } from 'next/server';

import { openModulePaymentPortalAsOwner } from '@/app-layer/usecases/module-card-payments';
import { signInBaseUrl } from '@/lib/auth/sign-in-origin';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requireOrgPermission } from '@/lib/security/org-permission-middleware';

export const POST = withApiErrorHandling(
    requireOrgPermission<{ orgSlug: string }>('canManageModules', async (req, _args, ctx) =>
        NextResponse.json(await openModulePaymentPortalAsOwner(ctx, { pageUrl: `${signInBaseUrl(req)}/org/${ctx.orgSlug}/modules` })),
    ),
);
