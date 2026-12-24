/**
 * /api/t/[tenantSlug]/erp/books/[bookId]/migration-packs (Inflect Business P27.1)
 *
 * GET: the sets of records a book was given, newest first. POST: start one. The
 * same command id with the same input returns the first (200, else 201).
 */
import type { NextRequest } from 'next/server';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { ErpMigrationPackCreateBody } from '@/app-layer/schemas/erp/migration.schemas';
import { createErpMigrationPack, listErpMigrationPacks } from '@/app-layer/usecases/erp/cutover/migration-packs';

type Params = { tenantSlug: string; bookId: string };

export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (_req: NextRequest, { params }, ctx) => {
        const { bookId } = await params;
        return jsonResponse(await listErpMigrationPacks(ctx, bookId));
    }),
);

export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_manage', async (req: NextRequest, { params }, ctx) => {
        const { bookId } = await params;
        const pack = await createErpMigrationPack(ctx, bookId, ErpMigrationPackCreateBody.parse(await req.json()));
        return jsonResponse(pack, { status: pack.replayed ? 200 : 201 });
    }),
);
