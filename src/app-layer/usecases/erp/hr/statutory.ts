/**
 * The name on a person's documents, their personal identifier and the account
 * wages go to (Inflect Business P22.1): one record per person of the HR
 * directory, encrypted, read only with `erp.payroll_view`. The account is
 * masked without `erp.bank_view`, and changing it needs that key too. A
 * duplicate identifier is found by its keyed hash and refused without saying
 * whose it is.
 */
import type { PrismaTx } from '@/lib/db-context';
import { runInTenantContext, runInTenantReadContext } from '@/lib/db-context';
import type { RequestContext } from '@/app-layer/types';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest, ConflictError, notFound } from '@/lib/errors/types';
import { hashForLookup } from '@/lib/security/encryption';
import { sanitizePlainText } from '@/lib/security/sanitize';
import { egnBirthDay, isValidIban, isValidPersonalIdentifier, maskTail, normalizeIban, normalizePersonalIdentifier } from '@/lib/erp/hr/identifiers';
import { adultOn } from '@/lib/erp/hr/labour-limits';
import type { IdentifierKind, StatutoryInput, StatutoryView } from '@/lib/erp/hr/wire';
import { erpStaleVersion } from '../policy';
import { readEmploymentInTx } from './employment-views';
import { assertNotOwnRecord } from './own';
import { assertErpHr, assertPayrollView, holdsBankView, holdsPayrollView, refuseHr } from './policy';
import { actorId, asHrRefusal } from './records';

const MINOR_LEAVE_DAYS = 26;

const recordSelect = {
    id: true, employeeId: true, statutoryName: true, identifierKind: true, personalIdentifier: true, bankIban: true, version: true,
} as const;

interface StatutoryRecord extends Omit<StatutoryView, 'bankIbanMasked'> {
    readonly id: string;
}

export interface CheckedStatutory {
    readonly statutoryName: string;
    readonly identifierKind: IdentifierKind;
    readonly personalIdentifier: string;
    /** Undefined keeps the stored account; null removes it. */
    readonly bankIban: string | null | undefined;
}

/** The record as typed, checked. No message repeats a value. */
export function checkStatutory(input: StatutoryInput): CheckedStatutory {
    const invalid = (field: string) => ({ reason: 'ERP_FIELD_INVALID', field });
    const statutoryName = sanitizePlainText(input.statutoryName).trim();
    if (statutoryName.length < 2 || statutoryName.length > 200) throw badRequest('Write the name as it is on the identity document.', invalid('statutoryName'));
    const personalIdentifier = normalizePersonalIdentifier(input.personalIdentifier);
    if (!isValidPersonalIdentifier(input.identifierKind, personalIdentifier)) {
        throw badRequest('The personal identifier is not valid for its kind.', invalid('personalIdentifier'));
    }
    const bankIban = input.bankIban ? normalizeIban(input.bankIban) : input.bankIban;
    if (bankIban === '') throw badRequest('The IBAN is not valid.', invalid('bankIban'));
    return { statutoryName, identifierKind: input.identifierKind, personalIdentifier, bankIban };
}

function viewOf(ctx: RequestContext, r: StatutoryRecord): StatutoryView {
    const open = holdsBankView(ctx);
    return {
        employeeId: r.employeeId, statutoryName: r.statutoryName, identifierKind: r.identifierKind, personalIdentifier: r.personalIdentifier,
        bankIban: r.bankIban && !open ? maskTail(r.bankIban) : r.bankIban, bankIbanMasked: r.bankIban !== null && !open, version: r.version,
    };
}

export async function statutoryRecordInTx(db: PrismaTx, tenantId: string, employeeId: string): Promise<StatutoryRecord | null> {
    return db.erpEmployeeStatutoryRecord.findFirst({ where: { tenantId, employeeId }, select: recordSelect });
}

/**
 * The day each person was born, where their identifier says it: an ЕГН does,
 * and a foreigner's number does not. For rules about age alone (P32.3): a
 * caller answers with what the rule found, never with a day or an age.
 */
export async function birthDaysInTx(db: PrismaTx, tenantId: string, employeeIds: readonly string[]): Promise<Map<string, string>> {
    const wanted = [...new Set(employeeIds)];
    if (wanted.length === 0) return new Map();
    const rows = await db.erpEmployeeStatutoryRecord.findMany({
        where: { tenantId, employeeId: { in: wanted }, identifierKind: 'EGN' }, select: { employeeId: true, personalIdentifier: true }, take: wanted.length,
    });
    return new Map(rows.flatMap((r) => {
        const born = egnBirthDay(r.personalIdentifier);
        return born === null ? [] : [[r.employeeId, born] as const];
    }));
}

/**
 * Somebody under 18 has at least 26 working days of paid leave, the year they
 * turn 18 included (КТ чл. 305, ал. 4). Asked only of a person who may read the
 * identity anyway: the refusal says that the person is or was a minor.
 */
export async function assertMinorLeaveInTx(
    db: PrismaTx, ctx: RequestContext, employeeId: string, terms: { readonly annualLeaveDays: number; readonly effectiveFrom: string }, typed: CheckedStatutory | null,
): Promise<void> {
    if (terms.annualLeaveDays >= MINOR_LEAVE_DAYS || !holdsPayrollView(ctx)) return;
    const born = typed?.identifierKind === 'EGN' ? egnBirthDay(typed.personalIdentifier) : ((await birthDaysInTx(db, ctx.tenantId, [employeeId])).get(employeeId) ?? null);
    if (born !== null && terms.effectiveFrom.slice(0, 4) <= adultOn(born).slice(0, 4)) {
        throw new ConflictError('Somebody under 18 has at least 26 working days of paid leave a year, the year they turn 18 included.', { reason: 'ERP_HR_LEAVE_DAYS_MINOR' });
    }
}

/** Whether a checked record says what is stored; an account left out is not compared. */
export function sameStatutory(r: StatutoryRecord, s: CheckedStatutory): boolean {
    return r.statutoryName === s.statutoryName && r.identifierKind === s.identifierKind && r.personalIdentifier === s.personalIdentifier
        && (s.bankIban === undefined || s.bankIban === r.bankIban);
}

/** One at a time per workspace, so two people never take one identifier. */
export async function lockStatutoryInTx(db: PrismaTx, tenantId: string): Promise<void> {
    const key = `erp-statutory:${tenantId}`;
    await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${key}))`;
}

/** Create or replace a person's record. The caller holds the lock and has checked the version. */
export async function writeStatutoryInTx(
    db: PrismaTx,
    ctx: RequestContext,
    employeeId: string,
    former: StatutoryRecord | null,
    s: CheckedStatutory,
): Promise<StatutoryRecord> {
    const bankIban = s.bankIban === undefined ? (former?.bankIban ?? null) : s.bankIban;
    const bankChanged = bankIban !== (former?.bankIban ?? null);
    if (bankChanged && !holdsBankView(ctx)) await refuseHr(ctx, 'ErpEmployeeStatutoryRecord', former?.id ?? '-', 'ERP_BANK_VIEW_REQUIRED');
    // After the key: whether an IBAN is well formed is told only to somebody who may write one.
    if (bankChanged && bankIban !== null && !isValidIban(bankIban)) {
        throw badRequest('The IBAN is not valid.', { reason: 'ERP_FIELD_INVALID', field: 'bankIban' });
    }
    const personalIdentifierHash = hashForLookup(`erp:personal-number:${s.personalIdentifier}`);
    const holder = await db.erpEmployeeStatutoryRecord.findFirst({
        where: { tenantId: ctx.tenantId, personalIdentifierHash, employeeId: { not: employeeId } },
        select: { id: true },
    });
    if (holder) throw new ConflictError('This personal identifier is already recorded for another person.', { reason: 'ERP_HR_IDENTIFIER_TAKEN' });
    const data = {
        statutoryName: s.statutoryName, identifierKind: s.identifierKind, personalIdentifier: s.personalIdentifier,
        personalIdentifierHash, bankIban, updatedByUserId: actorId(ctx),
    };
    const saved = former
        ? await db.erpEmployeeStatutoryRecord.update({
            where: { id: former.id, version: former.version },
            data: { ...data, version: { increment: 1 } },
            select: recordSelect,
        })
        : await db.erpEmployeeStatutoryRecord.create({
            data: { ...data, tenantId: ctx.tenantId, employeeId, createdByUserId: actorId(ctx) },
            select: recordSelect,
        });
    await logEvent(db, ctx, {
        action: 'ERP_STATUTORY_RECORD_SAVED', entityType: 'ErpEmployeeStatutoryRecord', entityId: saved.id,
        detailsJson: { category: 'custom', event: 'erp_statutory_record_saved', employeeId, version: saved.version, bankAccountChanged: bankChanged },
    });
    return saved;
}

/** A person's statutory record, through one of their employments. */
export async function readStatutory(ctx: RequestContext, employmentId: string): Promise<StatutoryView> {
    await assertErpHr(ctx, 'view', 'ErpEmployment', employmentId);
    await assertPayrollView(ctx, 'ErpEmployment', employmentId);
    return runInTenantReadContext(ctx, async (db) => {
        const e = await readEmploymentInTx(db, ctx, employmentId);
        const record = await statutoryRecordInTx(db, ctx.tenantId, e.employeeId);
        if (!record) throw notFound('No identity details are recorded for this person yet.', { reason: 'ERP_HR_STATUTORY_NOT_RECORDED' });
        await logEvent(db, ctx, {
            action: 'ERP_STATUTORY_RECORD_READ', entityType: 'ErpEmployment', entityId: e.id,
            detailsJson: { category: 'access', event: 'erp_statutory_record_read' },
        });
        return viewOf(ctx, record);
    });
}

export interface StatutorySaveInput extends StatutoryInput {
    /** The version on screen; absent or null for the first record. */
    readonly expectedVersion?: number | null;
}

/** Record or change it. Saving what is already stored changes nothing. */
export async function saveStatutory(ctx: RequestContext, employmentId: string, input: StatutorySaveInput): Promise<StatutoryView> {
    await assertErpHr(ctx, 'manage', 'ErpEmployment', employmentId);
    await assertPayrollView(ctx, 'ErpEmployment', employmentId);
    await assertNotOwnRecord(ctx, 'employment', employmentId);
    const checked = checkStatutory(input);
    return runInTenantContext(ctx, (db) =>
        asHrRefusal(async () => {
            await lockStatutoryInTx(db, ctx.tenantId);
            const e = await readEmploymentInTx(db, ctx, employmentId);
            const former = await statutoryRecordInTx(db, ctx.tenantId, e.employeeId);
            if (former && sameStatutory(former, checked)) return viewOf(ctx, former);
            if ((former?.version ?? null) !== (input.expectedVersion ?? null)) {
                throw erpStaleVersion('identity record', { version: former?.version ?? null });
            }
            return viewOf(ctx, await writeStatutoryInTx(db, ctx, e.employeeId, former, checked));
        }),
    );
}
