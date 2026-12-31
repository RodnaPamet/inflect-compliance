/**
 * Request schemas for ERP's stock value and its Audit export (Inflect
 * Business P26). Strict: a `tenantId`, a status, a worked-out value or an
 * approver in a body is a 400, never ignored. Amounts are decimal text, in
 * euro; the usecases read them and refuse what is not one.
 */
import { z } from 'zod';
import { COSTING_CLOSED_CODES } from '@/app-layer/usecases/erp/costing/support';
import {
    ERP_ADJUSTMENT_KINDS, ERP_ADJUSTMENT_LINES_MAX, ERP_COST_HOLD_CODES, ERP_COST_METHODS, ERP_SHARE_BASES, ERP_VALUE_EFFECTS,
} from '@/lib/erp/costing/contract';

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const periodCode = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
const id = z.string().min(1).max(64);
const commandId = z.string().min(8).max(200);
const expectedVersion = z.number().int().min(1);
const account = z.string().min(1).max(40);
const sha256 = z.string().regex(/^[0-9a-f]{64}$/);
const amount = z.string().min(1).max(24);
const closedCode = z.enum(COSTING_CLOSED_CODES);
const pageSize = z.coerce.number().int().min(1).max(200).optional();
const cursor = z.string().min(1).max(100).optional();
const before = z.coerce.number().int().min(1).max(2_147_483_647).optional();
const search = z.string().max(100).optional();

// ─── How a company values its stock ───────────────────────────────────────

export const ErpWarehouseBookBody = z.object({ warehouseId: id }).strict();
export const ErpCostClassBody = z.object({ code: z.string().min(1).max(40), label: z.string().min(1).max(160) }).strict();
export const ErpCostClassChangeBody = z.object({ expectedVersion, label: z.string().min(1).max(160).optional(), active: z.boolean().optional() }).strict();
export const ErpItemCostClassBody = z.object({ itemIds: z.array(id).min(1).max(500) }).strict();
export const ErpCostPolicyBody = z
    .object({
        commandId, costClassId: id.nullish(), effectiveFrom: day, costMethod: z.enum(ERP_COST_METHODS), inventoryAccount: account, costOfSalesAccount: account, receivedAccount: account, gainAccount: account,
        lossAccount: account, writeDownAccount: account,
    })
    .strict();
/** An approval names the exact content it read. */
export const ErpCostDecisionBody = z.object({ expectedVersion, contentHash: sha256 }).strict();
export const ErpCostCloseBody = z.object({ expectedVersion, closedCode }).strict();

// ─── Costs and changes a person states ────────────────────────────────────

export const ErpCostAdjustmentBody = z
    .object({
        commandId, kind: z.enum(ERP_ADJUSTMENT_KINDS), day, causeCode: z.string().min(1).max(40), amount: amount.optional(), shareBasis: z.enum(ERP_SHARE_BASES).optional(), otherAccount: account.nullish(),
        evidenceReference: z.string().min(1).max(120), evidenceSha256: sha256.nullish(), lines: z.array(z.object({ targetId: id, amount: amount.optional() }).strict()).min(1).max(ERP_ADJUSTMENT_LINES_MAX),
    })
    .strict();

// ─── Reading ──────────────────────────────────────────────────────────────

export const ErpStockValueQuery = z
    .object({ warehouseId: id.optional(), q: search, costMethod: z.enum(ERP_COST_METHODS).optional(), empty: z.enum(['true', 'false']).optional(), cursor, pageSize })
    .strict()
    .transform(({ empty, ...query }) => ({ ...query, includeEmpty: empty === 'true' }));
export const ErpValueEntryQuery = z.object({ poolId: id.optional(), warehouseId: id.optional(), batchId: id.optional(), effect: z.enum(ERP_VALUE_EFFECTS).optional(), beforeNo: before, pageSize }).strict();
export const ErpValueBatchQuery = z.object({ beforeNo: before, pageSize }).strict();
export const ErpCostHoldQuery = z.object({ warehouseId: id.optional(), holdCode: z.enum(ERP_COST_HOLD_CODES).optional(), cursor, pageSize }).strict();
export const ErpCostedReceiptQuery = z.object({ warehouseId: id.optional(), q: search, beforeNo: before, pageSize }).strict();
export const ErpCostAdjustmentQuery = z.object({ status: z.enum(['PREPARED', 'APPROVED', 'REJECTED']).optional(), beforeNo: before, pageSize }).strict();
export const ErpCostAdjustmentLinesQuery = z.object({ afterLine: z.coerce.number().int().min(0).max(ERP_ADJUSTMENT_LINES_MAX).optional(), pageSize }).strict();
export const ErpStockReconciliationQuery = z.object({ periodCode, warehouseId: id.optional(), cursor, pageSize }).strict();
export const ErpGoodsNotBilledQuery = z.object({ asOf: day.optional(), cursor, pageSize }).strict();

// ─── The Audit export ─────────────────────────────────────────────────────

const exportRef = z.string().min(1).max(120);
export const ErpStockExportBody = z
    .object({ commandId, startsOn: day, endsOn: day, warehouseIds: z.array(id).min(1).max(200).optional(), auditRef: exportRef, clientRef: exportRef, requestRef: exportRef, revisionOf: id.optional() })
    .strict();
/** An approval names the exact manifest it read. */
export const ErpStockExportApproveBody = z.object({ expectedVersion, manifestSha256: sha256 }).strict();
export const ErpStockExportListQuery = z.object({ beforeNumber: before, limit: pageSize }).strict();
