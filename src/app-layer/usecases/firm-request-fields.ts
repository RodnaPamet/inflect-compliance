/**
 * An audit firm's three request fields (Infleqt Audit 4Ug, #6450; owner
 * decisions 124-127). The only writer of `AuditFirmRequestField` and
 * `AuditFirmRequestFieldValue`.
 *
 *   - Named once for the firm and used in every client workspace (124).
 *   - Only the firm's owners and admins change a name or a list
 *     (`canManageMembers`, the partner and manager tier), and only in an audit
 *     firm (125). Every member who sees the firm may read them.
 *   - A field holds one value from its list; a value is retired, never deleted,
 *     so a request that has it keeps it and it is no longer offered (126).
 *     Clearing a field's name takes it out of use: it is shown nowhere and its
 *     values stay.
 *
 * GLOBAL PRISMA, as the other org usecases: these are organization rows.
 * Each change appends one `ORG_REQUEST_FIELDS_CHANGED` row to the firm's
 * trail, naming the slot and the ids, never a label.
 */
import { Prisma } from '@prisma/client';

import prisma from '@/lib/prisma';
import { appendOrgAuditEntry } from '@/lib/audit/org-audit-writer';
import { badRequest, ConflictError, forbidden, notFound } from '@/lib/errors/types';
import { NOT_IN_EDITION } from '@/lib/edition/edition';
import { sanitizePlainText } from '@/lib/security/sanitize';
import { logger } from '@/lib/observability/logger';
import {
    FIRM_FIELD_NAME_MAX,
    FIRM_FIELD_VALUE_CAP,
    FIRM_FIELD_VALUE_MAX,
    readOrganizationRequestFields,
    type FirmFieldDefinition,
    type FirmFieldSlot,
} from '@/lib/audit-evidence-requests/firm-fields';
import type { OrgContext } from '../types';

export interface FirmRequestFieldsView {
    fields: FirmFieldDefinition[];
    /** Whether the caller may change names and lists. */
    canManage: boolean;
}

function assertAuditFirm(ctx: OrgContext): void {
    if (ctx.edition !== 'AUDIT') {
        throw forbidden(NOT_IN_EDITION, { reason: NOT_IN_EDITION });
    }
}

/** The firm's owners and admins; asked after `assertAuditFirm`. */
function assertManager(ctx: OrgContext): void {
    if (!ctx.permissions.canManageMembers) {
        throw forbidden('Only the firm’s owners and admins change its request fields.', {
            reason: 'NOT_FIRM_ADMIN',
        });
    }
}

function cleanName(raw: string | null): string | null {
    if (raw === null) return null;
    const name = sanitizePlainText(raw).trim();
    if (!name) return null;
    if (name.length > FIRM_FIELD_NAME_MAX) {
        throw badRequest(`A field name is at most ${FIRM_FIELD_NAME_MAX} characters.`, { reason: 'FIRM_FIELD_NAME_TOO_LONG' });
    }
    return name;
}

function cleanLabel(raw: string): string {
    const label = sanitizePlainText(raw).trim();
    if (!label) throw badRequest('Give the value a name.', { reason: 'FIRM_FIELD_VALUE_EMPTY' });
    if (label.length > FIRM_FIELD_VALUE_MAX) {
        throw badRequest(`A value is at most ${FIRM_FIELD_VALUE_MAX} characters.`, { reason: 'FIRM_FIELD_VALUE_TOO_LONG' });
    }
    return label;
}

/**
 * The key one live value per field is held by. The database lowers the label,
 * not JavaScript: the table's CHECK compares the key with Postgres's own
 * `lower()`, and the two disagree on some letters (the dotted I of 'İstanbul',
 * a Greek word ending in a capital sigma), which refused the row outright.
 */
async function labelKeyOf(tx: Prisma.TransactionClient, label: string): Promise<string> {
    const [row] = await tx.$queryRaw<Array<{ key: string }>>`SELECT lower(btrim(${label}::text)) AS "key"`;
    return row.key;
}

function isUniqueViolation(err: unknown): boolean {
    return err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002';
}

function labelTaken(): never {
    throw new ConflictError('This field already has a value with that name.', { reason: 'FIRM_FIELD_VALUE_TAKEN' });
}

async function audit(ctx: OrgContext, detailsJson: Record<string, unknown>): Promise<void> {
    try {
        await appendOrgAuditEntry({
            organizationId: ctx.organizationId,
            actorUserId: ctx.userId,
            actorType: 'USER',
            action: 'ORG_REQUEST_FIELDS_CHANGED',
            targetUserId: null,
            detailsJson,
            requestId: ctx.requestId,
        });
    } catch (err) {
        logger.warn('firm-request-fields.audit_emit_failed', {
            component: 'firm-request-fields',
            organizationId: ctx.organizationId,
            error: err instanceof Error ? err.message : String(err),
        });
    }
}

async function view(ctx: OrgContext): Promise<FirmRequestFieldsView> {
    return {
        fields: await readOrganizationRequestFields(ctx.organizationId, { namedOnly: false }),
        canManage: ctx.permissions.canManageMembers,
    };
}

/** The three slots, named or not, with every value; for anybody who sees the firm. */
export async function getFirmRequestFields(ctx: OrgContext): Promise<FirmRequestFieldsView> {
    assertAuditFirm(ctx);
    if (!ctx.permissions.canViewPortfolio) throw forbidden('You do not have access to this firm.');
    return view(ctx);
}

/** Name a field, rename it, or clear its name to take it out of use. */
export async function nameFirmRequestField(
    ctx: OrgContext,
    slot: FirmFieldSlot,
    rawName: string | null,
): Promise<FirmRequestFieldsView> {
    assertAuditFirm(ctx);
    assertManager(ctx);
    const fieldName = cleanName(rawName);
    const field = await prisma.auditFirmRequestField.upsert({
        where: { organizationId_slot: { organizationId: ctx.organizationId, slot } },
        create: { organizationId: ctx.organizationId, slot, fieldName },
        update: { fieldName },
        select: { id: true },
    });
    await audit(ctx, { change: fieldName ? 'FIELD_NAMED' : 'FIELD_CLEARED', slot, fieldId: field.id });
    return view(ctx);
}

/** The field in a slot, created unnamed if the firm never saved it. */
async function fieldIn(ctx: OrgContext, slot: FirmFieldSlot) {
    return prisma.auditFirmRequestField.upsert({
        where: { organizationId_slot: { organizationId: ctx.organizationId, slot } },
        create: { organizationId: ctx.organizationId, slot, fieldName: null },
        update: {},
        select: { id: true },
    });
}

/** Add a value to a field's list. */
export async function addFirmRequestFieldValue(
    ctx: OrgContext,
    slot: FirmFieldSlot,
    rawLabel: string,
): Promise<FirmRequestFieldsView> {
    assertAuditFirm(ctx);
    assertManager(ctx);
    const label = cleanLabel(rawLabel);
    const field = await fieldIn(ctx, slot);
    const count = await prisma.auditFirmRequestFieldValue.count({ where: { fieldId: field.id } });
    if (count >= FIRM_FIELD_VALUE_CAP) {
        throw badRequest(`A field holds at most ${FIRM_FIELD_VALUE_CAP} values.`, { reason: 'FIRM_FIELD_VALUE_CAP_REACHED' });
    }
    let valueId: string;
    try {
        const value = await prisma.$transaction(async (tx) =>
            tx.auditFirmRequestFieldValue.create({
                data: {
                    organizationId: ctx.organizationId,
                    fieldId: field.id,
                    valueLabel: label,
                    labelKey: await labelKeyOf(tx, label),
                },
                select: { id: true },
            }),
        );
        valueId = value.id;
    } catch (err) {
        if (isUniqueViolation(err)) labelTaken();
        throw err;
    }
    await audit(ctx, { change: 'VALUE_ADDED', slot, fieldId: field.id, valueId });
    return view(ctx);
}

async function valueOf(ctx: OrgContext, valueId: string) {
    const value = await prisma.auditFirmRequestFieldValue.findFirst({
        where: { id: valueId, organizationId: ctx.organizationId },
        select: { id: true, fieldId: true, retiredAt: true, labelKey: true, field: { select: { slot: true } } },
    });
    if (!value) throw notFound('Value not found');
    return value;
}

/** Rename a value: every request that has it shows the new name. */
export async function renameFirmRequestFieldValue(
    ctx: OrgContext,
    valueId: string,
    rawLabel: string,
): Promise<FirmRequestFieldsView> {
    assertAuditFirm(ctx);
    assertManager(ctx);
    const label = cleanLabel(rawLabel);
    const value = await valueOf(ctx, valueId);
    try {
        await prisma.$transaction(async (tx) =>
            tx.auditFirmRequestFieldValue.update({
                where: { id: value.id },
                data: { valueLabel: label, labelKey: await labelKeyOf(tx, label) },
            }),
        );
    } catch (err) {
        if (isUniqueViolation(err)) labelTaken();
        throw err;
    }
    await audit(ctx, { change: 'VALUE_RENAMED', slot: value.field.slot, fieldId: value.fieldId, valueId });
    return view(ctx);
}

/**
 * Retire a value (no longer offered; requests keep it), or restore it. A
 * restore is refused while another live value has its name.
 */
export async function setFirmRequestFieldValueRetired(
    ctx: OrgContext,
    valueId: string,
    retired: boolean,
): Promise<FirmRequestFieldsView> {
    assertAuditFirm(ctx);
    assertManager(ctx);
    const value = await valueOf(ctx, valueId);
    if ((value.retiredAt !== null) === retired) return view(ctx);
    try {
        await prisma.auditFirmRequestFieldValue.update({
            where: { id: value.id },
            data: { retiredAt: retired ? new Date() : null },
        });
    } catch (err) {
        if (isUniqueViolation(err)) labelTaken();
        throw err;
    }
    await audit(ctx, {
        change: retired ? 'VALUE_RETIRED' : 'VALUE_RESTORED',
        slot: value.field.slot,
        fieldId: value.fieldId,
        valueId,
    });
    return view(ctx);
}
