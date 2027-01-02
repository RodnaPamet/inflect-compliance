/**
 * `/api/t/:slug/admin/dsar-requests/:id/exports` (F4 step 7): the one-person
 * exports of an access request. GET lists them, counts only
 * (`admin.compliance_dsar_view`); POST prepares one from every part of the
 * product (`admin.compliance_dsar_manage`, a person). See
 * `usecases/person-export/person-exports.ts`.
 */
import { NextRequest } from 'next/server';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { listPersonExports, preparePersonExport } from '@/app-layer/usecases/person-export/person-exports';

type Params = { tenantSlug: string; id: string };

export const GET = withApiErrorHandling(
    requirePermission<Params>('admin.compliance_dsar_view', async (_req: NextRequest, { params }, ctx) => {
        const { id } = await params;
        return jsonResponse({ exports: await listPersonExports(ctx, id) });
    }),
);

export const POST = withApiErrorHandling(
    requirePermission<Params>('admin.compliance_dsar_manage', async (_req: NextRequest, { params }, ctx) => {
        const { id } = await params;
        return jsonResponse({ export: await preparePersonExport(ctx, id) }, { status: 201 });
    }),
);
