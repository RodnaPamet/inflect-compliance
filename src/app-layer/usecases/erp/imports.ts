/**
 * ERP's master-record import (Inflect Business P14.1): customers, suppliers or
 * items as structured lines, one kind per import.
 *
 * - An import key replays: the same key with the same lines and the same
 *   person returns the stored batch (`replayed`), any other is 409
 *   `ERP_IMPORT_KEY_REUSED`.
 * - An import never overwrites. Each line is CREATED, UNCHANGED (the record
 *   is already here, matched by a live registration number or an SKU, with
 *   the same name), CONFLICT (a record holds the number or SKU under another
 *   name, a possible duplicate by name, a supplier matching a Vendor that the
 *   line neither links nor disclaims), or REFUSED (the line does not read).
 * - Every line is decided before anything is written, so a database refusal
 *   can never leave part of a file behind; two lines of one file claiming one
 *   number or SKU are a CONFLICT on the second.
 * - The batch and its outcomes are written once (trigger). Outcomes name line
 *   numbers, codes and record ids only: no name is stored twice.
 */
import type { ErpImportKind, Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest, ConflictError, isAppError } from '@/lib/errors/types';
import { assertErp, erpFingerprint } from './policy';
import {
    erpItemFields, erpPartyFields, erpRegistrationFields, erpSupplierFields, insertErpCustomerInTx, insertErpItemInTx,
    insertErpRegistrationInTx, insertErpSupplierInTx, liveRegistrationHolder, lockErpMasterRecords,
    matchingVendorIds, readErpVendorNames, type ErpVendorNames,
    type ErpItemInput, type ErpSupplierInput, type ErpTaxRegistrationInput,
} from './master-records';

export const ERP_IMPORT_MAX_LINES = 1000;

export type ErpImportOutcomeKind = 'CREATED' | 'UNCHANGED' | 'CONFLICT' | 'REFUSED';

export interface ErpImportOutcome {
    line: number;
    outcome: ErpImportOutcomeKind;
    code?: string;
    recordId?: string;
}

export interface ErpPartyImportLine extends ErpSupplierInput {
    registrations?: ErpTaxRegistrationInput[];
}

export interface ErpImportInput {
    importKey: string;
    importKind: ErpImportKind;
    lines: Array<ErpPartyImportLine | ErpItemInput>;
}

export interface ErpImportResult {
    batchId: string;
    replayed: boolean;
    lineCount: number;
    counts: Record<ErpImportOutcomeKind, number>;
    outcomes: ErpImportOutcome[];
}

function codeOf(err: unknown): string {
    if (isAppError(err)) {
        const details = (err as { details?: { reason?: unknown } }).details;
        if (details && typeof details.reason === 'string') return details.reason;
    }
    return 'ERP_IMPORT_LINE_UNREADABLE';
}

type PlannedParty = {
    line: number;
    fields: ReturnType<typeof erpSupplierFields>;
    input: ErpPartyImportLine;
    registrations: Array<ReturnType<typeof erpRegistrationFields>>;
};

async function decidePartyLine(
    db: PrismaTx, ctx: RequestContext, kind: 'CUSTOMERS' | 'SUPPLIERS', planned: PlannedParty, seen: Set<string>,
    vendorNames: ErpVendorNames,
): Promise<ErpImportOutcome | null> {
    const { line, fields, input, registrations } = planned;
    for (const reg of registrations) {
        const key = `${reg.registrationKind}:${reg.countryCode}:${reg.registrationNumber}`;
        if (seen.has(key)) return { line, outcome: 'CONFLICT', code: 'ERP_IMPORT_DUPLICATE_IN_FILE' };
    }
    // At most five registrations per line.
    for (const reg of registrations) { // guardrail-allow: n+1
        const holder = await liveRegistrationHolder(db, ctx.tenantId, reg);
        if (!holder) continue;
        const holderId = kind === 'CUSTOMERS' ? holder.customerId : holder.supplierId;
        if (!holderId) return { line, outcome: 'CONFLICT', code: 'ERP_TAX_REGISTRATION_TAKEN' };
        const record = kind === 'CUSTOMERS'
            ? await db.erpCustomer.findFirst({ where: { tenantId: ctx.tenantId, id: holderId }, select: { id: true, legalNameKey: true } })
            : await db.erpSupplier.findFirst({ where: { tenantId: ctx.tenantId, id: holderId }, select: { id: true, legalNameKey: true } });
        if (record && record.legalNameKey === fields.legalNameKey) return { line, outcome: 'UNCHANGED', recordId: record.id };
        return { line, outcome: 'CONFLICT', code: 'ERP_TAX_REGISTRATION_TAKEN', recordId: holderId };
    }
    const sameName = kind === 'CUSTOMERS'
        ? await db.erpCustomer.findFirst({ where: { tenantId: ctx.tenantId, legalNameKey: fields.legalNameKey, countryCode: fields.countryCode }, select: { id: true } })
        : await db.erpSupplier.findFirst({ where: { tenantId: ctx.tenantId, legalNameKey: fields.legalNameKey, countryCode: fields.countryCode }, select: { id: true } });
    if (sameName) return { line, outcome: 'CONFLICT', code: 'ERP_IMPORT_POSSIBLE_DUPLICATE', recordId: sameName.id };
    if (seen.has(`name:${fields.legalNameKey}:${fields.countryCode}`)) {
        return { line, outcome: 'CONFLICT', code: 'ERP_IMPORT_DUPLICATE_IN_FILE' };
    }
    if (kind === 'SUPPLIERS' && !input.vendorId && !input.notTheVendor) {
        const matches = matchingVendorIds(vendorNames, fields.legalName);
        if (matches.length > 0) return { line, outcome: 'CONFLICT', code: 'ERP_SUPPLIER_VENDOR_MATCH' };
    }
    if (kind === 'SUPPLIERS' && input.vendorId) {
        const vendor = await db.vendor.findFirst({ where: { tenantId: ctx.tenantId, id: input.vendorId, deletedAt: null }, select: { id: true } });
        if (!vendor) return { line, outcome: 'CONFLICT', code: 'ERP_SUPPLIER_VENDOR_UNKNOWN' };
        const taken = await db.erpSupplier.findFirst({ where: { tenantId: ctx.tenantId, vendorId: input.vendorId }, select: { id: true } });
        if (taken || seen.has(`vendor:${input.vendorId}`)) return { line, outcome: 'CONFLICT', code: 'ERP_SUPPLIER_VENDOR_TAKEN', recordId: taken?.id };
    }
    return null;
}

/**
 * One import is one transaction over up to a full page of lines, each written
 * with its number, its registrations and its audit row. The default five
 * seconds is not enough for that while the database is busy.
 */
const IMPORT_TX = { timeout: 60_000, maxWait: 20_000 };

/** Import master records. Idempotent by import key; never overwrites. */
export async function importErpMasterRecords(ctx: RequestContext, input: ErpImportInput): Promise<ErpImportResult> {
    await assertErp(ctx, 'records_manage', 'ErpImportBatch');
    if (typeof input.importKey !== 'string' || input.importKey.length < 8 || input.importKey.length > 200) {
        throw badRequest('An import key of 8 to 200 characters is required.', { reason: 'ERP_IMPORT_KEY_REQUIRED' });
    }
    if (!['CUSTOMERS', 'SUPPLIERS', 'ITEMS'].includes(input.importKind)) {
        throw badRequest('An import is customers, suppliers or items.', { reason: 'ERP_FIELD_INVALID', field: 'importKind' });
    }
    if (!Array.isArray(input.lines) || input.lines.length < 1 || input.lines.length > ERP_IMPORT_MAX_LINES) {
        throw badRequest(`An import has 1 to ${ERP_IMPORT_MAX_LINES} lines.`, { reason: 'ERP_IMPORT_SIZE' });
    }
    const fingerprint = erpFingerprint({ actor: ctx.userId ?? ctx.apiKeyId ?? null, kind: input.importKind, lines: input.lines });

    return runInTenantContext(ctx, async (db) => {
        await db.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))', `erp-import:${ctx.tenantId}`);
        const prior = await db.erpImportBatch.findFirst({ where: { tenantId: ctx.tenantId, importKey: input.importKey } });
        if (prior) {
            if (prior.fingerprint !== fingerprint) {
                throw new ConflictError('This import key was used for another file.', { reason: 'ERP_IMPORT_KEY_REUSED' });
            }
            return {
                batchId: prior.id,
                replayed: true,
                lineCount: prior.lineCount,
                counts: { CREATED: prior.createdCount, UNCHANGED: prior.unchangedCount, CONFLICT: prior.conflictCount, REFUSED: prior.refusedCount },
                outcomes: prior.outcomesJson as unknown as ErpImportOutcome[],
            };
        }

        await lockErpMasterRecords(db, ctx.tenantId);
        const vendorNames: ErpVendorNames = input.importKind === 'SUPPLIERS' ? await readErpVendorNames(db, ctx) : new Map();
        const outcomes: ErpImportOutcome[] = [];
        const seen = new Set<string>();
        // An import decides each line against what is already stored AND what
        // earlier lines of the same file wrote, in one transaction, bounded at
        // ERP_IMPORT_MAX_LINES; a batched read up front would not see the lines
        // written in this loop.
        for (let i = 0; i < input.lines.length; i++) { // guardrail-allow: n+1
            const line = i + 1;
            if (input.importKind === 'ITEMS') {
                let fields: ReturnType<typeof erpItemFields>;
                try {
                    fields = erpItemFields(input.lines[i] as ErpItemInput);
                } catch (err) {
                    outcomes.push({ line, outcome: 'REFUSED', code: codeOf(err) });
                    continue;
                }
                const sku = fields.sku as string;
                if (seen.has(`sku:${sku}`)) {
                    outcomes.push({ line, outcome: 'CONFLICT', code: 'ERP_IMPORT_DUPLICATE_IN_FILE' });
                    continue;
                }
                const existing = await db.erpItem.findFirst({ where: { tenantId: ctx.tenantId, sku }, select: { id: true, itemLabelKey: true } });
                if (existing) {
                    outcomes.push(existing.itemLabelKey === fields.itemLabelKey
                        ? { line, outcome: 'UNCHANGED', recordId: existing.id }
                        : { line, outcome: 'CONFLICT', code: 'ERP_ITEM_SKU_TAKEN', recordId: existing.id });
                    continue;
                }
                const unit = await db.erpUnit.findFirst({ where: { tenantId: ctx.tenantId, id: fields.unitId as string, active: true }, select: { id: true } });
                if (!unit) {
                    outcomes.push({ line, outcome: 'REFUSED', code: 'ERP_UNIT_UNKNOWN' });
                    continue;
                }
                seen.add(`sku:${sku}`);
                const item = await insertErpItemInTx(db, ctx, fields, 'IMPORT');
                outcomes.push({ line, outcome: 'CREATED', recordId: item.id });
                continue;
            }

            const kind = input.importKind;
            const raw = input.lines[i] as ErpPartyImportLine;
            let planned: PlannedParty;
            try {
                const fields = kind === 'SUPPLIERS' ? erpSupplierFields(raw) : { ...erpPartyFields(raw), paymentTermsDays: 30 };
                const registrations = (Array.isArray(raw.registrations) ? raw.registrations : []).slice(0, 5).map(erpRegistrationFields);
                planned = { line, fields, input: raw, registrations };
            } catch (err) {
                outcomes.push({ line, outcome: 'REFUSED', code: codeOf(err) });
                continue;
            }
            const decided = await decidePartyLine(db, ctx, kind, planned, seen, vendorNames);
            if (decided) {
                outcomes.push(decided);
                continue;
            }
            for (const reg of planned.registrations) seen.add(`${reg.registrationKind}:${reg.countryCode}:${reg.registrationNumber}`);
            seen.add(`name:${planned.fields.legalNameKey}:${planned.fields.countryCode}`);
            if (raw.vendorId) seen.add(`vendor:${raw.vendorId}`);
            const record = kind === 'CUSTOMERS'
                ? await insertErpCustomerInTx(db, ctx, erpPartyFields(raw), 'IMPORT')
                : await insertErpSupplierInTx(db, ctx, raw, 'IMPORT', vendorNames);
            const party = kind === 'CUSTOMERS' ? { customerId: record.id } : { supplierId: record.id };
            for (const reg of planned.registrations) await insertErpRegistrationInTx(db, ctx, party, reg);
            outcomes.push({ line, outcome: 'CREATED', recordId: record.id });
        }

        const counts: Record<ErpImportOutcomeKind, number> = { CREATED: 0, UNCHANGED: 0, CONFLICT: 0, REFUSED: 0 };
        for (const o of outcomes) counts[o.outcome] += 1;
        const batch = await db.erpImportBatch.create({
            data: {
                tenantId: ctx.tenantId,
                importKind: input.importKind,
                importKey: input.importKey,
                fingerprint,
                lineCount: outcomes.length,
                createdCount: counts.CREATED,
                unchangedCount: counts.UNCHANGED,
                conflictCount: counts.CONFLICT,
                refusedCount: counts.REFUSED,
                outcomesJson: outcomes as unknown as Prisma.InputJsonValue,
                createdByUserId: ctx.userId ?? null,
            },
            select: { id: true },
        });
        await logEvent(db, ctx, {
            action: 'ERP_IMPORT_APPLIED', entityType: 'ErpImportBatch', entityId: batch.id,
            detailsJson: { category: 'custom', event: 'erp_import_applied', importKind: input.importKind, ...counts },
        });
        return { batchId: batch.id, replayed: false, lineCount: outcomes.length, counts, outcomes };
    }, IMPORT_TX);
}
