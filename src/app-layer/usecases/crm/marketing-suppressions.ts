/**
 * CRM suppressions (Inflect Business P09.1): the operator's stop on an
 * address, separate from the person's own consent withdrawal.
 *
 * A suppression is a history of facts per channel and address (its keyed
 * hash, never the address; a hint of its first letter and domain is kept for
 * a list a person can read). The LATEST fact decides: SUPPRESSED stops every
 * campaign reaching the address, whatever any list, segment, import or
 * earlier snapshot says. Anybody who reads CRM records a stop (honouring one
 * is never a privilege, so a key may too) and recording one on an address
 * already stopped answers the existing stop. Only a sales manager, in person,
 * lifts one, naming the stop they read: a stop recorded meanwhile refuses the
 * lift (409 `CRM_SUPPRESSION_LIFT_STALE`). Both acts take a lock per address,
 * and the database holds the same (trigger `crm_suppression_guard`): facts
 * are written once, stamped with the database's clock, and a lift names the
 * latest stop of its address.
 */
import type { CrmContactChannel, CrmSuppressionKind, CrmSuppressionSource, Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest, ConflictError, notFound } from '@/lib/errors/types';
import {
    addressHintOf,
    CRM_SUPPRESSION_LIFT_CODES,
    CRM_SUPPRESSION_MANUAL_CODES,
    type CrmSuppressionLiftCode,
    type CrmSuppressionManualCode,
} from '@/lib/crm/marketing-audience';
import { assertCrm, assertCrmSuppressionReader, assertMayLiftSuppression, isRecordId } from './policy';
import { crmEmailHash, lockCrmContactPointInTx } from './records';
import { readLatestSuppressionByHash, type CrmLatestSuppression } from './marketing-audience';
import { appendOptOutPushInTx } from './marketing-optout-push';

export const CRM_SUPPRESSION_PAGE_MAX = 100;

export interface CrmSuppressionView {
    id: string;
    channel: CrmContactChannel;
    addressHint: string;
    kind: CrmSuppressionKind;
    source: CrmSuppressionSource;
    code: string;
    /** The stop a lift lifted. */
    liftsId: string | null;
    occurredAt: string;
    /** Whether this fact is the latest for its address, so the one that decides. */
    current: boolean;
}

const suppressionSelect = {
    id: true,
    channel: true,
    contactHash: true,
    addressHint: true,
    kind: true,
    source: true,
    suppressionCode: true,
    liftsId: true,
    occurredAt: true,
} satisfies Prisma.CrmSuppressionSelect;

type SuppressionRow = Prisma.CrmSuppressionGetPayload<{ select: typeof suppressionSelect }>;

function viewOf(row: SuppressionRow, current: boolean): CrmSuppressionView {
    return {
        id: row.id,
        channel: row.channel,
        addressHint: row.addressHint,
        kind: row.kind,
        source: row.source,
        code: row.suppressionCode,
        liftsId: row.liftsId,
        occurredAt: row.occurredAt.toISOString(),
        current,
    };
}

/** The address, hashed and hinted; e-mail only in this release. */
function addressOf(channel: unknown, address: unknown): { channel: CrmContactChannel; hash: string; hint: string } {
    if ((channel ?? 'EMAIL') !== 'EMAIL') {
        throw badRequest('Suppressions are kept for e-mail addresses only.', { reason: 'CRM_CAMPAIGN_CHANNEL', field: 'channel' });
    }
    const value = typeof address === 'string' ? address : '';
    const hash = crmEmailHash(value);
    const hint = addressHintOf(value);
    if (!hash || !hint) throw badRequest('That e-mail address is not valid.', { reason: 'CRM_EMAIL_INVALID', field: 'address' });
    return { channel: 'EMAIL', hash, hint };
}

/** Serialise every fact for one address in this workspace (`lockCrmContactPointInTx`). */
export async function lockSuppressionAddressInTx(db: PrismaTx, tenantId: string, channel: CrmContactChannel, hash: string): Promise<void> {
    await lockCrmContactPointInTx(db, tenantId, channel, hash);
}

async function latestOf(db: PrismaTx, tenantId: string, channel: CrmContactChannel, hash: string): Promise<CrmLatestSuppression | null> {
    return (await readLatestSuppressionByHash(db, tenantId, channel, [hash])).get(hash) ?? null;
}

/**
 * Record a stop on an address. Answers `replayed: true` with the stop already
 * in force when the address is stopped.
 */
export async function recordCrmSuppression(
    ctx: RequestContext,
    input: { channel?: CrmContactChannel; address: string; code: CrmSuppressionManualCode | string },
): Promise<{ suppression: CrmSuppressionView; replayed: boolean }> {
    await assertCrm(ctx, 'view', 'CrmSuppression');
    if (!(CRM_SUPPRESSION_MANUAL_CODES as readonly string[]).includes(input.code)) {
        throw badRequest('That is not a suppression code.', { reason: 'CRM_SUPPRESSION_CODE', field: 'code' });
    }
    const { channel, hash, hint } = addressOf(input.channel, input.address);
    return runInTenantContext(ctx, async (db) => {
        await lockSuppressionAddressInTx(db, ctx.tenantId, channel, hash);
        const latest = await latestOf(db, ctx.tenantId, channel, hash);
        if (latest && latest.kind === 'SUPPRESSED') {
            const row = (await db.crmSuppression.findFirst({ where: { tenantId: ctx.tenantId, id: latest.id }, select: suppressionSelect }))!;
            return { suppression: viewOf(row, true), replayed: true };
        }
        const row = await db.crmSuppression.create({
            data: {
                tenantId: ctx.tenantId,
                channel,
                contactHash: hash,
                addressHint: hint,
                kind: 'SUPPRESSED',
                source: 'MANUAL',
                suppressionCode: input.code,
                recordedByUserId: ctx.userId,
            },
            select: suppressionSelect,
        });
        await logEvent(db, ctx, {
            action: 'CRM_SUPPRESSION_RECORDED',
            entityType: 'CrmSuppression',
            entityId: row.id,
            details: 'Address suppressed',
            detailsJson: { category: 'custom', event: 'crm_suppression_recorded', channel, code: input.code, source: 'MANUAL' },
        });
        await appendOptOutPushInTx(db, ctx, { entityType: 'CrmSuppression', entityId: row.id, channel });
        return { suppression: viewOf(row, true), replayed: false };
    });
}

/**
 * A sales manager lifts the stop they read. Refused when it is not the
 * latest fact for its address (a stop recorded or lifted meanwhile).
 */
export async function liftCrmSuppression(
    ctx: RequestContext,
    suppressionId: string,
    input: { code: CrmSuppressionLiftCode | string },
): Promise<CrmSuppressionView> {
    await assertMayLiftSuppression(ctx, isRecordId(suppressionId) ? suppressionId : '-');
    if (!(CRM_SUPPRESSION_LIFT_CODES as readonly string[]).includes(input.code)) {
        throw badRequest('That is not a reason to lift a suppression.', { reason: 'CRM_SUPPRESSION_LIFT_CODE', field: 'code' });
    }
    const missing = () => notFound('Suppression not found.', { reason: 'CRM_SUPPRESSION_NOT_FOUND' });
    if (!isRecordId(suppressionId)) throw missing();
    return runInTenantContext(ctx, async (db) => {
        const stop = await db.crmSuppression.findFirst({ where: { tenantId: ctx.tenantId, id: suppressionId }, select: suppressionSelect });
        if (!stop) throw missing();
        if (stop.kind !== 'SUPPRESSED') {
            throw badRequest('Only a suppression can be lifted.', { reason: 'CRM_SUPPRESSION_NOT_A_STOP' });
        }
        await lockSuppressionAddressInTx(db, ctx.tenantId, stop.channel, stop.contactHash);
        const latest = await latestOf(db, ctx.tenantId, stop.channel, stop.contactHash);
        if (!latest || latest.id !== stop.id) {
            throw new ConflictError('This address’s suppressions changed meanwhile. Reload them.', { reason: 'CRM_SUPPRESSION_LIFT_STALE' });
        }
        const row = await db.crmSuppression.create({
            data: {
                tenantId: ctx.tenantId,
                channel: stop.channel,
                contactHash: stop.contactHash,
                addressHint: stop.addressHint,
                kind: 'LIFTED',
                source: 'MANUAL',
                suppressionCode: input.code,
                liftsId: stop.id,
                recordedByUserId: ctx.userId,
            },
            select: suppressionSelect,
        });
        await logEvent(db, ctx, {
            action: 'CRM_SUPPRESSION_LIFTED',
            entityType: 'CrmSuppression',
            entityId: row.id,
            details: 'Address suppression lifted',
            detailsJson: {
                category: 'custom',
                event: 'crm_suppression_lifted',
                channel: stop.channel,
                liftsId: stop.id,
                liftedCode: stop.suppressionCode,
                code: input.code,
            },
        });
        await appendOptOutPushInTx(db, ctx, { entityType: 'CrmSuppression', entityId: row.id, channel: stop.channel });
        return viewOf(row, true);
    });
}

/** Whether an address is suppressed now, and by which fact. */
export async function checkCrmSuppression(
    ctx: RequestContext,
    input: { channel?: CrmContactChannel; address: string },
): Promise<{ suppressed: boolean; latest: CrmSuppressionView | null }> {
    await assertCrm(ctx, 'view', 'CrmSuppression');
    const { channel, hash } = addressOf(input.channel, input.address);
    return runInTenantContext(ctx, async (db) => {
        const latest = await latestOf(db, ctx.tenantId, channel, hash);
        if (!latest) return { suppressed: false, latest: null };
        const row = (await db.crmSuppression.findFirst({ where: { tenantId: ctx.tenantId, id: latest.id }, select: suppressionSelect }))!;
        return { suppressed: latest.kind === 'SUPPRESSED', latest: viewOf(row, true) };
    });
}

/** The suppression facts, newest first; `current` says which decide. */
export async function listCrmSuppressions(
    ctx: RequestContext,
    query: { currentOnly?: boolean; cursor?: string; limit?: number } = {},
): Promise<{ items: CrmSuppressionView[]; nextCursor: string | null }> {
    await assertCrmSuppressionReader(ctx);
    const take = Math.max(1, Math.min(CRM_SUPPRESSION_PAGE_MAX, Math.trunc(query.limit ?? 50)));
    return runInTenantContext(ctx, async (db) => {
        const rows = await db.crmSuppression.findMany({
            where: { tenantId: ctx.tenantId, ...(query.currentOnly ? { kind: 'SUPPRESSED' as const } : {}) },
            orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }],
            take: take + 1,
            ...(query.cursor && isRecordId(query.cursor) ? { cursor: { id: query.cursor }, skip: 1 } : {}),
            select: suppressionSelect,
        });
        const page = rows.slice(0, take);
        const hashes = [...new Set(page.map((r) => r.contactHash))];
        const latest = await readLatestSuppressionByHash(db, ctx.tenantId, 'EMAIL', hashes);
        const items = page.map((r) => viewOf(r, latest.get(r.contactHash)?.id === r.id));
        return {
            items: query.currentOnly ? items.filter((i) => i.current) : items,
            nextCursor: rows.length > take ? page[page.length - 1].id : null,
        };
    });
}
