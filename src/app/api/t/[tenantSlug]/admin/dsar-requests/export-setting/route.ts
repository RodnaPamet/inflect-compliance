/**
 * `/api/t/:slug/admin/dsar-requests/export-setting` (F4 step 7): whether one person may
 * both prepare and release a one-person export here. Off by default; only an
 * owner switches it (`admin.owner_management`), conditional on the version read.
 */
import { NextRequest } from 'next/server';
import { z } from 'zod';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { readDsarExportSetting, setDsarExportSetting } from '@/app-layer/usecases/person-export/person-exports';

const SettingSchema = z.object({ onePersonMayRelease: z.boolean(), version: z.number().int().min(0) }).strict();

export const GET = withApiErrorHandling(
    requirePermission('admin.compliance_dsar_view', async (_req: NextRequest, _route, ctx) => jsonResponse(await readDsarExportSetting(ctx))),
);

export const PUT = withApiErrorHandling(
    requirePermission('admin.owner_management', async (req: NextRequest, _route, ctx) => {
        const body = SettingSchema.parse(await req.json());
        return jsonResponse(await setDsarExportSetting(ctx, body));
    }),
);
