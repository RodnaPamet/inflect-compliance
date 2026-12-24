/**
 * ERP's explicit mappings to CRM records (Inflect Business P14.1). ERP reaches
 * a CRM account or product ONLY through a mapping a person or key wrote here:
 * it reads no CRM table and imports no CRM code, so ERP runs alone in a
 * workspace without CRM, and the CRM id is stored as given.
 *
 * One mapping is EFFECTIVE per CRM record, per ERP customer and per ERP item
 * (partial uniques). A mapping is REPLACED or UNLINKED, never rewritten or
 * deleted (trigger; no DELETE for `app_user`). A command id replays the first
 * answer for the same input and is a 409 for any other.
 */
import type { ErpCrmMappingEntity, Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest, ConflictError, notFound } from '@/lib/errors/types';
import { assertErp, assertErpCommandId, erpFingerprint, isErpRecordId } from './policy';

const mappingSelect = {
    id: true, crmEntity: true, crmRecordId: true, customerId: true, itemId: true, state: true,
    replacesMappingId: true, createdAt: true, endedAt: true,
} satisfies Prisma.ErpCrmMappingSelect;

export type ErpCrmMappingView = Prisma.ErpCrmMappingGetPayload<{ select: typeof mappingSelect }>;

export interface ErpCrmMappingInput {
    commandId: string;
    crmEntity: ErpCrmMappingEntity;
    crmRecordId: string;
    /** The ERP customer (CRM_ACCOUNT) or item (CRM_PRODUCT) the CRM record maps to. */
    erpRecordId: string;
    /** The mapping in force this one replaces; required when one is in force. */
    replacesMappingId?: string | null;
}

async function readTarget(db: PrismaTx, tenantId: string, entity: ErpCrmMappingEntity, id: string): Promise<void> {
    const found = entity === 'CRM_ACCOUNT'
        ? await db.erpCustomer.findFirst({ where: { tenantId, id }, select: { id: true } })
        : await db.erpItem.findFirst({ where: { tenantId, id }, select: { id: true } });
    if (!found) throw notFound('That ERP record is not in this workspace.');
}

/** Map a CRM record to an ERP customer or item, or replace the mapping in force. */
export async function mapErpCrmRecord(ctx: RequestContext, input: ErpCrmMappingInput): Promise<{ mapping: ErpCrmMappingView; replayed: boolean }> {
    await assertErp(ctx, 'records_manage', 'ErpCrmMapping');
    const commandId = assertErpCommandId(input.commandId);
    if (input.crmEntity !== 'CRM_ACCOUNT' && input.crmEntity !== 'CRM_PRODUCT') {
        throw badRequest('A mapping names a CRM account or a CRM product.', { reason: 'ERP_FIELD_INVALID', field: 'crmEntity' });
    }
    if (!isErpRecordId(input.crmRecordId) || !isErpRecordId(input.erpRecordId)) {
        throw badRequest('A mapping names a CRM record and an ERP record.', { reason: 'ERP_FIELD_INVALID' });
    }
    const fingerprint = erpFingerprint({
        actor: ctx.userId ?? ctx.apiKeyId ?? null,
        crmEntity: input.crmEntity,
        crmRecordId: input.crmRecordId,
        erpRecordId: input.erpRecordId,
        replacesMappingId: input.replacesMappingId ?? null,
    });
    const target = input.crmEntity === 'CRM_ACCOUNT' ? { customerId: input.erpRecordId } : { itemId: input.erpRecordId };
    return runInTenantContext(ctx, async (db) => {
        await db.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))', `erp-crm-mapping:${ctx.tenantId}`);
        const prior = await db.erpCrmMapping.findFirst({
            where: { tenantId: ctx.tenantId, commandId },
            select: { ...mappingSelect, commandFingerprint: true },
        });
        if (prior) {
            if (prior.commandFingerprint !== fingerprint) {
                throw new ConflictError('This command id was used for another change.', { reason: 'ERP_COMMAND_REUSED' });
            }
            const { commandFingerprint: _f, ...mapping } = prior;
            return { mapping, replayed: true };
        }
        await readTarget(db, ctx.tenantId, input.crmEntity, input.erpRecordId);
        const inForce = await db.erpCrmMapping.findMany({
            where: {
                tenantId: ctx.tenantId,
                state: 'EFFECTIVE',
                OR: [{ crmEntity: input.crmEntity, crmRecordId: input.crmRecordId }, target],
            },
            select: mappingSelect,
            take: 3,
        });
        const replaces = input.replacesMappingId ?? null;
        const others = inForce.filter((m) => m.id !== replaces);
        if (others.length > 0) {
            throw new ConflictError('Another mapping is in force for this CRM or ERP record. Name it to replace it.', {
                reason: 'ERP_CRM_MAPPING_CHANGED',
                current: others,
            });
        }
        if (replaces) {
            if (!inForce.some((m) => m.id === replaces)) {
                throw new ConflictError('The mapping named is no longer in force.', { reason: 'ERP_CRM_MAPPING_CHANGED', current: inForce });
            }
            const ended = await db.erpCrmMapping.updateMany({
                where: { tenantId: ctx.tenantId, id: replaces, state: 'EFFECTIVE' },
                data: { state: 'REPLACED', endedAt: new Date(), endedByUserId: ctx.userId ?? null },
            });
            if (ended.count !== 1) {
                throw new ConflictError('The mapping named is no longer in force.', { reason: 'ERP_CRM_MAPPING_CHANGED', current: [] });
            }
        }
        const mapping = await db.erpCrmMapping.create({
            data: {
                tenantId: ctx.tenantId,
                crmEntity: input.crmEntity,
                crmRecordId: input.crmRecordId,
                ...target,
                replacesMappingId: replaces,
                commandId,
                commandFingerprint: fingerprint,
                createdByUserId: ctx.userId ?? null,
            },
            select: mappingSelect,
        });
        await logEvent(db, ctx, {
            action: 'ERP_CRM_MAPPING_CREATED', entityType: 'ErpCrmMapping', entityId: mapping.id,
            detailsJson: { category: 'custom', event: 'erp_crm_mapping_created', crmEntity: mapping.crmEntity, replacesMappingId: replaces },
        });
        return { mapping, replayed: false };
    });
}

/** End a mapping in force. Unlinking twice answers the ended mapping. */
export async function unlinkErpCrmMapping(ctx: RequestContext, mappingId: string): Promise<ErpCrmMappingView> {
    await assertErp(ctx, 'records_manage', 'ErpCrmMapping', mappingId);
    if (!isErpRecordId(mappingId)) throw notFound('Mapping not found.');
    return runInTenantContext(ctx, async (db) => {
        // The lock a new mapping takes: a replacement and an unlink never both end one.
        await db.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))', `erp-crm-mapping:${ctx.tenantId}`);
        const where = { tenantId: ctx.tenantId, id: mappingId };
        const current = await db.erpCrmMapping.findFirst({ where, select: mappingSelect });
        if (!current) throw notFound('Mapping not found.');
        if (current.state !== 'EFFECTIVE') return current;
        const endedAt = new Date();
        const ended = await db.erpCrmMapping.updateMany({
            where: { tenantId: ctx.tenantId, id: mappingId, state: 'EFFECTIVE' },
            data: { state: 'UNLINKED', endedAt, endedByUserId: ctx.userId ?? null },
        });
        if (ended.count !== 1) return db.erpCrmMapping.findFirstOrThrow({ where, select: mappingSelect });
        await logEvent(db, ctx, {
            action: 'ERP_CRM_MAPPING_UNLINKED', entityType: 'ErpCrmMapping', entityId: mappingId,
            detailsJson: { category: 'custom', event: 'erp_crm_mapping_unlinked', crmEntity: current.crmEntity },
        });
        return { ...current, state: 'UNLINKED', endedAt };
    });
}

/** The mapping in force for a CRM record, or null: how a CRM handoff finds its ERP customer or item. */
export async function erpRecordForCrmInTx(db: PrismaTx, tenantId: string, crmEntity: ErpCrmMappingEntity, crmRecordId: string) {
    return db.erpCrmMapping.findFirst({
        where: { tenantId, crmEntity, crmRecordId, state: 'EFFECTIVE' },
        select: mappingSelect,
    });
}

export async function listErpCrmMappings(ctx: RequestContext, query: { crmEntity?: ErpCrmMappingEntity; includeEnded?: boolean } = {}) {
    await assertErp(ctx, 'view', 'ErpCrmMapping');
    return runInTenantContext(ctx, (db) =>
        db.erpCrmMapping.findMany({
            where: {
                tenantId: ctx.tenantId,
                ...(query.crmEntity ? { crmEntity: query.crmEntity } : {}),
                ...(query.includeEnded ? {} : { state: 'EFFECTIVE' }),
            },
            orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
            take: 200,
            select: mappingSelect,
        }),
    );
}
