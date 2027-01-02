/**
 * A register record built from what the employment says now (Inflect Business
 * P22.2, P32.2), and read back as it was stored. Shared by the record's steps
 * and by the file written from it.
 *
 * The facts a person typed for the register's file are kept in the record
 * itself, so a record is rebuilt from the employment and from what it already
 * says: it is outdated when the employment changed, never because nobody
 * typed the same thing again.
 */
import type { Prisma } from '@prisma/client';
import type { PrismaTx } from '@/lib/db-context';
import type { RequestContext } from '@/app-layer/types';
import { ConflictError, internal, notFound } from '@/lib/errors/types';
import { canonicalJson } from '@/lib/canonical-json';
import { keyedChangeDigest } from '@/lib/security/encryption';
import { dateAsDay } from '@/lib/erp/books';
import { EMPLOYMENT_REGISTER_RULES } from '@/lib/erp/hr/deadlines';
import { CHANGE_ONLY_BASES, type HoursBasis } from '@/lib/erp/hr/register-codes';
import {
    filedKeyOf, REGISTER_RECORD_FORMAT, type RegisterDetails, type RegisterFacts, type RegisterRecord,
} from '@/lib/erp/hr/register-record';
import type { SubmissionKind } from '@/lib/erp/hr/submissions';
import { isErpRecordId } from '../policy';
import { openEmploymentWhere } from './policy';
import { correctionsOf } from './register-terms';

const DIGEST_DOMAIN = 'erp-hr:register-record';

/** Whether a stored record still is what was prepared. */
export const recordIntact = (s: { readonly registerPayload: string; readonly payloadHash: string }): boolean =>
    keyedChangeDigest(DIGEST_DOMAIN, s.registerPayload) === s.payloadHash;

const eventSelect = {
    id: true, employmentId: true, eventKind: true, contractVersionId: true, occurredOn: true, effectiveOn: true, submitBy: true,
    correctBy: true, terminationGround: true, status: true, escalationReference: true, prescriptionNumber: true, version: true,
    employment: {
        select: {
            id: true, bookId: true, employeeId: true, employmentNumber: true, status: true, timeZone: true, registeredStartOn: true, actualStartOn: true,
            book: { select: { taxpayerId: true, entityLabel: true } },
        },
    },
    submissions: { select: { id: true, attempt: true, status: true, remediateBy: true, protocolReference: true }, orderBy: { attempt: 'asc' as const } },
} satisfies Prisma.ErpEmploymentEventSelect;

export async function readEvent(db: PrismaTx, ctx: RequestContext, eventId: string) {
    const e = isErpRecordId(eventId)
        ? await db.erpEmploymentEvent.findFirst({ where: { id: eventId, tenantId: ctx.tenantId, employment: openEmploymentWhere(ctx) }, select: eventSelect })
        : null;
    if (!e) throw notFound('Employment event not found.', { reason: 'ERP_HR_NOT_FOUND' });
    return { ...e, submitBy: dateAsDay(e.submitBy) };
}
export type EventRow = Awaited<ReturnType<typeof readEvent>>;

const rowSelect = {
    id: true, eventId: true, employmentId: true, attempt: true, submissionKind: true, correctsSubmissionId: true, contractVersionId: true,
    registerPayload: true, payloadHash: true, submitBy: true, status: true, preparedByUserId: true, approvedByUserId: true, handedOffAt: true, authorityId: true,
    portalReference: true, receivedOn: true, protocolReference: true, protocolOn: true, protocolSha256: true, outcomeCode: true,
    registerRefusalText: true, employeeCopyOn: true, version: true,
} satisfies Prisma.ErpEmploymentSubmissionSelect;

/** Read for a step only: it holds the prepared record, which no answer carries. */
export async function readRow(db: PrismaTx, ctx: RequestContext, submissionId: string) {
    const s = isErpRecordId(submissionId)
        ? await db.erpEmploymentSubmission.findFirst({ where: { id: submissionId, tenantId: ctx.tenantId, employment: openEmploymentWhere(ctx) }, select: rowSelect })
        : null;
    if (!s) throw notFound('Register record not found.', { reason: 'ERP_HR_NOT_FOUND' });
    return s;
}
export type Row = Awaited<ReturnType<typeof readRow>>;

/**
 * The contract version a record is about: the event's own, or the one that
 * corrected it. A correction opens no event, so its event's next record says it.
 */
async function contractForRecord(db: PrismaTx, tenantId: string, e: EventRow) {
    if (!e.contractVersionId) return null;
    const corrections = await db.erpEmploymentContractVersion.findMany({
        where: { tenantId, employmentId: e.employmentId, OR: [{ id: e.contractVersionId }, { correctsVersionId: { not: null } }] },
        select: { id: true, correctsVersionId: true },
        orderBy: { revision: 'asc' },
        take: 500,
    });
    if (corrections.length === 500) throw internal('More contract corrections than one employment can have.');
    const id = correctionsOf(corrections, e.contractVersionId).at(-1)?.id;
    const v = await db.erpEmploymentContractVersion.findFirst({
        where: { id, tenantId },
        select: {
            id: true, revision: true, signedOn: true, effectiveFrom: true, positionTitle: true, occupationCode: true, contractBasis: true,
            termEndsOn: true, workDays: true, dailyMinutes: true, annualLeaveDays: true, baseSalary: true, salaryCurrency: true,
            registerBasis: true, activityCode: true, workplaceCode: true, hoursBasis: true,
        },
    });
    if (!v) throw internal('An event names a contract version that is gone.');
    return v;
}

/** The protocol of the accepted hire: what an amendment or a termination refers to. */
async function hireProtocol(db: PrismaTx, tenantId: string, employmentId: string): Promise<string | null> {
    const hire = await db.erpEmploymentSubmission.findFirst({
        where: { tenantId, employmentId, status: 'ACCEPTED', event: { eventKind: 'HIRE' } },
        orderBy: { attempt: 'desc' },
        select: { protocolReference: true },
    });
    return hire?.protocolReference ?? null;
}

type RecordContract = NonNullable<Awaited<ReturnType<typeof contractForRecord>>>;

/** The contracts and changes the register accepted, as their latest accepted record states them, in the order they took effect. */
async function registeredContracts(db: PrismaTx, tenantId: string, employmentId: string) {
    const accepted = await db.erpEmploymentSubmission.findMany({
        where: { tenantId, employmentId, status: 'ACCEPTED', contractVersionId: { not: null } },
        select: { eventId: true, attempt: true, contractVersionId: true, event: { select: { eventKind: true } } },
        orderBy: { attempt: 'asc' },
        take: 500,
    });
    const versions = await db.erpEmploymentContractVersion.findMany({
        where: { tenantId, employmentId }, select: { id: true, correctsVersionId: true, signedOn: true, effectiveFrom: true, registerBasis: true }, orderBy: { revision: 'asc' }, take: 500,
    });
    if (accepted.length === 500 || versions.length === 500) throw internal('More register records than one employment can have.');
    return [...new Map(accepted.map((s) => [s.eventId, s])).values()].flatMap((s) => {
        const v = versions.find((x) => x.id === s.contractVersionId);
        // A ground recorded only after the record was filed fills its gap.
        const basis = v?.registerBasis ?? correctionsOf(versions, s.contractVersionId as string).at(-1)?.registerBasis ?? null;
        return v ? [{ isHire: s.event.eventKind === 'HIRE', signedOn: dateAsDay(v.signedOn), effectiveFrom: v.effectiveFrom, basis }] : [];
    }).sort((a, b) => a.effectiveFrom.getTime() - b.effectiveFrom.getTime());
}

/** The key the register holds of this event's accepted record. */
async function filedFor(db: PrismaTx, tenantId: string, e: EventRow): Promise<RegisterFacts['filed']> {
    const accepted = e.submissions.filter((s) => s.status === 'ACCEPTED').at(-1);
    if (!accepted) return null;
    const held = await db.erpEmploymentSubmission.findFirst({ where: { id: accepted.id, tenantId }, select: { registerPayload: true } });
    return (held && filedKeyOf(JSON.parse(held.registerPayload) as RegisterRecord)) ?? 'UNKNOWN';
}

/** What the register's file states beside the record of P22. What nobody recorded stays null. */
async function factsOf(db: PrismaTx, tenantId: string, e: EventRow, contract: RecordContract | null, details: RegisterDetails): Promise<RegisterFacts> {
    const { actualStartOn, registeredStartOn } = e.employment;
    const starts = actualStartOn ?? (e.eventKind === 'HIRE' ? (contract?.effectiveFrom ?? null) : registeredStartOn);
    const registered = e.eventKind === 'HIRE' ? [] : await registeredContracts(db, tenantId, e.employmentId);
    const ended = e.eventKind === 'TERMINATION';
    return {
        details,
        contractSignedOn: e.eventKind === 'HIRE' ? (contract ? dateAsDay(contract.signedOn) : null) : (registered.find((c) => c.isHire)?.signedOn ?? null),
        startOn: ended || !starts ? null : dateAsDay(starts),
        // An end names the ground the contract stands on, never the ground of a change to its terms.
        basis: ended ? (registered.filter((c) => c.basis === null || !CHANGE_ONLY_BASES.includes(c.basis)).at(-1)?.basis ?? null) : (contract?.registerBasis ?? null),
        activityCode: contract?.activityCode ?? null,
        workplaceCode: contract?.workplaceCode ?? null,
        hoursBasis: (contract?.hoursBasis ?? null) as HoursBasis | null,
        filed: await filedFor(db, tenantId, e),
    };
}

/**
 * The record's content from what the employment says now. The caller need not
 * hold `erp.payroll_view`: nothing of it is returned to them.
 */
export async function buildRecord(
    db: PrismaTx,
    tenantId: string,
    e: EventRow,
    kind: SubmissionKind,
    answers: string | null,
    /** What a person typed for the file; null for a record kept in its first form. */
    details: RegisterDetails | null,
): Promise<{ content: string; hash: string; contract: { id: string; effectiveFrom: Date } | null } | null> {
    const contract = await contractForRecord(db, tenantId, e);
    const person = await db.erpEmployeeStatutoryRecord.findFirst({
        where: { tenantId, employeeId: e.employment.employeeId },
        select: { statutoryName: true, identifierKind: true, personalIdentifier: true },
    });
    if (!person) return null;
    const answered = answers ? (e.submissions.find((s) => s.id === answers)?.protocolReference ?? null) : null;
    const record: RegisterRecord = {
        format: details ? REGISTER_RECORD_FORMAT : 'inflect-etz-prepared/1',
        rules: EMPLOYMENT_REGISTER_RULES,
        recordKind: kind,
        eventKind: e.eventKind,
        employer: { taxpayerId: e.employment.book.taxpayerId, legalName: e.employment.book.entityLabel },
        person,
        employmentNumber: e.employment.employmentNumber,
        occurredOn: dateAsDay(e.occurredOn),
        effectiveOn: dateAsDay(contract?.effectiveFrom ?? e.effectiveOn),
        contract: contract
            ? {
                  revision: contract.revision,
                  signedOn: dateAsDay(contract.signedOn),
                  effectiveFrom: dateAsDay(contract.effectiveFrom),
                  positionTitle: contract.positionTitle,
                  occupationCode: contract.occupationCode,
                  contractBasis: contract.contractBasis,
                  termEndsOn: contract.termEndsOn ? dateAsDay(contract.termEndsOn) : null,
                  workDays: contract.workDays,
                  dailyMinutes: contract.dailyMinutes,
                  annualLeaveDays: contract.annualLeaveDays,
                  baseSalary: contract.baseSalary,
                  salaryCurrency: contract.salaryCurrency,
              }
            : null,
        terminationGround: e.terminationGround,
        answersProtocol: answers !== null ? answered : e.eventKind === 'HIRE' ? null : await hireProtocol(db, tenantId, e.employmentId),
        ...(details ? { facts: await factsOf(db, tenantId, e, contract, details) } : {}),
    };
    const content = canonicalJson(record);
    return { content, hash: keyedChangeDigest(DIGEST_DOMAIN, content), contract };
}

/** A record is approved and filed only while it still says what the employment says. */
export async function assertUpToDate(db: PrismaTx, tenantId: string, e: EventRow, s: Row): Promise<void> {
    const details = (JSON.parse(s.registerPayload) as RegisterRecord).facts?.details ?? null;
    const built = await buildRecord(db, tenantId, e, s.submissionKind, s.correctsSubmissionId, details);
    if (built?.hash !== s.payloadHash || !recordIntact(s)) {
        throw new ConflictError('The employment changed since this record was prepared. Cancel it and prepare another.', { reason: 'ERP_HR_RECORD_OUTDATED' });
    }
}

