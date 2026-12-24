/**
 * ERP's policy for the books (Inflect Business P14): who may do what with
 * ERP's master records, book settings, filing register and routing.
 *
 * Every usecase calls `erpGate` first: the caller can read, and the
 * workspace holds ERP now (404 otherwise, the same answer as an unknown
 * route). Then one key of the `erp_accounting` domain, which
 * `withHeldModules` has already switched off where ERP is not held. A refusal
 * about WHO acts writes a hash-chained `AUTHZ_DENIED` row before it throws.
 *
 * The keys:
 * - `view` reads the records and the books;
 * - `records_manage` keeps customers, suppliers, items, units and mappings;
 * - `accounting_manage` is the accountant: books, periods, policies, routes;
 * - `accounting_approve` approves what the accountant drafted, never their
 *   own draft, and only as a person;
 * - `filings_manage` keeps the НАП authority register, only as a person.
 *
 * The stockroom and purchasing (P25) are a second desk with its own domain,
 * `erp_inventory`, asked through `assertErpInventory`: `view` reads,
 * `warehouse` moves stock, `purchasing` buys, `sales` writes and confirms
 * sales orders (a person's alone), `manage` keeps the master data, and
 * `approve` approves what somebody else drafted. Somebody who only handles
 * goods reads orders without their prices (`seesPurchasePrices`,
 * `seesSalesPrices`): a price not theirs to read is null and the answer says
 * `pricesShown: false`, never zero.
 *
 * Payroll stays the restricted `erp.payroll_view` key (P22), which no role
 * carries. So does the bank: everything about a bank account (P20) also takes
 * `erp.bank_view` (`assertErpBank`).
 */
import { createHash } from 'node:crypto';
import type { RequestContext } from '@/app-layer/types';
import { assertCanRead } from '@/app-layer/policies/common';
import { assertTenantHoldsModule } from '@/lib/server/module-grants.server';
import { appendAuditEntry } from '@/lib/audit';
import { badRequest, ConflictError, forbidden } from '@/lib/errors/types';
import { canonicalJson } from '@/lib/canonical-json';

export type ErpAccountingKey = 'view' | 'records_manage' | 'accounting_manage' | 'accounting_approve' | 'filings_manage';

/** Page size bounds for every ERP list. */
export const ERP_PAGE_DEFAULT = 50;
export const ERP_PAGE_MAX = 100;

/** Record a refusal of an ERP act as an `AUTHZ_DENIED` row; never fails the caller. */
export async function recordErpDenial(ctx: RequestContext, entity: string, entityId: string, reason: string): Promise<void> {
    await appendAuditEntry({
        tenantId: ctx.tenantId,
        userId: ctx.userId,
        actorType: ctx.actorType ?? 'USER',
        entity,
        entityId,
        action: 'AUTHZ_DENIED',
        requestId: ctx.requestId,
        detailsJson: { category: 'access', event: 'authz_denied', reason },
        metadataJson: { role: ctx.role, reason },
    }).catch(() => undefined);
}

/** The caller can read and the workspace holds ERP. */
export async function erpGate(ctx: RequestContext): Promise<void> {
    assertCanRead(ctx);
    await assertTenantHoldsModule(ctx, 'ERP');
}

/** Whether the context holds `erp_accounting.<key>`. */
export function holdsErpKey(ctx: RequestContext, key: ErpAccountingKey): boolean {
    return ctx.appPermissions?.erp_accounting?.[key] === true;
}

/** The workspace holds ERP and the context holds `erp_accounting.<key>`. */
export async function assertErp(ctx: RequestContext, key: ErpAccountingKey, entity = 'ErpRecord', entityId = '-'): Promise<void> {
    await erpGate(ctx);
    if (!holdsErpKey(ctx, key)) {
        const reason = `ERP_${key.toUpperCase()}_REQUIRED`;
        await recordErpDenial(ctx, entity, entityId, reason);
        throw forbidden('You do not have permission to do this in ERP.', { reason });
    }
}

/** A person acting in a session: never an API key, an agent or a job. */
export function isErpPerson(ctx: RequestContext): boolean {
    return !ctx.apiKeyId && !ctx.agentId && !!ctx.userId && (ctx.actorType ?? 'USER') === 'USER';
}

/** `assertErp`, then the caller must be a person (`ERP_PERSON_REQUIRED`). */
export async function assertErpPerson(ctx: RequestContext, key: ErpAccountingKey, entity = 'ErpRecord', entityId = '-'): Promise<void> {
    await assertErp(ctx, key, entity, entityId);
    if (!isErpPerson(ctx)) {
        await recordErpDenial(ctx, entity, entityId, 'ERP_PERSON_REQUIRED');
        throw forbidden('Only a person signed in can do this.', { reason: 'ERP_PERSON_REQUIRED' });
    }
}

/**
 * The restricted bank key (P20; U20) beside `erp_accounting.<key>`. No role,
 * API key or agent grant carries `erp.bank_view`: an OWNER gives it to a
 * person.
 */
export async function assertErpBank(ctx: RequestContext, key: ErpAccountingKey, entity = 'ErpBankAccount', entityId = '-'): Promise<void> {
    await assertErp(ctx, key, entity, entityId);
    if (ctx.appPermissions?.erp?.bank_view !== true) {
        await recordErpDenial(ctx, entity, entityId, 'ERP_BANK_VIEW_REQUIRED');
        throw forbidden('You do not have access to bank data.', { reason: 'ERP_BANK_VIEW_REQUIRED' });
    }
}

/** `assertErpBank`, then the caller must be a person. */
export async function assertErpBankPerson(ctx: RequestContext, key: ErpAccountingKey, entity = 'ErpBankAccount', entityId = '-'): Promise<void> {
    await assertErpBank(ctx, key, entity, entityId);
    if (!isErpPerson(ctx)) {
        await recordErpDenial(ctx, entity, entityId, 'ERP_PERSON_REQUIRED');
        throw forbidden('Only a person signed in can do this.', { reason: 'ERP_PERSON_REQUIRED' });
    }
}

/**
 * The restricted treasury key (P21; U20) beside `erp_accounting.<key>`: who is
 * paid, from where, and what cash there is. Like the bank key, no role, API key
 * or agent grant carries it.
 */
export async function assertErpTreasury(ctx: RequestContext, key: ErpAccountingKey, entity = 'ErpPaymentBatch', entityId = '-'): Promise<void> {
    await assertErp(ctx, key, entity, entityId);
    if (ctx.appPermissions?.erp?.treasury_view !== true) {
        await recordErpDenial(ctx, entity, entityId, 'ERP_TREASURY_VIEW_REQUIRED');
        throw forbidden('You do not have access to payments and cash.', { reason: 'ERP_TREASURY_VIEW_REQUIRED' });
    }
}

/** `assertErpTreasury`, then the caller must be a person. */
export async function assertErpTreasuryPerson(ctx: RequestContext, key: ErpAccountingKey, entity = 'ErpPaymentBatch', entityId = '-'): Promise<void> {
    await assertErpTreasury(ctx, key, entity, entityId);
    if (!isErpPerson(ctx)) {
        await recordErpDenial(ctx, entity, entityId, 'ERP_PERSON_REQUIRED');
        throw forbidden('Only a person signed in can do this.', { reason: 'ERP_PERSON_REQUIRED' });
    }
}

/** Whether the caller may read who a payroll payment pays (U20). */
export function mayReadPayrollPayments(ctx: RequestContext): boolean {
    return ctx.appPermissions?.erp?.payroll_view === true;
}

/** The stockroom's and purchasing's keys (P25), in the `erp_inventory` domain. */
export type ErpInventoryKey = 'view' | 'warehouse' | 'purchasing' | 'sales' | 'manage' | 'approve';

/** Whether the context holds `erp_inventory.<key>`. */
export function holdsErpInventoryKey(ctx: RequestContext, key: ErpInventoryKey): boolean {
    return ctx.appPermissions?.erp_inventory?.[key] === true;
}

// ─── Who reads a price ────────────────────────────────────────────────────

/**
 * Whoever reads the books or holds one of `reads` sees the prices; so does a
 * plain reader, who holds none of `hands`. What is left is somebody who only
 * handles the goods or the other side's orders.
 *
 * While ERP is held read-only every key but the views is off, so holding none
 * of `hands` says nothing about the person's role. Only the built-in auditor
 * is told from a stockroom role then, and anybody else reads no price unless
 * they read the books.
 */
function seesPrices(ctx: RequestContext, reads: readonly ErpInventoryKey[], hands: readonly ErpInventoryKey[]): boolean {
    if (holdsErpKey(ctx, 'view') || reads.some((k) => holdsErpInventoryKey(ctx, k))) return true;
    if (ctx.readOnlyModules?.includes('ERP')) return !ctx.apiKeyId && ctx.role === 'AUDITOR' && ctx.membershipRole === 'AUDITOR';
    return !hands.some((k) => holdsErpInventoryKey(ctx, k));
}

/** Whether what suppliers charge is theirs to read: who buys, approves, runs the stockroom's set-up or reads the books. */
export function seesPurchasePrices(ctx: RequestContext): boolean {
    return seesPrices(ctx, ['purchasing', 'approve', 'manage'], ['warehouse', 'sales']);
}

/** Whether what customers are charged is theirs to read: who sells, approves, runs the stockroom's set-up or reads the books. */
export function seesSalesPrices(ctx: RequestContext): boolean {
    return seesPrices(ctx, ['sales', 'approve', 'manage'], ['warehouse', 'purchasing']);
}

/** The workspace holds ERP and the context holds `erp_inventory.<key>`. */
export async function assertErpInventory(ctx: RequestContext, key: ErpInventoryKey, entity = 'ErpRecord', entityId = '-'): Promise<void> {
    await erpGate(ctx);
    if (!holdsErpInventoryKey(ctx, key)) {
        const reason = `ERP_INVENTORY_${key.toUpperCase()}_REQUIRED`;
        await recordErpDenial(ctx, entity, entityId, reason);
        throw forbidden('You do not have permission to do this in ERP.', { reason });
    }
}

/** `assertErpInventory`, then the caller must be a person (`ERP_PERSON_REQUIRED`). */
export async function assertErpInventoryPerson(ctx: RequestContext, key: ErpInventoryKey, entity = 'ErpRecord', entityId = '-'): Promise<void> {
    await assertErpInventory(ctx, key, entity, entityId);
    if (!isErpPerson(ctx)) {
        await recordErpDenial(ctx, entity, entityId, 'ERP_PERSON_REQUIRED');
        throw forbidden('Only a person signed in can do this.', { reason: 'ERP_PERSON_REQUIRED' });
    }
}

/** A record id as the API accepts it. */
export function isErpRecordId(value: unknown): value is string {
    return typeof value === 'string' && value.length >= 1 && value.length <= 64;
}

/** A page size clamped to the list bounds. */
export function erpPageSize(asked: number | undefined): number {
    if (asked === undefined || !Number.isFinite(asked)) return ERP_PAGE_DEFAULT;
    return Math.max(1, Math.min(ERP_PAGE_MAX, Math.floor(asked)));
}

/** The refusal for a write naming a version that is no longer current. */
export function erpStaleVersion(entity: string, latest: unknown): ConflictError {
    return new ConflictError(`This ${entity} changed since it was read. Read it again and repeat the change.`, {
        reason: 'ERP_STALE_VERSION',
        latest,
    });
}

/** SHA-256 hex of the canonical JSON of a value: a command's fingerprint. */
export function erpFingerprint(value: unknown): string {
    return createHash('sha256').update(canonicalJson(value), 'utf8').digest('hex');
}

/** A command id as accepted: 8..200 characters. */
export function assertErpCommandId(commandId: unknown): string {
    if (typeof commandId !== 'string' || commandId.length < 8 || commandId.length > 200) {
        throw badRequest('A command id of 8 to 200 characters is required.', { reason: 'ERP_COMMAND_ID_REQUIRED' });
    }
    return commandId;
}
