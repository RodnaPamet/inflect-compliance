/**
 * Whether one person may both prepare and approve a bank match, and undo one
 * (Inflect Business P20; owner decision, 2026-12-22).
 *
 * Two people is where every workspace starts: no row means two. An
 * administrator who may approve in ERP switches it, in person and naming the
 * version they read, and may switch it back. Every change is audited with
 * what it was and what it became.
 *
 * What one person did alone while it was on says so on the match and on the
 * reversal's journal, and stays so when the setting is off again. The
 * database holds the same rule: it admits an act by one person only while
 * this row allows it, reading the row under a share lock.
 *
 * It is about bank matches alone. Every other restricted journal, statutory
 * package and correction keeps its own rule.
 *
 * @module usecases/erp/bank-approval-setting
 */
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest } from '@/lib/errors/types';
import { assertErpPerson, erpStaleVersion } from './policy';

export interface ErpBankApprovalSettingView {
    /** One person may prepare and approve a bank match, and undo one. */
    onePersonMayDecide: boolean;
    /** 0 until an administrator first changes it. */
    version: number;
    changedByUserId: string | null;
    changedAt: Date | null;
}

async function readSetting(db: PrismaTx, ctx: RequestContext): Promise<ErpBankApprovalSettingView> {
    const row = await db.erpBankApprovalSetting.findUnique({
        where: { tenantId: ctx.tenantId }, select: { onePersonMayDecide: true, version: true, changedByUserId: true, updatedAt: true },
    });
    if (!row) return { onePersonMayDecide: false, version: 0, changedByUserId: null, changedAt: null };
    return { onePersonMayDecide: row.onePersonMayDecide, version: row.version, changedByUserId: row.changedByUserId, changedAt: row.updatedAt };
}

/** The setting now, for a read: what a screen offers. */
export async function onePersonMayDecideBankMatches(db: PrismaTx, ctx: RequestContext): Promise<boolean> {
    return (await readSetting(db, ctx)).onePersonMayDecide;
}

/** The setting for an act, held as it is until the act commits. */
export async function holdOnePersonBankRule(db: PrismaTx, ctx: RequestContext): Promise<boolean> {
    const rows = await db.$queryRaw<Array<{ allowed: boolean }>>`SELECT erp_bank_one_person_allowed(${ctx.tenantId}) AS allowed`;
    return rows[0]?.allowed === true;
}

export async function getErpBankApprovalSetting(ctx: RequestContext): Promise<ErpBankApprovalSettingView> {
    await assertErpPerson(ctx, 'accounting_approve', 'ErpBankApprovalSetting', ctx.tenantId);
    return runInTenantContext(ctx, (db) => readSetting(db, ctx));
}

/** Switch it, naming the version read. Saying what already holds changes nothing. */
export async function setErpBankApprovalSetting(ctx: RequestContext, input: { onePersonMayDecide: boolean; expectedVersion: number }): Promise<ErpBankApprovalSettingView> {
    await assertErpPerson(ctx, 'accounting_approve', 'ErpBankApprovalSetting', ctx.tenantId);
    if (typeof input.onePersonMayDecide !== 'boolean') throw badRequest('Say whether one person may do both.', { reason: 'ERP_FIELD_INVALID', field: 'onePersonMayDecide' });
    return runInTenantContext(ctx, async (db) => {
        const before = await readSetting(db, ctx);
        if (before.onePersonMayDecide === input.onePersonMayDecide) return before;
        if (before.version !== input.expectedVersion) throw erpStaleVersion('setting', before);
        const changedByUserId = ctx.userId as string;
        const written = before.version === 0
            ? await db.erpBankApprovalSetting.createMany({ data: [{ tenantId: ctx.tenantId, onePersonMayDecide: input.onePersonMayDecide, changedByUserId }], skipDuplicates: true })
            : await db.erpBankApprovalSetting.updateMany({
                where: { tenantId: ctx.tenantId, version: before.version }, data: { onePersonMayDecide: input.onePersonMayDecide, changedByUserId, version: before.version + 1 },
            });
        const after = await readSetting(db, ctx);
        if (written.count !== 1) throw erpStaleVersion('setting', after);
        await logEvent(db, ctx, {
            action: 'ERP_BANK_APPROVAL_SETTING_CHANGED', entityType: 'ErpBankApprovalSetting', entityId: ctx.tenantId,
            detailsJson: {
                category: 'custom', event: 'erp_bank_approval_setting_changed',
                before: { onePersonMayDecide: before.onePersonMayDecide }, after: { onePersonMayDecide: after.onePersonMayDecide }, version: after.version,
            },
        });
        return after;
    });
}
