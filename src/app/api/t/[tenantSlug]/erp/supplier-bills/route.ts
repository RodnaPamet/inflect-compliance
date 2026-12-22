import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { badRequest } from '@/lib/errors/types';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { captureErpSupplierBill, listErpSupplierBills } from '@/app-layer/usecases/erp/supplier-bills';
import {
    ERP_BILL_UPLOAD_MAX_BYTES,
    ErpSupplierBillCaptureFields,
    ErpSupplierBillListQuery,
} from '@/app-layer/schemas/erp/bill.schemas';

/**
 * The workspace's supplier bills, and a new one captured from a file
 * (Inflect Business P16.2). Capture takes multipart form data: one `file`
 * and the fields of `ErpSupplierBillCaptureFields`, each once; anything else
 * is refused. The same file again answers with the bill it made (200).
 */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('erp_accounting.view', async (req: NextRequest, _routeArgs, ctx) => {
        return jsonResponse(await listErpSupplierBills(ctx, ErpSupplierBillListQuery.parse(Object.fromEntries(req.nextUrl.searchParams.entries()))));
    }),
);

function refuse(reason: string): never {
    throw badRequest('The supplier document cannot be captured.', { reason });
}

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('erp_accounting.accounting_manage', async (req: NextRequest, _routeArgs, ctx) => {
        const declared = Number(req.headers.get('content-length') ?? '0');
        if (Number.isFinite(declared) && declared > ERP_BILL_UPLOAD_MAX_BYTES) refuse('ERP_BILL_FILE_SIZE');
        let form: FormData;
        try {
            form = await req.formData();
        } catch {
            refuse('ERP_BILL_FORM_INVALID');
        }
        let file: File | null = null;
        const fields: Record<string, string> = {};
        for (const [name, value] of form.entries()) {
            if (name === 'file') {
                if (typeof value === 'string' || file !== null) refuse('ERP_BILL_FORM_INVALID');
                file = value;
                continue;
            }
            if (typeof value !== 'string' || Object.prototype.hasOwnProperty.call(fields, name)) refuse('ERP_BILL_FORM_INVALID');
            fields[name] = value;
        }
        const parsed = ErpSupplierBillCaptureFields.parse(fields);
        if (file === null) refuse('ERP_BILL_FILE_MISSING');
        if (file.size > ERP_BILL_UPLOAD_MAX_BYTES) refuse('ERP_BILL_FILE_SIZE');
        const result = await captureErpSupplierBill(ctx, {
            ...parsed, mimeType: file.type, bytes: new Uint8Array(await file.arrayBuffer()),
        });
        return jsonResponse(result, { status: result.replayed ? 200 : 201 });
    }),
);
