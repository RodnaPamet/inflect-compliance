/**
 * Upload evidence into an external NIS2 assessment (#6287). Multipart, one or
 * more `file` parts. `admin.manage`; the usecase asks the Admin tier again.
 * Each file is reported as added, a duplicate, or refused with its code.
 */
import { NextRequest } from 'next/server';
import { addNis2ExternalAssessmentFiles } from '@/app-layer/usecases/nis2-external-assessment';
import { requirePermission } from '@/lib/security/permission-middleware';
import { withApiErrorHandling } from '@/lib/errors/api';
import { jsonResponse } from '@/lib/api-response';
import { readUploadForm } from '@/lib/http/read-upload-form';
import { NIS2_EXTERNAL_UPLOAD_LIMIT } from '@/lib/security/rate-limit-middleware';

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; assessmentId: string }>(
        'admin.manage',
        async (req: NextRequest, { params }, ctx) => {
            const form = await readUploadForm(req);
            const files = form.getAll('file').filter((f): f is File => f instanceof File);
            return jsonResponse(await addNis2ExternalAssessmentFiles(ctx, params.assessmentId, files));
        },
    ),
    {
        // One file per request from the page; a folder dump is hundreds.
        rateLimit: { config: NIS2_EXTERNAL_UPLOAD_LIMIT, scope: 'nis2-external-upload' },
    },
);
