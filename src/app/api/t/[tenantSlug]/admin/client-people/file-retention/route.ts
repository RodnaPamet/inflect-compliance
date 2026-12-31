/**
 * /api/t/:slug/admin/client-people/file-retention (Infleqt Audit, owner
 * decision 24)
 *
 * GET — the period client files are kept for; with `?years=N`, how many files
 *       are already past that one.
 * PUT — set, change or remove it. Names the period read, and the numbers
 *       confirmed when files are already past the new one.
 *
 * Both require admin.members and an audit-edition workspace; the PUT a person.
 */
import { NextRequest } from 'next/server';
import { requirePermission } from '@/lib/security/permission-middleware';
import { withApiErrorHandling } from '@/lib/errors/api';
import { jsonResponse } from '@/lib/api-response';
import {
    ClientFileRetentionQuerySchema,
    SetClientFileRetentionSchema,
} from '@/app-layer/schemas/client-people.schemas';
import { getClientFileRetention, setClientFileRetention } from '@/app-layer/usecases/client-file-retention';

export const GET = withApiErrorHandling(
    requirePermission('admin.members', async (req: NextRequest, _routeArgs, ctx) => {
        const { years } = ClientFileRetentionQuerySchema.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await getClientFileRetention(ctx, { forYears: years }));
    }),
);

export const PUT = withApiErrorHandling(
    requirePermission('admin.members', async (req: NextRequest, _routeArgs, ctx) => {
        const input = SetClientFileRetentionSchema.parse(await req.json());
        return jsonResponse(await setClientFileRetention(ctx, input));
    }),
);
