import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { badRequest } from '@/lib/errors/types';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { listCrmImports, stageCrmImport } from '@/app-layer/usecases/crm/imports';
import { CRM_IMPORT_LIMITS } from '@/lib/crm/import-file';
import { CRM_IMPORT_UPLOAD_MAX_BYTES, CrmImportListQuery, CrmImportStageFields } from '@/app-layer/schemas/crm/import.schemas';

/**
 * The workspace's imports, and a new one staged from a file.
 *
 * Staging takes multipart form data: one `file` and the text fields of
 * `CrmImportStageFields`, each once. Any other field is refused. The import
 * key makes it safe to repeat: the same file and fields under the key return
 * the import it made (200), anything else under the key is a 409.
 */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('crm.import', async (req: NextRequest, _routeArgs, ctx) => {
        return jsonResponse(await listCrmImports(ctx, CrmImportListQuery.parse(Object.fromEntries(req.nextUrl.searchParams.entries()))));
    }),
);

function refuse(reason: string): never {
    throw badRequest('The file cannot be imported.', { reason });
}

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('crm.import', async (req: NextRequest, _routeArgs, ctx) => {
        const declared = Number(req.headers.get('content-length') ?? '0');
        if (Number.isFinite(declared) && declared > CRM_IMPORT_UPLOAD_MAX_BYTES) refuse('CRM_IMPORT_FILE_TOO_LARGE');
        let form: FormData;
        try {
            form = await req.formData();
        } catch {
            refuse('CRM_IMPORT_FORM_INVALID');
        }
        let file: File | null = null;
        const fields: Record<string, string> = {};
        for (const [name, value] of form.entries()) {
            if (name === 'file') {
                if (typeof value === 'string' || file !== null) refuse('CRM_IMPORT_FORM_INVALID');
                file = value;
                continue;
            }
            if (typeof value !== 'string' || Object.prototype.hasOwnProperty.call(fields, name)) refuse('CRM_IMPORT_FORM_INVALID');
            fields[name] = value;
        }
        const parsed = CrmImportStageFields.parse(fields);
        if (file === null) refuse('CRM_IMPORT_FILE_MISSING');
        if (file.size > CRM_IMPORT_LIMITS.maxBytes) refuse('CRM_IMPORT_FILE_TOO_LARGE');
        const result = await stageCrmImport(ctx, { ...parsed, bytes: new Uint8Array(await file.arrayBuffer()) });
        return jsonResponse(result, { status: result.replayed ? 200 : 201 });
    }),
);
