/**
 * НАП's file of one electronic employment record (`etzemploy`, Inflect
 * Business P32.2). Pure: an approved record goes in; the file's text comes
 * out, or what is not recorded, or what does not fit.
 *
 * The layout is appendix 1 to order З-ЦУ-30-1072 of 22 June 2026. The schema
 * makes almost every field optional, so which fields a kind of record needs,
 * and how they depend on each other, is held here (the appendix's last two
 * columns and the ordinance's notes to the fields):
 *
 *   type 1, a contract    the terms and the day work starts
 *   type 2, a change      the same, with the day it was agreed and its effect
 *   type 3, an end        the day, the ground, the leave used and the service
 *
 * A filed record is corrected by code 1 while its key stands. When a part of
 * the key changes it is deleted (code 2) and filed anew (code 0). Both rows go
 * in one file, the deletion first: НАП takes the rows in their order.
 *
 * The record of the START of work is no record of its own. It is field 14 of
 * the contract's, filed with it or added later by code 1.
 *
 * For a record of type 3 the appendix leaves field 14 out and the ordinance
 * does not: the appendix, which the file follows, is used.
 */
import { bgnMinorToEurMinor } from '@/lib/erp/books';
import { parseAmountMinor } from '@/lib/erp/ledger';
import {
    CHANGE_ONLY_BASES, endReasonFits, isEndReason, isRegisterBasis, isServiceTime, NO_SINGLE_SETTLEMENT, POSTING_BASES,
} from '@/lib/erp/hr/register-codes';
import { filedKeyOf, personNamesOf, type FiledKey, type RegisterRecord, type RegisterRecordContract } from '@/lib/erp/hr/register-record';
import type { TerminationGround } from '@/lib/erp/hr/wire';
import type { OfficialFileProblem } from '@/app-layer/usecases/erp/hr/official-files';
import { branch, leaf, xmlDocument, type XmlNode } from './xml';

export const employmentFileName = (taxpayerId: string): string => `ETZ${taxpayerId}.XML`;

const EMPLOYMENT_CONTRACT = '01';
const DOCUMENT_TYPE = { HIRE: 1, AMENDMENT: 2, TERMINATION: 3 } as const;
const REGULAR = 0;
const CORRECTING = 1;
const DELETING = 2;
type CorrectionCode = typeof REGULAR | typeof CORRECTING | typeof DELETING;

/** Why no file is written, when it is neither a missing detail nor a value that does not fit. */
export type EmploymentFileObstacle = 'RECORD_WITHOUT_FACTS' | 'FILED_RECORD_UNKNOWN';

export interface EmploymentFileCheck {
    readonly obstacle: EmploymentFileObstacle | null;
    /** Details nobody recorded, by the names of `DETAIL_FIELDS`. */
    readonly missing: readonly string[];
    readonly problems: readonly OfficialFileProblem[];
    /** The filed record's key changes, so the file deletes it first. */
    readonly replaces: boolean;
}

/** The fields the appendix names as keys (1, 3 to 6, 10, 12 and 16). The names and the day of the end are not among them: code 1 corrects those. */
const keyText = (k: FiledKey): string => JSON.stringify([k.identifierKind, k.personalIdentifier, k.contractSignedOn, k.basis, k.changeSignedOn]);

/** Working time in the whole hours the field takes, or null when it is not whole or is past its limit. */
function agreedHours(c: RegisterRecordContract, basis: 'DAY' | 'WEEK'): number | null {
    const minutes = basis === 'DAY' ? c.dailyMinutes : c.dailyMinutes * c.workDays.length;
    const hours = minutes / 60;
    return Number.isInteger(hours) && hours >= 1 && hours <= (basis === 'DAY' ? 8 : 40) ? hours : null;
}

/** The pay in euro: the field is in the national currency of the day it is filed. */
function salaryText(c: RegisterRecordContract): string | null {
    const minor = parseAmountMinor(c.baseSalary);
    if (minor === null || minor <= 0) return null;
    const euro = c.salaryCurrency === 'EUR' ? minor : c.salaryCurrency === 'BGN' ? Number(bgnMinorToEurMinor(BigInt(minor))) : null;
    return euro === null ? null : `${Math.floor(euro / 100)}.${String(euro % 100).padStart(2, '0')}`;
}

/** What stops this record from being written, all of it at once. */
export function checkEmploymentRecord(r: RegisterRecord): EmploymentFileCheck {
    const f = r.facts;
    if (!f) return { obstacle: 'RECORD_WITHOUT_FACTS', missing: [], problems: [], replaces: false };
    const missing: string[] = [];
    const problems: OfficialFileProblem[] = [];
    const bad = (field: string, code = 'BAD_VALUE') => problems.push({ field, code });
    const key = filedKeyOf(r);
    if (!/^\d{9}(\d{4})?$/.test(r.employer.taxpayerId)) missing.push('taxpayerId');
    if (!f.basis) missing.push('registerBasis');
    if (f.contractSignedOn === null) missing.push('contractSignedOn');
    if (!personNamesOf(f.details.names, r.person.statutoryName)) missing.push('personNames');

    if (r.eventKind === 'TERMINATION') {
        const end = f.details.end;
        if (!end?.reasonCode) missing.push('endReason');
        else if (!isEndReason(end.reasonCode) || (r.terminationGround !== null && !endReasonFits(end.reasonCode, r.terminationGround as TerminationGround))) bad('endreason');
        if (end?.usedLeaveDays == null) missing.push('usedLeaveDays');
        if (!end?.serviceTime) missing.push('serviceTime');
        else if (!isServiceTime(end.serviceTime)) bad('experience');
        if (end?.otherTime && !isServiceTime(end.otherTime)) bad('noexperience');
        if (f.basis && (!isRegisterBasis(f.basis) || CHANGE_ONLY_BASES.includes(f.basis))) bad('contracttype');
        if (f.contractSignedOn !== null && r.effectiveOn < f.contractSignedOn) bad('enddate');
    } else if (r.contract) {
        const c = r.contract;
        if (!f.activityCode) missing.push('activityCode');
        if (!f.workplaceCode) missing.push('workplaceCode');
        if (!f.hoursBasis) missing.push('hoursBasis');
        else if (agreedHours(c, f.hoursBasis) === null) bad('workinghours');
        if (f.startOn === null) missing.push('startOn');
        else if (f.contractSignedOn !== null && f.startOn < f.contractSignedOn) bad('begindate');
        if (f.basis) {
            if (!isRegisterBasis(f.basis) || (r.eventKind === 'HIRE' && CHANGE_ONLY_BASES.includes(f.basis))) bad('contracttype');
            if (f.basis === '001' && c.termEndsOn !== null) bad('termdate');
            if (f.basis === '002' && c.termEndsOn === null) bad('termdate', 'MISSING');
            if (POSTING_BASES.includes(f.basis) && f.workplaceCode && f.workplaceCode !== NO_SINGLE_SETTLEMENT) bad('codeekatte');
        }
        if (salaryText(c) === null) bad('salary');
        if (r.eventKind === 'AMENDMENT' && f.contractSignedOn !== null && c.signedOn < f.contractSignedOn) bad('changedate');
    }
    const filed = f.filed;
    return {
        obstacle: filed === 'UNKNOWN' ? 'FILED_RECORD_UNKNOWN' : null,
        missing,
        problems,
        replaces: key !== null && filed !== null && filed !== 'UNKNOWN' && keyText(filed) !== keyText(key),
    };
}

const optional = (name: string, value: string | number | null | undefined): XmlNode[] => (value === null || value === undefined ? [] : [leaf(name, value)]);

/** The fields every row has: what kind it is, who it is about, which contract. */
function keyNodes(r: RegisterRecord, k: FiledKey, code: CorrectionCode): XmlNode[] {
    return [
        leaf('employtype', EMPLOYMENT_CONTRACT), leaf('codecorrection', code), leaf('documenttype', DOCUMENT_TYPE[r.eventKind]),
        leaf('egn', k.personalIdentifier), leaf('egntype', k.identifierKind === 'EGN' ? 0 : 2),
        leaf('firstname', k.names.first), ...optional('secondname', k.names.middle), leaf('thirdname', k.names.family),
        leaf('contractdate', k.contractSignedOn), leaf('contracttype', k.basis),
    ];
}

function deletedRow(r: RegisterRecord, k: FiledKey): XmlNode {
    return branch('rowenum', [...keyNodes(r, k, DELETING), ...optional('changedate', k.changeSignedOn), ...optional('enddate', k.endedOn)]);
}

function statedRow(r: RegisterRecord, k: FiledKey, code: CorrectionCode): XmlNode {
    const f = r.facts as NonNullable<RegisterRecord['facts']>;
    const garnishment = optional('commcode', f.details.garnishment === null ? null : Number(f.details.garnishment));
    if (r.eventKind === 'TERMINATION') {
        const end = f.details.end;
        return branch('rowenum', [
            ...keyNodes(r, k, code),
            ...optional('usedvacation', end?.usedLeaveDays), leaf('enddate', r.effectiveOn), ...optional('endreason', end?.reasonCode),
            ...optional('compensation222', end?.compensation222On), ...optional('compensation106', end?.compensation106On),
            ...optional('experience', end?.serviceTime),
            // Stated only when there is such time.
            ...optional('noexperience', end?.otherTime === '000000' ? null : end?.otherTime),
            ...garnishment,
        ]);
    }
    const c = r.contract as RegisterRecordContract;
    return branch('rowenum', [
        ...keyNodes(r, k, code),
        ...optional('begindate', f.startOn), ...optional('termdate', c.termEndsOn),
        ...(r.eventKind === 'AMENDMENT' ? [leaf('changedate', c.signedOn), leaf('entrydate', c.effectiveFrom)] : []),
        ...optional('salary', salaryText(c)), leaf('codenkpd', c.occupationCode), ...optional('codekid', f.activityCode), ...optional('codeekatte', f.workplaceCode),
        leaf('codehours', f.hoursBasis === 'DAY' ? 1 : 2), ...optional('workinghours', f.hoursBasis && agreedHours(c, f.hoursBasis)),
        leaf('vacationdays', c.annualLeaveDays), ...garnishment,
    ]);
}

/** The file's text. The caller has asked `checkEmploymentRecord` and found nothing. */
export function writeEmploymentRecord(r: RegisterRecord): string {
    const key = filedKeyOf(r);
    const { obstacle, missing, problems, replaces } = checkEmploymentRecord(r);
    if (!key || obstacle || missing.length > 0 || problems.length > 0) throw new RangeError('This record is not whole, so no file is written from it');
    const filed = r.facts?.filed;
    const rows = replaces ? [deletedRow(r, filed as FiledKey), statedRow(r, key, REGULAR)] : [statedRow(r, key, filed ? CORRECTING : REGULAR)];
    return xmlDocument(branch('etzemploy', [leaf('eik', r.employer.taxpayerId), branch('contract', rows)]), 'windows-1251');
}
