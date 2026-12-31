/**
 * The workspace's public links (Islestone module 8.4e). GET (`pm_admin.view`) answers
 * whether they are on and what is public now, never an address. PUT
 * (`pm_admin.public_links`, the module's Owners) turns them on, or off, which ends every
 * one, with `If-Match` the version read (409 `VERSION_CONFLICT`). A 404 where the
 * deployment has none.
 */
import type { NextRequest } from 'next/server';

import { PublicLinkSettingsSchema } from '@/app-layer/schemas/pm/public-link.schemas';
import { getPublicLinkSettings, setPublicLinksOn } from '@/app-layer/usecases/pm/public-link';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { expectedVersionFrom } from '@/lib/pm/if-match';
import { requirePermission } from '@/lib/security/permission-middleware';
import { parseJsonBody } from '@/lib/validation/route';

export const GET = withApiErrorHandling(requirePermission<{ tenantSlug: string }>('pm_admin.view', async (_req: NextRequest, _args, ctx) => jsonResponse(await getPublicLinkSettings(ctx))));

export const PUT = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('pm_admin.public_links', async (req: NextRequest, _args, ctx) => {
        const { linksOn } = await parseJsonBody(req, PublicLinkSettingsSchema);
        return jsonResponse(await setPublicLinksOn(ctx, linksOn, expectedVersionFrom(req)));
    }),
);
