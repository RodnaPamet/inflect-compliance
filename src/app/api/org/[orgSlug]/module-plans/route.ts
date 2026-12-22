/**
 * The organization's module plans (Inflect Business P12.2d).
 *
 *   GET /api/org/[orgSlug]/module-plans → each offer (CRM, ERP, Inflect
 *                                         Business), the organization's
 *                                         subscription to it, whether a trial
 *                                         would start now, the terms the
 *                                         subscriptions give, and the paid
 *                                         checkout's state (off, U07)
 *
 * Takes `canManageModules` (an organization owner or admin), refused through
 * `requireOrgPermission` with an `ORG_AUTHZ_DENIED` row. Reading changes
 * nothing; a trial is started at `module-plans/trials`, by an owner.
 */
import { NextResponse } from 'next/server';

import { withApiErrorHandling } from '@/lib/errors/api';
import { requireOrgPermission } from '@/lib/security/org-permission-middleware';
import { readModulePlansForOrganization } from '@/app-layer/usecases/module-subscriptions';

export const GET = withApiErrorHandling(
    requireOrgPermission<{ orgSlug: string }>('canManageModules', async (_req, _args, ctx) =>
        NextResponse.json(await readModulePlansForOrganization(ctx)),
    ),
);
