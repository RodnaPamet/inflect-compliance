/**
 * The amounts a person states on a tax year (Inflect Business P19): a row of
 * the return, a loss of an earlier year, an advance that was paid. Each is
 * added with its proof and stays as written; a wrong one is removed, which
 * keeps it, and stated again.
 */
import type { RequestContext } from '@/app-layer/types';
import { logEvent } from '@/app-layer/events/audit';
import { runInTenantContext } from '@/lib/db-context';
import { badRequest, ConflictError, notFound } from '@/lib/errors/types';
import { dateAsDay, dayAsDate } from '@/lib/erp/books';
import { CIT_ENTRY_KINDS, CIT_ENTRY_MAX_MINOR, entryMinor, factMinor, type CitEntryKind } from '@/lib/erp/cit/contract';
import { isCitExpenseKind } from '@/lib/erp/cit/expense-tax';
import { CIT_ROW_OF } from '@/lib/erp/cit/rows';
import { minorAsText } from '@/lib/erp/ledger';
import { sanitizePlainText } from '@/lib/security/sanitize';
import { assertVersion, cleanDay, commandReused } from '../close/support';
import { assertErpCommandId, assertErpPerson, erpFingerprint, erpStaleVersion, isErpRecordId } from '../policy';
import { cleanTaxRef, lockTaxBook, oneOf, readTaxBook, sofiaDay } from '../tax-support';
import { CIT_ENTRIES_MAX, citEntrySelect, type CitEntryRow } from './source';
import { citAudit, cleanTaxYear, requireCitRules } from './support';

const SHA256 = /^[0-9a-f]{64}$/;
const MONTH = /^(0[1-9]|1[0-2])$/;
const EXPLANATION_MAX = 1000;

export interface CitEntryInput {
    readonly bookId: string;
    readonly taxYear: number;
    readonly entryKind: string;
    /** The row's code, the year of the loss, the month `01`..`12` an advance was for, or the kind of taxed expense. */
    readonly entryCode: string;
    readonly amount: string;
    /** A loss: how much earlier years already used. A taxed expense: the income of the same kind it is reduced by. */
    readonly used?: string | null;
    /** An advance: the day it was paid. */
    readonly occurredOn?: string | null;
    readonly proofRef: string;
    readonly proofSha256?: string | null;
    readonly explanation?: string | null;
    /** Says the amount comes on top of what the row already computes. */
    readonly addition?: boolean;
    readonly commandId: string;
}

export function citEntryView(row: CitEntryRow) {
    return { ...row, occurredOn: row.occurredOn ? dateAsDay(row.occurredOn) : null, amountMinor: String(row.amountMinor), usedMinor: row.usedMinor === null ? null : String(row.usedMinor) };
}

function cleanAdjustmentCode(code: string, addition: boolean): string {
    const rule = CIT_ROW_OF.get(code);
    if (!rule) throw badRequest('This return has no such row.', { reason: 'ERP_CIT_ROW_UNKNOWN', field: 'entryCode' });
    if (rule.stated === 'NO') throw new ConflictError('This row is computed and takes no amount of its own.', { reason: 'ERP_CIT_ROW_AUTOMATIC', entryCode: code, addition: false });
    if (rule.stated === 'ADDITION' && !addition) {
        throw new ConflictError('This row is already computed from the books. Say so if this amount comes on top of it.', { reason: 'ERP_CIT_ROW_AUTOMATIC', entryCode: code, addition: true });
    }
    return code;
}

function cleanLossYear(code: string, taxYear: number): string {
    if (!/^2[0-9]{3}$/.test(code) || Number(code) >= taxYear) {
        throw badRequest('A loss is of a year before the tax year.', { reason: 'ERP_FIELD_INVALID', field: 'entryCode' });
    }
    return code;
}

function cleanAdvanceMonth(code: string): string {
    if (!MONTH.test(code)) throw badRequest('An advance names its month, from 01 to 12.', { reason: 'ERP_FIELD_INVALID', field: 'entryCode' });
    return code;
}

function cleanExpenseKind(code: string): string {
    if (!isCitExpenseKind(code)) throw badRequest('This kind of expense is not taxed on its own.', { reason: 'ERP_FIELD_INVALID', field: 'entryCode' });
    return code;
}

/** Each kind of entry reads its code in its own way. */
function cleanEntryCode(kind: CitEntryKind, code: string, taxYear: number, addition: boolean): string {
    switch (kind) {
        case 'ADJUSTMENT': return cleanAdjustmentCode(code, addition);
        case 'LOSS': return cleanLossYear(code, taxYear);
        case 'ADVANCE': return cleanAdvanceMonth(code);
        case 'EXPENSE_TAX': return cleanExpenseKind(code);
    }
}

function cleanPaidOn(value: unknown, taxYear: number, now: Date): string {
    const day = cleanDay(value, 'occurredOn');
    if (day < `${taxYear}-01-01` || day > sofiaDay(now)) {
        throw badRequest('An advance is paid after the tax year began and not in the future.', { reason: 'ERP_FIELD_INVALID', field: 'occurredOn' });
    }
    return day;
}

function cleanUsed(value: unknown, amountMinor: number): number {
    const used = value === null || value === undefined ? '0' : factMinor(value);
    if (used === null || BigInt(used) > BigInt(amountMinor)) {
        throw badRequest('What was used of a loss is written like 1234.56 and is at most the loss.', { reason: 'ERP_FIELD_INVALID', field: 'used' });
    }
    return Number(used);
}

function cleanExplanation(value: unknown, needed: boolean): string | null {
    const text = typeof value === 'string' ? sanitizePlainText(value).trim() : '';
    if (text.length > EXPLANATION_MAX) throw badRequest('An explanation is at most 1000 characters.', { reason: 'ERP_FIELD_INVALID', field: 'explanation' });
    if (text === '' && needed) throw badRequest('Explain why the row takes this amount.', { reason: 'ERP_CIT_EXPLANATION_NEEDED', field: 'explanation' });
    return text === '' ? null : text;
}

/** A zero is refused with a sentence of its own where it would say nothing, and so is more than the column holds. */
function cleanAmount(value: unknown, zeroAnswers: boolean): number {
    const amountMinor = entryMinor(value, zeroAnswers);
    if (amountMinor !== null) return amountMinor;
    const stated = factMinor(value);
    if (stated !== null && BigInt(stated) > BigInt(CIT_ENTRY_MAX_MINOR)) {
        throw badRequest('This amount is larger than an entry holds.', { reason: 'ERP_FIELD_INVALID', field: 'amount', max: minorAsText(BigInt(CIT_ENTRY_MAX_MINOR)) });
    }
    throw badRequest('An amount is written like 1234.56 and is above zero.', { reason: 'ERP_FIELD_INVALID', field: 'amount' });
}

function onlyFor(kind: CitEntryKind, input: CitEntryInput): void {
    const extra = input.used != null && kind !== 'LOSS' && kind !== 'EXPENSE_TAX' ? 'used' : input.occurredOn != null && kind !== 'ADVANCE' ? 'occurredOn' : null;
    if (extra) throw badRequest('This kind of entry has no such field.', { reason: 'ERP_FIELD_INVALID', field: extra });
}

function cleanEntry(input: CitEntryInput, taxYear: number, now: Date) {
    const entryKind = oneOf(input.entryKind, CIT_ENTRY_KINDS, 'entryKind');
    onlyFor(entryKind, input);
    const code = typeof input.entryCode === 'string' ? input.entryCode : '';
    const amountMinor = cleanAmount(input.amount, entryKind === 'ADJUSTMENT' && CIT_ROW_OF.get(code)?.zeroAnswers === true);
    if (input.proofSha256 != null && !SHA256.test(input.proofSha256)) {
        throw badRequest('A checksum is 64 hexadecimal characters.', { reason: 'ERP_FIELD_INVALID', field: 'proofSha256' });
    }
    return {
        entryKind, amountMinor,
        entryCode: cleanEntryCode(entryKind, code, taxYear, input.addition === true),
        usedMinor: entryKind === 'LOSS' || entryKind === 'EXPENSE_TAX' ? cleanUsed(input.used, amountMinor) : null,
        occurredOn: entryKind === 'ADVANCE' ? cleanPaidOn(input.occurredOn, taxYear, now) : null,
        proofRef: cleanTaxRef(input.proofRef, 'proofRef'), proofSha256: input.proofSha256 ?? null,
        citExplanation: cleanExplanation(input.explanation, entryKind === 'ADJUSTMENT'),
    };
}

export async function addErpCitEntry(ctx: RequestContext, input: CitEntryInput, now = new Date()) {
    await assertErpPerson(ctx, 'accounting_manage', 'ErpCitEntry', input.bookId);
    const commandId = assertErpCommandId(input.commandId);
    const taxYear = cleanTaxYear(input.taxYear);
    requireCitRules(taxYear);
    const entry = cleanEntry(input, taxYear, now);
    const commandHash = erpFingerprint({ ...entry, bookId: input.bookId, taxYear, by: ctx.userId });
    return runInTenantContext(ctx, async (db) => {
        const book = await readTaxBook(db, ctx, input.bookId);
        await lockTaxBook(db, book.id);
        const earlier = await db.erpCitEntry.findFirst({ where: { tenantId: ctx.tenantId, commandId }, select: { ...citEntrySelect, commandHash: true } });
        if (earlier) {
            const { commandHash: hash, ...row } = earlier;
            return hash === commandHash ? { ...citEntryView(row), replayed: true } : commandReused();
        }
        const active = { tenantId: ctx.tenantId, bookId: book.id, taxYear, entryStatus: 'ACTIVE' } as const;
        const same = entry.entryKind === 'ADJUSTMENT' ? null
            : await db.erpCitEntry.findFirst({ where: { ...active, entryKind: entry.entryKind, entryCode: entry.entryCode }, select: { id: true } });
        if (same) throw new ConflictError('This is already stated for the year. Remove it first to state it again.', { reason: 'ERP_CIT_ENTRY_EXISTS', entryId: same.id });
        // The year is read whole or not at all, so it never holds more than one read takes.
        if (await db.erpCitEntry.count({ where: active }) >= CIT_ENTRIES_MAX) {
            throw new ConflictError('This year already holds as many entries as it takes.', { reason: 'ERP_CIT_TOO_MANY_ENTRIES', max: CIT_ENTRIES_MAX });
        }
        const row = await db.erpCitEntry.create({
            data: {
                ...entry, occurredOn: entry.occurredOn ? dayAsDate(entry.occurredOn) : null, tenantId: ctx.tenantId, bookId: book.id, taxYear,
                entryStatus: 'ACTIVE', statedByUserId: ctx.userId, commandId, commandHash,
            },
            select: citEntrySelect,
        });
        await logEvent(db, ctx, {
            action: 'ERP_CIT_ENTRY_ADDED', entityType: 'ErpCitEntry', entityId: row.id,
            detailsJson: citAudit('erp_cit_entry_added', book.id, taxYear, { entryKind: row.entryKind, entryCode: row.entryCode }),
        });
        return { ...citEntryView(row), replayed: false };
    });
}

/** Take an entry out of the year. It stays on record, and removing it again answers the same. */
export async function removeErpCitEntry(ctx: RequestContext, entryId: string, input: { readonly expectedVersion: number }, now = new Date()) {
    await assertErpPerson(ctx, 'accounting_manage', 'ErpCitEntry', entryId);
    const expectedVersion = assertVersion(input.expectedVersion);
    return runInTenantContext(ctx, async (db) => {
        const read = async () => {
            const row = isErpRecordId(entryId) ? await db.erpCitEntry.findFirst({ where: { id: entryId, tenantId: ctx.tenantId }, select: citEntrySelect }) : null;
            if (!row) throw notFound('Entry not found.');
            return row;
        };
        await lockTaxBook(db, (await read()).bookId);
        const row = await read();
        if (row.entryStatus === 'REMOVED' && row.version === expectedVersion + 1) return { ...citEntryView(row), replayed: true };
        if (row.version !== expectedVersion) throw erpStaleVersion('ErpCitEntry', citEntryView(row));
        if (row.entryStatus !== 'ACTIVE') throw new ConflictError('This entry was already removed.', { reason: 'ERP_CIT_ENTRY_REMOVED' });
        await db.erpCitEntry.updateMany({
            where: { id: row.id, tenantId: ctx.tenantId, version: row.version },
            data: { entryStatus: 'REMOVED', removedByUserId: ctx.userId, removedAt: now, version: row.version + 1 },
        });
        await logEvent(db, ctx, {
            action: 'ERP_CIT_ENTRY_REMOVED', entityType: 'ErpCitEntry', entityId: row.id,
            detailsJson: citAudit('erp_cit_entry_removed', row.bookId, row.taxYear, { entryKind: row.entryKind, entryCode: row.entryCode }),
        });
        return { ...citEntryView(await read()), replayed: false };
    });
}
