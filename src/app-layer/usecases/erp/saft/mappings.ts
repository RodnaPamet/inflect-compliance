/**
 * How the company's accounts, units, VAT treatments, items and asset classes
 * read in НАП's lists (Inflect Business P19).
 *
 * An accountant sets each one. The suggestions beside them come from plain
 * rules and change nothing until they are set. A change is a new revision, so
 * a packet already prepared keeps the ones it was built with and is found
 * stale when they move.
 */
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest, ConflictError } from '@/lib/errors/types';
import { nraAccountName } from '@/lib/erp/saft/codes-accounts';
import { saftTaxCode } from '@/lib/erp/saft/codes-tax';
import { isCombinedNomenclatureCode } from '@/lib/erp/saft/codes-commodities.server';
import { saftUnitName, searchSaftUnits } from '@/lib/erp/saft/codes-units.server';
import {
    isSaftTarget, saftMappingDetail, SAFT_MAPPING_KINDS, SAFT_VAT_KEYS, suggestSaftMapping, type SaftMappingDetail, type SaftMappingKind, type SaftMappingSubject,
} from '@/lib/erp/saft/mappings';
import { SAFT_MAPPING_CHANGES_MAX, type SaftMappingChange, type SaftMappingRow } from '@/lib/erp/saft/contract';
import { Prisma } from '@prisma/client';
import { assertErp, assertErpPerson, erpPageSize, holdsErpKey, isErpPerson, isErpRecordId } from '../policy';
import { asJson, lockTaxBook, oneOf, readTaxBook } from '../tax-support';

const isUnit = (code: string) => saftUnitName(code) !== null;
const CODE_BOOKS = { isUnit, isCommodity: isCombinedNomenclatureCode };
/** More codes than one book has, so a read of all of them is never cut short in silence. */
const MAPPINGS_MAX = 20_000;

export interface StoredMapping {
    readonly targetCode: string | null;
    readonly detail: SaftMappingDetail | null;
    readonly revision: number;
}

/** The mapping in force for each code. One taken away is there with no target. */
export async function newestSaftMappingsInTx(db: PrismaTx, tenantId: string, bookId: string, mappingKind: SaftMappingKind, keys?: readonly string[]): Promise<Map<string, StoredMapping>> {
    const rows = await db.erpSaftMapping.findMany({
        where: { tenantId, bookId, mappingKind, ...(keys ? { sourceKey: { in: [...keys] } } : {}) },
        distinct: ['sourceKey'], orderBy: [{ sourceKey: 'asc' }, { revision: 'desc' }],
        select: { sourceKey: true, targetCode: true, detailJson: true, revision: true }, take: MAPPINGS_MAX,
    });
    return new Map(rows.map((r) => [r.sourceKey, { targetCode: r.targetCode, detail: saftMappingDetail(mappingKind, r.detailJson) || null, revision: r.revision }]));
}

function targetName(kind: SaftMappingKind, target: string | null): string | null {
    if (target === null) return null;
    if (kind === 'ACCOUNT') return nraAccountName(target);
    if (kind === 'UNIT') return saftUnitName(target);
    return kind === 'VAT_TREATMENT' ? (saftTaxCode(target)?.description ?? null) : null;
}

type Subject = { readonly cursor: string; readonly subject: SaftMappingSubject };

async function subjectsInTx(db: PrismaTx, tenantId: string, bookId: string, kind: SaftMappingKind, page: { after?: string; take: number; keys?: readonly string[] }): Promise<Subject[]> {
    const { after, take, keys } = page;
    const where = { tenantId, ...(after ? { id: { gt: after } } : {}) };
    const orderBy = { id: 'asc' as const };
    const among = <K extends string>(field: K) => (keys ? { [field]: { in: [...keys] } } : {});
    switch (kind) {
        case 'ACCOUNT': {
            const rows = await db.erpAccount.findMany({ where: { ...where, bookId, ...among('code') }, orderBy, take, select: { id: true, code: true, label: true, nature: true, controlKind: true } });
            return rows.map((r) => ({ cursor: r.id, subject: { kind, key: r.code, label: r.label, nature: r.nature, controlKind: r.controlKind } }));
        }
        case 'UNIT': {
            const rows = await db.erpUnit.findMany({ where: { ...where, ...among('unitCode') }, orderBy, take, select: { id: true, unitCode: true, unitLabel: true } });
            return rows.map((r) => ({ cursor: r.id, subject: { kind, key: r.unitCode, label: r.unitLabel } }));
        }
        case 'ITEM_COMMODITY': {
            const rows = await db.erpItem.findMany({ where: { ...where, ...among('sku') }, orderBy, take, select: { id: true, sku: true, itemLabel: true, itemKind: true } });
            return rows.map((r) => ({ cursor: r.id, subject: { kind, key: r.sku, label: r.itemLabel, itemKind: r.itemKind } }));
        }
        case 'ASSET_CATEGORY': {
            const rows = await db.erpAssetClass.findMany({ where: { ...where, bookId, ...among('code') }, orderBy, take, select: { id: true, code: true, label: true, taxCategory: true, costAccount: true } });
            return rows.map((r) => ({ cursor: r.id, subject: { kind, key: r.code, label: r.label, taxCategory: r.taxCategory, costAccount: r.costAccount } }));
        }
        case 'VAT_TREATMENT':
            return SAFT_VAT_KEYS.filter((k) => !keys || keys.includes(k)).map((key) => ({ cursor: key, subject: { kind, key, label: key } }));
    }
}

/** The company's codes of one kind, what each is set to and what would be suggested. */
export async function listErpSaftMappings(ctx: RequestContext, input: { bookId: string; mappingKind: string; cursor?: string; limit?: number }) {
    await assertErp(ctx, 'view', 'ErpSaftMapping', input.bookId);
    const kind = oneOf(input.mappingKind, SAFT_MAPPING_KINDS, 'mappingKind');
    const take = erpPageSize(input.limit);
    if (input.cursor !== undefined && !isErpRecordId(input.cursor)) throw badRequest('This page could not be read.', { reason: 'ERP_FIELD_INVALID', field: 'cursor' });
    return runInTenantContext(ctx, async (db) => {
        const book = await readTaxBook(db, ctx, input.bookId);
        const found = await subjectsInTx(db, ctx.tenantId, book.id, kind, { after: input.cursor, take: take + 1 });
        // The VAT treatments are a short fixed list, given whole.
        const page = kind === 'VAT_TREATMENT' ? found : found.slice(0, take);
        const set = await newestSaftMappingsInTx(db, ctx.tenantId, book.id, kind, page.map((s) => s.subject.key));
        const items: SaftMappingRow[] = page.map(({ subject }) => {
            const current = set.get(subject.key);
            const suggestion = suggestSaftMapping(subject, isUnit);
            return {
                sourceKey: subject.key, label: subject.label, targetCode: current?.targetCode ?? null, targetName: targetName(kind, current?.targetCode ?? null),
                detail: current?.detail ?? null, revision: current?.revision ?? 0,
                suggestion: suggestion ? { ...suggestion, targetName: targetName(kind, suggestion.targetCode) } : null,
            };
        });
        return {
            items, nextCursor: kind !== 'VAT_TREATMENT' && found.length > take ? page[page.length - 1].cursor : null,
            can: { edit: isErpPerson(ctx) && holdsErpKey(ctx, 'accounting_manage') },
        };
    });
}

/** НАП's units whose code or name holds the words, for a picker. */
export async function searchErpSaftUnits(ctx: RequestContext, input: { words: string }) {
    await assertErp(ctx, 'view', 'ErpSaftMapping', 'units');
    return { items: searchSaftUnits(input.words.slice(0, 60), 50) };
}

interface CleanChange {
    readonly sourceKey: string;
    readonly targetCode: string | null;
    readonly detail: SaftMappingDetail | null;
    readonly expectedRevision: number;
}

function cleanChange(kind: SaftMappingKind, change: SaftMappingChange, index: number): CleanChange {
    const field = `changes.${index}`;
    const targetCode = change.targetCode === null ? null : change.targetCode.trim();
    if (targetCode === null) return { sourceKey: change.sourceKey, targetCode, detail: null, expectedRevision: change.expectedRevision };
    if (!isSaftTarget(kind, targetCode, CODE_BOOKS)) throw badRequest('This code is not in the list of the National Revenue Agency.', { reason: 'ERP_SAFT_CODE_UNKNOWN', field, sourceKey: change.sourceKey });
    const detail = saftMappingDetail(kind, change.detail ?? null);
    if (detail === false) throw badRequest('This detail is not valid.', { reason: 'ERP_FIELD_INVALID', field, code: 'NOT_VALID' });
    return { sourceKey: change.sourceKey, targetCode, detail, expectedRevision: change.expectedRevision };
}

/** Set, change or take away mappings of one kind, all of them or none. */
export async function setErpSaftMappings(ctx: RequestContext, input: { bookId: string; mappingKind: string; changes: readonly SaftMappingChange[] }) {
    await assertErpPerson(ctx, 'accounting_manage', 'ErpSaftMapping', input.bookId);
    const kind = oneOf(input.mappingKind, SAFT_MAPPING_KINDS, 'mappingKind');
    if (input.changes.length === 0 || input.changes.length > SAFT_MAPPING_CHANGES_MAX) {
        throw badRequest('Set between 1 and 200 codes at a time.', { reason: 'ERP_FIELD_INVALID', field: 'changes' });
    }
    const changes = input.changes.map((c, i) => cleanChange(kind, c, i));
    const keys = changes.map((c) => c.sourceKey);
    if (new Set(keys).size !== keys.length) throw badRequest('The same code is set twice.', { reason: 'ERP_FIELD_INVALID', field: 'changes' });
    return runInTenantContext(ctx, async (db) => {
        const book = await readTaxBook(db, ctx, input.bookId);
        const known = new Set((await subjectsInTx(db, ctx.tenantId, book.id, kind, { take: keys.length, keys })).map((s) => s.subject.key));
        const unknown = keys.filter((k) => !known.has(k));
        if (unknown.length > 0) throw badRequest('The company has no such code.', { reason: 'ERP_SAFT_SOURCE_UNKNOWN', sourceKeys: unknown.slice(0, 20) });
        await lockTaxBook(db, book.id);
        const set = await newestSaftMappingsInTx(db, ctx.tenantId, book.id, kind, keys);
        const moved = changes.filter((c) => {
            const now = set.get(c.sourceKey);
            return (now?.targetCode ?? null) !== c.targetCode || JSON.stringify(now?.detail ?? null) !== JSON.stringify(c.detail);
        });
        const behind = moved.filter((c) => (set.get(c.sourceKey)?.revision ?? 0) !== c.expectedRevision).map((c) => c.sourceKey);
        if (behind.length > 0) {
            throw new ConflictError('A mapping changed since it was read. Read the list again and repeat the change.', { reason: 'ERP_STALE_VERSION', sourceKeys: behind.slice(0, 20) });
        }
        if (moved.length > 0) {
            await db.erpSaftMapping.createMany({
                data: moved.map((c) => ({
                    tenantId: ctx.tenantId, bookId: book.id, mappingKind: kind, sourceKey: c.sourceKey, targetCode: c.targetCode,
                    detailJson: c.detail === null ? Prisma.DbNull : asJson(c.detail), revision: c.expectedRevision + 1, changedByUserId: ctx.userId as string,
                })),
            });
            await logEvent(db, ctx, {
                action: 'ERP_SAFT_MAPPINGS_SET', entityType: 'ErpSaftMapping', entityId: book.id,
                detailsJson: { category: 'custom', event: 'erp_saft_mappings_set', bookId: book.id, mappingKind: kind, changes: moved.map((c) => ({ sourceKey: c.sourceKey, targetCode: c.targetCode, revision: c.expectedRevision + 1 })) },
            });
        }
        return { changed: moved.length, replayed: moved.length === 0 };
    });
}
