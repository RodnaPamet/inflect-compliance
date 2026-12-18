/**
 * PATCH /api/org/[orgSlug]/request-fields/values/[valueId] — rename a value
 * on a firm request field's list, or retire or restore it (Infleqt Audit 4Ug,
 * owner decision 126). A value is never deleted. The firm's owners and admins.
 */
import { NextResponse } from 'next/server';
import { z } from 'zod';

import {
    renameFirmRequestFieldValue,
    setFirmRequestFieldValueRetired,
    type FirmRequestFieldsView,
} from '@/app-layer/usecases/firm-request-fields';
import { withApiErrorHandling } from '@/lib/errors/api';
import { badRequest } from '@/lib/errors/types';
import { requireOrgPermission } from '@/lib/security/org-permission-middleware';
import { parseJsonBody } from '@/lib/validation/route';

type Params = { orgSlug: string; valueId: string };

const PatchSchema = z
    .object({ label: z.string().min(1).max(400).optional(), retired: z.boolean().optional() })
    .strict();

export const PATCH = withApiErrorHandling(
    requireOrgPermission<Params>('canManageMembers', async (req, { params }, ctx) => {
        const { valueId } = await params;
        const body = await parseJsonBody(req, PatchSchema);
        if (body.label === undefined && body.retired === undefined) {
            throw badRequest('Name a new label, or retire or restore the value.', { reason: 'NOTHING_TO_CHANGE' });
        }
        let out: FirmRequestFieldsView | null = null;
        if (body.label !== undefined) out = await renameFirmRequestFieldValue(ctx, valueId, body.label);
        if (body.retired !== undefined) out = await setFirmRequestFieldValueRetired(ctx, valueId, body.retired);
        return NextResponse.json(out);
    }),
);
