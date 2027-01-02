/**
 * An employment's contract and its pay (Inflect Business P22.1).
 *
 * A version is written once. An AMENDMENT holds from its own day and opens a
 * register event; a CORRECTION replaces what one version said, stays beside
 * it, and opens none, because the event of the corrected version is answered
 * by a correcting record. Whoever may keep contracts without reading pay
 * leaves the pay out, and the new version carries the former one on.
 */
import type { PrismaTx } from '@/lib/db-context';
import { runInTenantContext, runInTenantReadContext } from '@/lib/db-context';
import type { RequestContext } from '@/app-layer/types';
import { logEvent } from '@/app-layer/events/audit';
import { moduleTasksChanged } from '@/app-layer/usecases/task-module';
import { canonicalJson } from '@/lib/canonical-json';
import { badRequest, ConflictError, internal, notFound } from '@/lib/errors/types';
import { keyedChangeDigest } from '@/lib/security/encryption';
import { sanitizePlainText } from '@/lib/security/sanitize';
import { dateAsDay, dayAsDate, EURO_CHANGEOVER_DATE } from '@/lib/erp/books';
import { overtimeOf, workedMinutes } from '@/lib/erp/hr/attendance';
import { liveVersions, scheduledDaysIn, versionInForce, type ContractTerms } from '@/lib/erp/hr/contracts';
import { EMPLOYMENT_REGISTER_SINCE } from '@/lib/erp/hr/deadlines';
import { isSalaryText } from '@/lib/erp/hr/register-record';
import { isRegisterBasis } from '@/lib/erp/hr/register-codes';
import type { ContractChangeInput, ContractTermsInput, EmploymentDetail, PayView, RegisterTerms } from '@/lib/erp/hr/wire';
import { assertErpCommandId, erpStaleVersion, isErpRecordId } from '../policy';
import { employmentDetailInTx, HR_CHILD_TAKE, isFinished, readEmploymentInTx, readVersionsInTx, type EmploymentRecord } from './employment-views';
import { recordEmploymentEventInTx } from './events';
import { correctionsOf, syncCorrectionOwedInTx } from './register-terms';
import { assertNotOwnRecord } from './own';
import { assertErpHr, assertPayrollView } from './policy';
import { actorId, asHrRefusal, lockEmploymentInTx, lockTimeMonthsInTx, requireDay, todayIn } from './records';
import { assertMinorLeaveInTx } from './statutory';

/** The checked terms of one version; the pay beside them is null when left out. */
export interface CheckedTerms extends RegisterTerms {
    readonly signedOn: string;
    readonly effectiveFrom: string;
    readonly positionTitle: string;
    readonly occupationCode: string;
    readonly contractBasis: ContractTermsInput['contractBasis'];
    readonly termEndsOn: string | null;
    readonly workDays: number[];
    readonly dailyMinutes: number;
    readonly startMinute: number;
    readonly breakMinutes: number;
    readonly annualLeaveDays: number;
}
export interface Pay {
    readonly baseSalary: string;
    readonly salaryCurrency: string;
}

/** More shifts or absences than one employment has in its open months. */
const COUNTED_ROWS_MAX = 2000;

const invalid = (field: string) => ({ reason: 'ERP_FIELD_INVALID', field });

function requireWhole(value: number, min: number, max: number, field: string): number {
    if (!Number.isInteger(value) || value < min || value > max) {
        throw badRequest('Check the working time and the leave of the contract.', invalid(field));
    }
    return value;
}

/** What the register's file states: each optional until the file is written, and never half a code. */
function checkRegisterTerms(input: ContractTermsInput): RegisterTerms {
    const activityCode = input.activityCode || null;
    if (activityCode && !/^\d{4}$/.test(activityCode)) throw badRequest('An activity code (КИД) is 4 digits.', invalid('activityCode'));
    const workplaceCode = input.workplaceCode || null;
    if (workplaceCode && !/^\d{5}$/.test(workplaceCode)) throw badRequest('A settlement code (ЕКАТТЕ) is 5 digits.', invalid('workplaceCode'));
    const registerBasis = input.registerBasis || null;
    if (registerBasis && !isRegisterBasis(registerBasis)) throw badRequest('Choose the ground of the contract from the register\'s list.', invalid('registerBasis'));
    return { registerBasis, activityCode, workplaceCode, hoursBasis: input.hoursBasis ?? null };
}

/** A contract's terms as typed, checked and put in one form. */
export function checkTerms(input: ContractTermsInput): CheckedTerms {
    const signedOn = requireDay(input.signedOn, 'signedOn');
    const effectiveFrom = requireDay(input.effectiveFrom, 'effectiveFrom');
    if (effectiveFrom < signedOn) throw badRequest('A contract takes effect on or after the day it is signed.', invalid('effectiveFrom'));
    const positionTitle = sanitizePlainText(input.positionTitle).trim();
    if (positionTitle.length < 1 || positionTitle.length > 200) throw badRequest('A position is 1 to 200 characters.', invalid('positionTitle'));
    if (!/^\d{8}$/.test(input.occupationCode)) throw badRequest('An occupation code (НКПД) is 8 digits.', invalid('occupationCode'));
    const termEndsOn = input.termEndsOn ? requireDay(input.termEndsOn, 'termEndsOn') : null;
    if ((input.contractBasis === 'FIXED_TERM') !== (termEndsOn !== null)) {
        throw badRequest('Only a fixed-term contract has a last day, and it must have one.', invalid('termEndsOn'));
    }
    if (termEndsOn !== null && termEndsOn < effectiveFrom) throw badRequest('The last day comes before the contract takes effect.', invalid('termEndsOn'));
    const workDays = [...new Set(input.workDays)].sort((a, b) => a - b);
    if (workDays.length < 1 || workDays.some((d) => !Number.isInteger(d) || d < 1 || d > 7)) {
        throw badRequest('Choose at least one working day of the week.', invalid('workDays'));
    }
    return {
        signedOn, effectiveFrom, positionTitle, occupationCode: input.occupationCode, contractBasis: input.contractBasis, termEndsOn, workDays,
        dailyMinutes: requireWhole(input.dailyMinutes, 60, 720, 'dailyMinutes'),
        startMinute: requireWhole(input.startMinute, 0, 1439, 'startMinute'),
        breakMinutes: requireWhole(input.breakMinutes, 0, 240, 'breakMinutes'),
        annualLeaveDays: requireWhole(input.annualLeaveDays, 20, 120, 'annualLeaveDays'),
        ...checkRegisterTerms(input),
    };
}

/** The pay as typed, or null when it was left out. */
export function checkPay(input: ContractTermsInput): Pay | null {
    const { baseSalary, salaryCurrency = 'EUR' } = input;
    if (baseSalary === undefined) {
        if (input.salaryCurrency !== undefined) throw badRequest('A currency goes with an amount.', invalid('salaryCurrency'));
        return null;
    }
    if (!isSalaryText(baseSalary)) throw badRequest('Write the salary as an amount above zero, such as 1850.00.', invalid('baseSalary'));
    if (salaryCurrency !== 'EUR' && !(salaryCurrency === 'BGN' && input.signedOn < EURO_CHANGEOVER_DATE)) {
        throw badRequest('Pay is agreed in euro, or in lev in a contract signed before 2026.', invalid('salaryCurrency'));
    }
    const [whole, cents = ''] = baseSalary.split('.');
    return { baseSalary: `${whole}.${cents.padEnd(2, '0')}`, salaryCurrency };
}

/** Keyed: a plain hash over so few possible salaries would give the salary away. */
export function contractDigest(changeKind: ContractTerms['changeKind'], correctsVersionId: string | null, terms: CheckedTerms, pay: Pay): string {
    // A code nobody recorded is left out, so a version written before there were any keeps its digest.
    const said = Object.fromEntries(Object.entries(terms).filter(([field, value]) => value !== null || field === 'termEndsOn'));
    return keyedChangeDigest('erp-employment-contract', canonicalJson({ changeKind, correctsVersionId, ...said, ...pay }));
}

export interface VersionInsert {
    readonly employmentId: string;
    readonly revision: number;
    readonly changeKind: ContractTerms['changeKind'];
    readonly correctsVersionId: string | null;
    readonly terms: CheckedTerms;
    readonly pay: Pay;
    readonly commandId: string | null;
}

export async function insertVersionInTx(db: PrismaTx, ctx: RequestContext, v: VersionInsert): Promise<string> {
    const { signedOn, effectiveFrom, termEndsOn, ...terms } = v.terms;
    const row = await db.erpEmploymentContractVersion.create({
        data: {
            tenantId: ctx.tenantId, employmentId: v.employmentId, revision: v.revision, changeKind: v.changeKind,
            correctsVersionId: v.correctsVersionId, signedOn: dayAsDate(signedOn), effectiveFrom: dayAsDate(effectiveFrom),
            termEndsOn: termEndsOn ? dayAsDate(termEndsOn) : null, ...terms, ...v.pay,
            contentHash: contractDigest(v.changeKind, v.correctsVersionId, v.terms, v.pay), commandId: v.commandId, createdByUserId: actorId(ctx),
        },
        select: { id: true },
    });
    return row.id;
}

/** A change reaching into a month approved for payroll waits until it is reopened. */
export async function refuseApprovedMonthsInTx(db: PrismaTx, tenantId: string, bookId: string, from: string): Promise<void> {
    const approved = await db.erpTimeMonthApproval.findFirst({
        where: { tenantId, bookId, approvalStatus: 'APPROVED', periodCode: { gte: from.slice(0, 7) } },
        select: { periodCode: true },
        orderBy: { periodCode: 'asc' },
    });
    if (approved) {
        throw new ConflictError('A month this change reaches is approved for payroll. Reopen it first.', {
            reason: 'ERP_TIME_MONTH_APPROVED', periodCode: approved.periodCode,
        });
    }
}

/**
 * A shift keeps the overtime, and an absence the days, counted when it was
 * recorded. Terms that would count them differently wait until those records
 * are settled, or the month and the leave balance would pay by the old ones.
 */
async function refuseCountedTimeInTx(db: PrismaTx, tenantId: string, employmentId: string, versions: readonly ContractTerms[], from: string): Promise<void> {
    const shifts = await db.erpShift.findMany({
        where: { tenantId, employmentId, shiftKind: 'WORKED', shiftStatus: { not: 'VOIDED' }, workedOn: { gte: dayAsDate(from) } },
        select: { workedOn: true, startsAt: true, endsAt: true, breakMinutes: true, overtimeMinutes: true },
        take: COUNTED_ROWS_MAX,
    });
    const absences = await db.erpAbsence.findMany({
        where: { tenantId, employmentId, absenceStatus: { in: ['REQUESTED', 'APPROVED'] }, endsOn: { gte: dayAsDate(from) } },
        select: { startsOn: true, endsOn: true, workingDays: true },
        take: COUNTED_ROWS_MAX,
    });
    const moved = [...Map.groupBy(shifts, (s) => dateAsDay(s.workedOn))].some(([day, of]) => {
        const terms = versionInForce(versions, day);
        const worked = of.reduce((n, s) => n + workedMinutes(s), 0);
        return !terms || overtimeOf(worked, terms, day) !== of.reduce((n, s) => n + s.overtimeMinutes, 0);
    });
    const full = shifts.length === COUNTED_ROWS_MAX || absences.length === COUNTED_ROWS_MAX;
    if (full || moved || absences.some((a) => scheduledDaysIn(versions, dateAsDay(a.startsOn), dateAsDay(a.endsOn)) !== a.workingDays)) {
        throw new ConflictError('Time is already counted under the terms this changes. Settle it first, then enter it again.', { reason: 'ERP_HR_TIME_COUNTED' });
    }
}

/** The pay a stored version carries. Never leaves the server from here. */
async function payOfInTx(db: PrismaTx, tenantId: string, versionId: string): Promise<Pay> {
    const v = await db.erpEmploymentContractVersion.findFirst({
        where: { id: versionId, tenantId },
        select: { baseSalary: true, salaryCurrency: true },
    });
    if (!v) throw internal('A contract version was read and is gone.');
    return v;
}

/** Follow corrections back to the version they started from. */
function rootOf(versions: readonly ContractTerms[], v: ContractTerms): ContractTerms {
    const root = versions.find((x) => x.correctsVersionId === null && correctionsOf(versions, x.id).some((c) => c.id === v.id));
    return root ?? v;
}
const rootKindOf = (versions: readonly ContractTerms[], v: ContractTerms): ContractTerms['changeKind'] => rootOf(versions, v).changeKind;

const WORKING_TIME = ['effectiveFrom', 'termEndsOn', 'dailyMinutes', 'startMinute', 'breakMinutes'] as const;

const sameWorkingTime = (a: CheckedTerms, b: ContractTerms): boolean =>
    WORKING_TIME.every((k) => a[k] === b[k]) && a.workDays.join() === b.workDays.join();

/** Where the change stands in the contract's history, or the sentence that refuses it. */
function assertFitsHistory(e: EmploymentRecord, versions: readonly ContractTerms[], terms: CheckedTerms, corrected: ContractTerms | null): void {
    const others = liveVersions(versions).filter((v) => v.id !== corrected?.id);
    const correctsFirst = corrected !== null && rootKindOf(versions, corrected) === 'INITIAL';
    const first = others.find((v) => rootKindOf(versions, v) === 'INITIAL');
    const starts = e.actualStartOn ? dateAsDay(e.actualStartOn) : null;
    if (correctsFirst ? others.some((v) => v.effectiveFrom <= terms.effectiveFrom) : first && terms.effectiveFrom <= first.effectiveFrom) {
        throw new ConflictError('The first contract takes effect before every other version.', { reason: 'ERP_HR_CONTRACT_ORDER' });
    }
    if (correctsFirst && starts !== null && terms.effectiveFrom > starts) {
        throw new ConflictError('The person started before that day. The first contract holds from the start.', { reason: 'ERP_HR_CONTRACT_AFTER_START' });
    }
    if (corrected && others.some((v) => v.effectiveFrom === terms.effectiveFrom)) {
        throw new ConflictError('Another version of the contract takes effect on that day. Correct that one.', { reason: 'ERP_HR_CONTRACT_SAME_DAY' });
    }
    if (e.endedOn && terms.effectiveFrom > dateAsDay(e.endedOn)) {
        throw new ConflictError('The employment ends before that day.', { reason: 'ERP_HR_AFTER_END' });
    }
}

/** The event that carries a version to the register. A withdrawn one carries nothing, so its version takes no more corrections. */
async function eventOfVersionInTx(db: PrismaTx, tenantId: string, versionId: string): Promise<{ id: string }> {
    const event = await db.erpEmploymentEvent.findFirst({ where: { tenantId, contractVersionId: versionId }, select: { id: true, status: true } });
    if (!event) throw internal('A contract version has no register event.');
    if (event.status === 'CANCELLED') {
        throw new ConflictError('That amendment was withdrawn. Record a new amendment instead.', { reason: 'ERP_HR_AMENDMENT_WITHDRAWN' });
    }
    return event;
}

/** Amend a contract from a day, or correct what one of its versions says. */
export async function changeContract(ctx: RequestContext, employmentId: string, input: ContractChangeInput): Promise<EmploymentDetail & { replayed: boolean }> {
    await assertErpHr(ctx, 'manage', 'ErpEmployment', employmentId);
    await assertNotOwnRecord(ctx, 'employment', employmentId);
    const terms = checkTerms(input.terms);
    const typedPay = checkPay(input.terms);
    if (typedPay) await assertPayrollView(ctx, 'ErpEmployment', employmentId);
    const commandId = assertErpCommandId(input.commandId);
    const correction = input.changeKind === 'CORRECTION';
    if (correction !== isErpRecordId(input.correctsVersionId)) {
        throw badRequest('A correction names the version it corrects; an amendment names none.', invalid('correctsVersionId'));
    }
    const now = new Date();
    const result = await runInTenantContext(ctx, (db) =>
        asHrRefusal(async () => {
            const { bookId } = await readEmploymentInTx(db, ctx, employmentId);
            await lockTimeMonthsInTx(db, ctx.tenantId, bookId);
            await lockEmploymentInTx(db, ctx.tenantId, employmentId);
            const e = await readEmploymentInTx(db, ctx, employmentId);
            const versions = await readVersionsInTx(db, ctx.tenantId, e.id);
            const correctsVersionId = correction ? (input.correctsVersionId as string) : null;

            // Read as it stood before the command, so a replay resolves the same former pay.
            const payFor = async (known: readonly ContractTerms[]): Promise<Pay | null> => {
                if (typedPay) return typedPay;
                const former = correction ? known.find((v) => v.id === correctsVersionId) : versionInForce(known, terms.effectiveFrom);
                return former ? payOfInTx(db, ctx.tenantId, former.id) : null;
            };
            const prior = await db.erpEmploymentContractVersion.findFirst({
                where: { tenantId: ctx.tenantId, commandId },
                select: { employmentId: true, revision: true, contentHash: true, createdByUserId: true },
            });
            if (prior) {
                const pay = await payFor(versions.filter((v) => v.revision < prior.revision));
                const same = prior.employmentId === e.id && prior.createdByUserId === ctx.userId && pay !== null
                    && prior.contentHash === contractDigest(input.changeKind, correctsVersionId, terms, pay);
                if (!same) throw new ConflictError('This command id was used for another change.', { reason: 'ERP_HR_COMMAND_REUSED' });
                return { ...(await employmentDetailInTx(db, ctx, e.id, now)), replayed: true };
            }

            if (e.version !== input.expectedVersion) throw erpStaleVersion('employment', { id: e.id, version: e.version, status: e.status });
            if (e.status === 'CANCELLED' || (e.status === 'ENDED' && !correction)) {
                throw new ConflictError('This employment is finished.', { reason: 'ERP_HR_EMPLOYMENT_FINISHED' });
            }
            const corrected = correction ? (versions.find((v) => v.id === correctsVersionId) ?? null) : null;
            if (correction && !corrected) throw notFound('Contract version not found.', { reason: 'ERP_HR_NOT_FOUND' });
            if (corrected && versions.some((v) => v.correctsVersionId === corrected.id)) {
                throw new ConflictError('That version was already corrected. Correct the later one.', { reason: 'ERP_HR_VERSION_CORRECTED' });
            }
            const about = corrected ? await eventOfVersionInTx(db, ctx.tenantId, rootOf(versions, corrected).id) : null;
            if (terms.signedOn > todayIn(e.timeZone, now)) throw badRequest('A contract is recorded once it is signed.', invalid('signedOn'));
            await assertMinorLeaveInTx(db, ctx, e.employeeId, terms, null);
            assertSignedInOrder(versions, terms, corrected);
            assertFitsHistory(e, versions, terms, corrected);
            if (!corrected || !sameWorkingTime(terms, corrected)) {
                const from = corrected && corrected.effectiveFrom < terms.effectiveFrom ? corrected.effectiveFrom : terms.effectiveFrom;
                await refuseApprovedMonthsInTx(db, ctx.tenantId, e.bookId, from);
                const next: ContractTerms = { ...terms, id: 'next', revision: versions.length + 1, changeKind: input.changeKind, correctsVersionId };
                await refuseCountedTimeInTx(db, ctx.tenantId, e.id, [...versions, next], from);
            }
            const pay = await payFor(versions);
            if (!pay) throw internal('An employment has no contract in force to take its pay from.');

            const versionId = await insertVersionInTx(db, ctx, {
                employmentId: e.id, revision: versions.length + 1, changeKind: input.changeKind, correctsVersionId, terms, pay, commandId,
            });
            const movesStart = corrected !== null && rootKindOf(versions, corrected) === 'INITIAL' && !isFinished(e.status) && e.actualStartOn === null;
            await db.erpEmployment.update({
                where: { id: e.id, version: e.version },
                data: { version: { increment: 1 }, ...(movesStart ? { scheduledStartOn: dayAsDate(terms.effectiveFrom) } : {}) },
            });
            // What the register accepted now says something else: a correcting record is owed.
            if (about) await syncCorrectionOwedInTx(db, ctx.tenantId, { id: about.id, today: todayIn(e.timeZone, now) });
            if (!correction) {
                await recordEmploymentEventInTx(db, ctx, {
                    employment: { id: e.id, employmentNumber: e.employmentNumber }, eventKind: 'AMENDMENT', contractVersionId: versionId,
                    occurredOn: terms.signedOn, effectiveOn: terms.effectiveFrom, terminationGround: null,
                });
            }
            await logEvent(db, ctx, {
                action: 'ERP_CONTRACT_VERSION_ADDED', entityType: 'ErpEmployment', entityId: e.id,
                detailsJson: {
                    category: 'custom', event: 'erp_contract_version_added', employmentNumber: e.employmentNumber, versionId,
                    revision: versions.length + 1, changeKind: input.changeKind, correctsVersionId, effectiveFrom: terms.effectiveFrom,
                    payStated: typedPay !== null,
                },
            });
            return { ...(await employmentDetailInTx(db, ctx, e.id, now)), replayed: false };
        }),
    );
    if (!result.replayed) await moduleTasksChanged(ctx);
    return result;
}

/** The register opened on a day, and an amendment follows the first contract. */
function assertSignedInOrder(versions: ReadonlyArray<ContractTerms & { signedOn: string }>, terms: CheckedTerms, corrected: ContractTerms | null): void {
    if (corrected && rootKindOf(versions, corrected) === 'INITIAL') {
        assertSignedForRegister(terms.signedOn);
        return;
    }
    const first = liveVersions(versions).find((v) => rootKindOf(versions, v) === 'INITIAL');
    if (first && terms.signedOn < first.signedOn) throw badRequest('An amendment is signed after the first contract.', invalid('signedOn'));
}

/** Contracts signed before the register opened are filed elsewhere. */
export function assertSignedForRegister(signedOn: string): void {
    if (signedOn < EMPLOYMENT_REGISTER_SINCE) {
        throw new ConflictError('Contracts signed before 1 June 2025 are not in the employment register and cannot be opened here.', {
            reason: 'ERP_HR_BEFORE_THE_REGISTER',
        });
    }
}

/** Every version's pay. The only read of a salary there is. */
export async function readPay(ctx: RequestContext, employmentId: string): Promise<PayView> {
    await assertErpHr(ctx, 'view', 'ErpEmployment', employmentId);
    await assertPayrollView(ctx, 'ErpEmployment', employmentId);
    return runInTenantReadContext(ctx, async (db) => {
        const e = await readEmploymentInTx(db, ctx, employmentId);
        const versions = await readVersionsInTx(db, ctx.tenantId, e.id);
        const pay = await db.erpEmploymentContractVersion.findMany({
            where: { tenantId: ctx.tenantId, employmentId: e.id },
            select: { id: true, baseSalary: true, salaryCurrency: true },
            take: HR_CHILD_TAKE,
        });
        await logEvent(db, ctx, {
            action: 'ERP_PAY_READ', entityType: 'ErpEmployment', entityId: e.id, detailsJson: { category: 'access', event: 'erp_pay_read' },
        });
        const current = versionInForce(versions, todayIn(e.timeZone, new Date()))?.id;
        const payOf = new Map(pay.map((p) => [p.id, p]));
        return {
            items: versions.flatMap((v) => {
                const p = payOf.get(v.id);
                return p ? [{ revision: v.revision, effectiveFrom: v.effectiveFrom, baseSalary: p.baseSalary, currency: p.salaryCurrency, inForce: v.id === current }] : [];
            }),
        };
    });
}
