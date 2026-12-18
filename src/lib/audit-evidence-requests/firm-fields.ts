/**
 * The audit firm's three request fields, as a workspace reads them (Infleqt
 * Audit 4Ug, #6450; owner decisions 124-127).
 *
 * The definitions are the ORGANIZATION's: named once for the firm and used in
 * every client workspace. A workspace's own database session is not a member
 * of its firm, so the definitions are read here, through the global client,
 * by the workspace's own `organizationId` and nothing else; no request read
 * joins them. Only an audit firm has fields: any other workspace reads none.
 *
 * Pure parts (the view of a request's values, the check of what a write may
 * set) live in `firm-fields-shape.ts`, which a client component may import.
 */
import prisma from '@/lib/prisma';

import { FIRM_FIELD_SLOTS, type FirmFieldDefinition } from './firm-fields-shape';

export * from './firm-fields-shape';

/** The firm's fields for this workspace: named ones only, by slot, values by label. */
export async function readFirmRequestFields(tenantId: string): Promise<FirmFieldDefinition[]> {
    const tenant = await prisma.tenant.findUnique({
        where: { id: tenantId },
        select: { organizationId: true, organization: { select: { productEdition: true } } },
    });
    if (!tenant?.organizationId || tenant.organization?.productEdition !== 'AUDIT') return [];
    return readOrganizationRequestFields(tenant.organizationId, { namedOnly: true });
}

/** Every slot's definition for one firm; unnamed slots too unless `namedOnly`. */
export async function readOrganizationRequestFields(
    organizationId: string,
    opts: { namedOnly: boolean },
): Promise<FirmFieldDefinition[]> {
    const fields = await prisma.auditFirmRequestField.findMany({
        where: { organizationId },
        select: {
            id: true,
            slot: true,
            fieldName: true,
            values: {
                select: { id: true, valueLabel: true, retiredAt: true },
                orderBy: [{ labelKey: 'asc' }, { id: 'asc' }],
                take: 1000,
            },
        },
        orderBy: { slot: 'asc' },
        take: FIRM_FIELD_SLOTS.length,
    });
    const bySlot = new Map(fields.map((f) => [f.slot, f]));
    const out: FirmFieldDefinition[] = [];
    for (const slot of FIRM_FIELD_SLOTS) {
        const f = bySlot.get(slot);
        if (opts.namedOnly && !f?.fieldName) continue;
        out.push({
            slot,
            fieldId: f?.id ?? null,
            name: f?.fieldName ?? null,
            values: (f?.values ?? []).map((v) => ({ id: v.id, label: v.valueLabel, retired: v.retiredAt !== null })),
        });
    }
    return out;
}
