/**
 * PUT  /api/org/[orgSlug]/request-fields/[slot] — name the field in slot 1-3,
 *      rename it, or clear its name (`{ name: null }`) to take it out of use.
 * POST /api/org/[orgSlug]/request-fields/[slot] — add a value to its list.
 *
 * The firm's owners and admins (Infleqt Audit 4Ug, owner decision 125); the
 * usecase asks again, and refuses outside an audit firm.
 */
import { NextResponse } from 'next/server';
import { z } from 'zod';

import { addFirmRequestFieldValue, nameFirmRequestField } from '@/app-layer/usecases/firm-request-fields';
import { withApiErrorHandling } from '@/lib/errors/api';
import { badRequest } from '@/lib/errors/types';
import { requireOrgPermission } from '@/lib/security/org-permission-middleware';
import { parseJsonBody } from '@/lib/validation/route';
import type { FirmFieldSlot } from '@/lib/audit-evidence-requests/firm-fields-shape';

type Params = { orgSlug: string; slot: string };

const NameSchema = z.object({ name: z.string().max(200).nullable() }).strict();
const ValueSchema = z.object({ label: z.string().min(1).max(400) }).strict();

function slotOf(raw: string): FirmFieldSlot {
    if (raw === '1' || raw === '2' || raw === '3') return Number(raw) as FirmFieldSlot;
    throw badRequest('A request field is in slot 1, 2 or 3.', { reason: 'FIRM_FIELD_SLOT_INVALID' });
}

export const PUT = withApiErrorHandling(
    requireOrgPermission<Params>('canManageMembers', async (req, { params }, ctx) => {
        const { slot } = await params;
        const body = await parseJsonBody(req, NameSchema);
        return NextResponse.json(await nameFirmRequestField(ctx, slotOf(slot), body.name));
    }),
);

export const POST = withApiErrorHandling(
    requireOrgPermission<Params>('canManageMembers', async (req, { params }, ctx) => {
        const { slot } = await params;
        const body = await parseJsonBody(req, ValueSchema);
        return NextResponse.json(await addFirmRequestFieldValue(ctx, slotOf(slot), body.label), { status: 201 });
    }),
);
