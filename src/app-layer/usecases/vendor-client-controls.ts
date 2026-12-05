/**
 * Client-side controls (#6017, ISA 402).
 *
 * A vendor's SOC 1 or SOC 2 report lists the controls the CLIENT must operate
 * for the vendor's own controls to work (complementary user entity controls).
 * This module keeps that list per vendor and links each entry to the tenant's
 * own control that meets it, so the vendor page answers "is everything this
 * vendor relies on us for actually in place?".
 *
 * Rules that are easy to undo:
 *
 *   - Numbers and paraphrase only. `reference` is the report's own number and
 *     `description` a short paraphrase. Both are sanitised here, and the
 *     paraphrase is encrypted at rest (Epic B manifest). Audit rows carry ids
 *     and changed field names, never the text.
 *   - A linked control counts only while it is live. A soft-deleted control
 *     reads as NOT linked, and the summary never counts it.
 *   - Zero is never covered. The summary reports `total` and `linked`; the
 *     page decides nothing from `linked === total` when `total` is 0.
 *   - The source document must be THIS vendor's report of a type that lists
 *     client-side controls (`CLIENT_CONTROL_SOURCE_DOCUMENT_TYPES`).
 */
import type { ControlStatus, VendorDocumentType } from '@prisma/client';
import { RequestContext } from '../types';
import {
    VendorClientControlRepository,
    MAX_CLIENT_CONTROLS_PER_VENDOR,
} from '../repositories/VendorRepository';
import { assertCanReadVendors, assertCanManageVendors } from '../policies/vendor.policies';
import { logEvent } from '../events/audit';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { notFound, badRequest, conflict } from '@/lib/errors/types';
import { sanitizePlainText } from '@/lib/security/sanitize';
import { isClientControlSourceDocumentType } from '@/lib/vendor-document-types';
import { bumpEntityCacheVersion } from '@/lib/cache/list-cache';

export { MAX_CLIENT_CONTROLS_PER_VENDOR };

/** What the vendor page reads for one client-side control. */
export interface VendorClientControlView {
    id: string;
    reference: string | null;
    description: string;
    createdAt: string;
    document: { id: string; title: string | null; type: VendorDocumentType } | null;
    control: { id: string; code: string | null; name: string; status: ControlStatus } | null;
    /** The linked control was deleted; the row is not linked. */
    controlDeleted: boolean;
}

export interface VendorClientControlList {
    rows: VendorClientControlView[];
    summary: {
        total: number;
        /** Rows linked to a LIVE control of the tenant. */
        linked: number;
        /** More rows exist than were read; `total` is then a lower bound. */
        truncated: boolean;
    };
}

export interface VendorClientControlInput {
    reference?: string | null;
    description?: string;
    documentId?: string | null;
    controlId?: string | null;
}

type StoredRow = NonNullable<Awaited<ReturnType<typeof VendorClientControlRepository.findOwned>>>;

function toView(row: StoredRow): VendorClientControlView {
    const live = row.control && !row.control.deletedAt ? row.control : null;
    return {
        id: row.id,
        reference: row.reference,
        description: row.description,
        createdAt: row.createdAt.toISOString(),
        document: row.document ? { id: row.document.id, title: row.document.title, type: row.document.type } : null,
        control: live ? { id: live.id, code: live.code, name: live.name, status: live.status } : null,
        controlDeleted: !!row.control && !!row.control.deletedAt,
    };
}

/** Sanitise, trim, and turn an empty string into null. */
function cleanReference(v: string | null | undefined): string | null | undefined {
    if (v === undefined) return undefined;
    if (v === null) return null;
    const cleaned = sanitizePlainText(v).trim();
    return cleaned === '' ? null : cleaned;
}

function cleanDescription(v: string): string {
    const cleaned = sanitizePlainText(v).trim();
    if (cleaned === '') throw badRequest('Describe the client-side control.');
    return cleaned;
}

async function assertVendorLive(db: PrismaTx, ctx: RequestContext, vendorId: string): Promise<void> {
    const vendor = await db.vendor.findFirst({
        where: { id: vendorId, tenantId: ctx.tenantId, deletedAt: null },
        select: { id: true },
    });
    if (!vendor) throw notFound('Vendor not found');
}

/** The report must be this vendor's, and of a type that lists client-side controls. */
async function assertSourceDocument(
    db: PrismaTx,
    ctx: RequestContext,
    vendorId: string,
    documentId: string,
): Promise<void> {
    const doc = await db.vendorDocument.findFirst({
        where: { id: documentId, vendorId, tenantId: ctx.tenantId },
        select: { type: true },
    });
    if (!doc) throw badRequest('That report is not one of this vendor\'s documents.');
    if (!isClientControlSourceDocumentType(doc.type)) {
        throw badRequest('Only a SOC 1 or SOC 2 report lists client-side controls.');
    }
}

/** The control must be a live control of this tenant. */
async function assertLinkableControl(db: PrismaTx, ctx: RequestContext, controlId: string): Promise<void> {
    const control = await db.control.findFirst({
        where: { id: controlId, tenantId: ctx.tenantId, deletedAt: null },
        select: { id: true },
    });
    if (!control) throw badRequest('That control is not one of this workspace\'s controls.');
}

export async function listVendorClientControls(
    ctx: RequestContext,
    vendorId: string,
): Promise<VendorClientControlList> {
    assertCanReadVendors(ctx);
    return runInTenantContext(ctx, async (db) => {
        await assertVendorLive(db, ctx, vendorId);
        const stored = await VendorClientControlRepository.listByVendor(db, ctx, vendorId);
        const truncated = stored.length > MAX_CLIENT_CONTROLS_PER_VENDOR;
        const rows = stored.slice(0, MAX_CLIENT_CONTROLS_PER_VENDOR).map(toView);
        return {
            rows,
            summary: {
                total: rows.length,
                linked: rows.filter((r) => r.control !== null).length,
                truncated,
            },
        };
    });
}

export async function addVendorClientControl(
    ctx: RequestContext,
    vendorId: string,
    input: VendorClientControlInput & { description: string },
): Promise<VendorClientControlView> {
    assertCanManageVendors(ctx);
    const reference = cleanReference(input.reference) ?? null;
    const description = cleanDescription(input.description);
    const documentId = input.documentId || null;
    const controlId = input.controlId || null;

    const view = await runInTenantContext(ctx, async (db) => {
        await assertVendorLive(db, ctx, vendorId);
        const count = await VendorClientControlRepository.countByVendor(db, ctx, vendorId);
        if (count >= MAX_CLIENT_CONTROLS_PER_VENDOR) {
            throw conflict(`A vendor holds at most ${MAX_CLIENT_CONTROLS_PER_VENDOR} client-side controls.`);
        }
        if (documentId) await assertSourceDocument(db, ctx, vendorId, documentId);
        if (controlId) await assertLinkableControl(db, ctx, controlId);

        const row = await VendorClientControlRepository.create(db, ctx, vendorId, {
            reference,
            description,
            documentId,
            controlId,
        });
        await logEvent(db, ctx, {
            action: 'VENDOR_CLIENT_CONTROL_ADDED',
            entityType: 'Vendor',
            entityId: vendorId,
            detailsJson: {
                category: 'relationship',
                operation: 'linked',
                sourceEntity: 'Vendor',
                sourceId: vendorId,
                targetEntity: 'VendorClientControl',
                targetId: row.id,
            },
            metadata: { clientControlId: row.id, controlId, documentId },
        });
        return toView(row);
    });
    await bumpEntityCacheVersion(ctx, 'vendor');
    return view;
}

export async function updateVendorClientControl(
    ctx: RequestContext,
    vendorId: string,
    id: string,
    input: VendorClientControlInput,
): Promise<VendorClientControlView> {
    assertCanManageVendors(ctx);
    const patch: VendorClientControlInput = {};
    if (input.reference !== undefined) patch.reference = cleanReference(input.reference) ?? null;
    if (input.description !== undefined) patch.description = cleanDescription(input.description);
    if (input.documentId !== undefined) patch.documentId = input.documentId || null;
    if (input.controlId !== undefined) patch.controlId = input.controlId || null;

    const view = await runInTenantContext(ctx, async (db) => {
        await assertVendorLive(db, ctx, vendorId);
        const existing = await VendorClientControlRepository.findOwned(db, ctx, vendorId, id);
        if (!existing) throw notFound('Client-side control not found');
        if (patch.documentId) await assertSourceDocument(db, ctx, vendorId, patch.documentId);
        if (patch.controlId) await assertLinkableControl(db, ctx, patch.controlId);

        const changedFields = (Object.keys(patch) as (keyof VendorClientControlInput)[]).filter(
            (k) => patch[k] !== (existing as Record<string, unknown>)[k],
        );
        if (changedFields.length === 0) return toView(existing);

        const row = await VendorClientControlRepository.update(db, ctx, id, patch);
        await logEvent(db, ctx, {
            action: 'VENDOR_CLIENT_CONTROL_UPDATED',
            entityType: 'Vendor',
            entityId: vendorId,
            detailsJson: {
                category: 'entity_lifecycle',
                operation: 'updated',
                entityName: 'VendorClientControl',
                changedFields,
                sourceEntity: 'Vendor',
                sourceId: vendorId,
                targetEntity: 'VendorClientControl',
                targetId: id,
            },
            metadata: { clientControlId: id, controlId: row.controlId, documentId: row.documentId },
        });
        return toView(row);
    });
    await bumpEntityCacheVersion(ctx, 'vendor');
    return view;
}

export async function removeVendorClientControl(
    ctx: RequestContext,
    vendorId: string,
    id: string,
): Promise<{ id: string }> {
    assertCanManageVendors(ctx);
    await runInTenantContext(ctx, async (db) => {
        const deleted = await VendorClientControlRepository.deleteOwned(db, ctx, vendorId, id);
        if (deleted === 0) throw notFound('Client-side control not found');
        await logEvent(db, ctx, {
            action: 'VENDOR_CLIENT_CONTROL_REMOVED',
            entityType: 'Vendor',
            entityId: vendorId,
            detailsJson: {
                category: 'relationship',
                operation: 'unlinked',
                sourceEntity: 'Vendor',
                sourceId: vendorId,
                targetEntity: 'VendorClientControl',
                targetId: id,
            },
            metadata: { clientControlId: id },
        });
    });
    await bumpEntityCacheVersion(ctx, 'vendor');
    return { id };
}
