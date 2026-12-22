/**
 * Pages: one tree's children (GET, `?scope=workspace` or `?projectId=`, and
 * `parentId`, `after`) and create a page in a tree (POST). (Islestone module
 * A24; Islestone's `pages` route, sub-phase 4.1a, same licensor.)
 *
 * Keys: read under `pm_pages.view`, made under `pm_pages.create`. The usecase
 * asks the module gate and the key again.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { createPage, listPageChildren } from '@/app-layer/usecases/pm/page';
import { CreatePageSchema, PageTreeQuerySchema } from '@/app-layer/schemas/pm/page.schemas';
import { parseJsonBody } from '@/lib/validation/route';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('pm_pages.view', async (req: NextRequest, _args, ctx) => {
        const query = PageTreeQuerySchema.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await listPageChildren(ctx, query));
    }),
);

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('pm_pages.create', async (req: NextRequest, _args, ctx) => {
        const input = await parseJsonBody(req, CreatePageSchema);
        return jsonResponse(await createPage(ctx, input), { status: 201 });
    }),
);
