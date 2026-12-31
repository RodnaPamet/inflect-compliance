import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { badRequest } from '@/lib/errors/types';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { importErpBankStatement, listErpBankStatements, previewErpBankStatement } from '@/app-layer/usecases/erp/bank-statements';
import { ERP_BANK_UPLOAD_MAX_BYTES, ErpBankPageQuery, ErpBankStatementFields } from '@/app-layer/schemas/erp/bank.schemas';

type Params = { tenantSlug: string; bankAccountId: string };

/** A bank account's statements, and where they do not follow each other (P20.1). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp.bank_view', async (req: NextRequest, { params }, ctx) => {
        const { bankAccountId } = await params;
        return jsonResponse(await listErpBankStatements(ctx, bankAccountId, ErpBankPageQuery.parse(Object.fromEntries(req.nextUrl.searchParams.entries()))));
    }),
);

function refuse(reason: string): never {
    throw badRequest('The statement file cannot be read.', { reason });
}

/**
 * Import a statement file (P20.1). Multipart form data: one `file` and the
 * fields of `ErpBankStatementFields`, each once; anything else is refused.
 * With `preview` it answers with what it would record and writes nothing.
 */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp.bank_view', async (req: NextRequest, { params }, ctx) => {
        const { bankAccountId } = await params;
        const declared = Number(req.headers.get('content-length') ?? '0');
        if (Number.isFinite(declared) && declared > ERP_BANK_UPLOAD_MAX_BYTES) refuse('ERP_BANK_FILE_TOO_LARGE');
        let form: FormData;
        try {
            form = await req.formData();
        } catch {
            refuse('ERP_BANK_FORM_INVALID');
        }
        let file: File | null = null;
        const fields: Record<string, string> = {};
        for (const [name, value] of form.entries()) {
            if (name === 'file') {
                if (typeof value === 'string' || file !== null) refuse('ERP_BANK_FORM_INVALID');
                file = value;
                continue;
            }
            if (typeof value !== 'string' || Object.prototype.hasOwnProperty.call(fields, name)) refuse('ERP_BANK_FORM_INVALID');
            fields[name] = value;
        }
        const { preview, ...parsed } = ErpBankStatementFields.parse(fields);
        if (file === null) refuse('ERP_BANK_FILE_MISSING');
        if (file.size > ERP_BANK_UPLOAD_MAX_BYTES) refuse('ERP_BANK_FILE_TOO_LARGE');
        const input = { ...parsed, bytes: new Uint8Array(await file.arrayBuffer()) };
        if (preview) return jsonResponse(await previewErpBankStatement(ctx, bankAccountId, input));
        const result = await importErpBankStatement(ctx, bankAccountId, input);
        return jsonResponse(result, { status: result.replayed ? 200 : 201 });
    }),
);
