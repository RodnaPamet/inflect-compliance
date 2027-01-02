/**
 * The records a certificate is worked out from (Inflect Business P24.2), and
 * their digest: read again at every step, so an absence changed after the
 * certificate was prepared stops its approval.
 */
import type { PrismaTx } from '@/lib/db-context';
import type { RequestContext } from '@/app-layer/types';
import { ConflictError, notFound } from '@/lib/errors/types';
import { dateAsDay, dayAsDate } from '@/lib/erp/books';
import {
    buildAnnex10, buildAnnex9, isPreparedAnew, keyFieldsOf, nextRecord, standingOf,
    type Built, type CertificatePayload, type CertificateSources, type CertificateStatements, type NextRecord,
} from '@/lib/erp/benefits/certificates';
import { isSickNote, leaveStartOf, type BenefitDetails } from '@/lib/erp/benefits/contract';
import type { ChangeKind } from '@/lib/erp/benefits/noi-codes';
import type { NoteStanding } from '@/lib/erp/benefits/periods';
import { readEmploymentInTx, readVersionsInTx } from '../employment-views';
import { statutoryRecordInTx } from '../statutory';
import { benefitDigest } from './gate';
import { documentOf, documentSelect, type DocumentRecord } from './document-records';

/** More sick notes, or employments with one employer, than one person has. */
const TAKE = 500;

/** What a certificate's encrypted column holds: what it says, and what was stated to work it out. */
export interface StoredCertificate {
    readonly content: CertificatePayload;
    readonly statements: CertificateStatements;
    readonly instructionReference: string | null;
}

export interface WorkedOut {
    readonly built: Built<CertificatePayload>;
    readonly sourceHash: string;
    /** Null when it cannot be built yet. */
    readonly keyHash: string | null;
    readonly contentHash: string | null;
    readonly accountHash: string | null;
    readonly employeeId: string;
    /** What the records say now and НОИ's certificate does not: reported as a change, never as a correction. */
    readonly toReport: readonly ChangeKind[];
}

export const accountDigest = (iban: string): string => benefitDigest('account', iban);
export const keyDigest = (content: CertificatePayload): string => benefitDigest('key', keyFieldsOf(content));
export const contentDigest = (content: CertificatePayload): string => benefitDigest('content', content);

export async function readBenefitDetailsInTx(db: PrismaTx, tenantId: string, employmentId: string) {
    const row = await db.erpInsuredPersonDetail.findFirst({
        where: { tenantId, employmentId, detailKind: 'BENEFIT' }, select: { id: true, insuredDetails: true, detailHash: true, version: true },
    });
    return row && { id: row.id, version: row.version, detailHash: row.detailHash, details: JSON.parse(row.insuredDetails) as BenefitDetails };
}

const noteOf = (d: DocumentRecord): NoteStanding[] =>
    isSickNote(d.details)
        ? [{ id: d.id, number: d.details.number, from: d.details.leaveFrom, to: d.details.leaveTo, issuedOn: d.details.issuedOn, continuation: d.details.continuation, continuesNumber: d.details.continuesNumber }]
        : [];

/** The certificate today's records give, with every reason it cannot be given. */
export async function workOutInTx(db: PrismaTx, ctx: RequestContext, d: DocumentRecord, statements: CertificateStatements): Promise<WorkedOut> {
    const { tenantId } = ctx;
    const e = await readEmploymentInTx(db, ctx, d.employmentId);
    const book = await db.erpBook.findFirst({ where: { id: d.bookId, tenantId }, select: { entityLabel: true, taxpayerId: true } });
    if (!book) throw notFound('Book not found.', { reason: 'ERP_HR_NOT_FOUND' });
    const firstDay = leaveStartOf(d.details);
    const versions = await readVersionsInTx(db, tenantId, e.id);
    const statutory = await statutoryRecordInTx(db, tenantId, e.employeeId);
    const benefit = await readBenefitDetailsInTx(db, tenantId, e.id);
    const absence = d.absenceId === null ? null : await db.erpAbsence.findFirst({
        where: { id: d.absenceId, tenantId }, select: { startsOn: true, endsOn: true, absenceKind: true, absenceStatus: true },
    });
    const day = dayAsDate(firstDay);
    const unpaid = await db.erpAbsence.count({
        where: { tenantId, employmentId: e.id, absenceKind: 'UNPAID_LEAVE', absenceStatus: 'APPROVED', startsOn: { lte: day }, endsOn: { gte: day } },
    });
    const others = isSickNote(d.details)
        ? await db.erpSickDocument.findMany({
            where: { tenantId, employmentId: e.id, documentKind: 'SICK_NOTE', documentStatus: { in: ['RECORDED', 'ON_HOLD'] }, id: { not: d.id } },
            select: documentSelect, orderBy: { id: 'asc' }, take: TAKE,
        })
        : [];
    // Every employment with this employer that covers the first day, in the order they were opened.
    const here = await db.erpEmployment.findMany({
        where: {
            tenantId, bookId: d.bookId, employeeId: e.employeeId, status: { not: 'CANCELLED' },
            OR: [{ id: e.id }, { actualStartOn: { lte: day }, OR: [{ endedOn: null }, { endedOn: { gte: day } }] }],
        },
        select: { id: true }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], take: TAKE,
    });
    // Once НОИ took the certificate it goes on carrying the account, and the employment, it was accepted with.
    const standing = standingOf(d.certificates);
    const own = standing === null ? null : await db.erpNoiCertificate.findFirst({ where: { id: standing.id, tenantId }, select: { accountHash: true, certificatePayload: true } });
    const held = own && (JSON.parse(own.certificatePayload) as StoredCertificate).content;
    const declared = benefit?.details.account ?? null;
    const declaredHash = declared && accountDigest(declared.iban);
    const filed = declaredHash === null || (own !== null && own.accountHash === declaredHash) ? 0 : await db.erpNoiCertificate.count({
        where: {
            tenantId, accountHash: declaredHash, certificateResult: 'ACCEPTED', recordCode: { not: 'DELETE' }, employment: { employeeId: e.employeeId },
            OR: [{ documentId: { not: d.id } }, { changeId: { not: null } }],
        },
    });
    const files = declared !== null && declared.filedBeforeOn === null && filed === 0;
    const endedOn = e.endedOn && dateAsDay(e.endedOn);
    const endIsChange = held !== null && held.endedFrom === null && endedOn !== null && endedOn < d.details.leaveTo;
    const sources: CertificateSources = {
        employer: { title: book.entityLabel, taxpayerId: book.taxpayerId },
        person: statutory && { fullName: statutory.statutoryName, identifierKind: statutory.identifierKind, identifier: statutory.personalIdentifier },
        details: benefit?.details ?? null, versions, endIsChange,
        account: held ? held.account : files ? { iban: declared.iban, bic: declared.bic, bank: declared.bank } : null,
        startedOn: e.actualStartOn && dateAsDay(e.actualStartOn), endedOn,
        relationships: here.length, serial: here.findIndex((r) => r.id === e.id) + 1, service: d.service,
        absence: absence && { from: dateAsDay(absence.startsOn), to: dateAsDay(absence.endsOn), approved: absence.absenceKind === 'SICKNESS' && absence.absenceStatus === 'APPROVED' },
        unpaidThatDay: unpaid > 0, otherNotes: others.flatMap((o) => noteOf(documentOf(o))), presentedOn: d.presentedOn, statements,
    };
    const built = isSickNote(d.details) ? buildAnnex9(d.details, noteOf(d)[0], sources) : buildAnnex10(d.details, sources);
    return {
        built, employeeId: e.employeeId,
        sourceHash: benefitDigest('sources', { document: d.details, documentStatus: d.documentStatus, sources }),
        keyHash: built.payload && keyDigest(built.payload), contentHash: built.payload && contentDigest(built.payload),
        accountHash: built.payload?.account ? accountDigest(built.payload.account.iban) : null,
        toReport: [
            ...(endIsChange ? (['EMPLOYMENT_ENDED'] as const) : []),
            ...(held !== null && files && own?.accountHash !== declaredHash ? (['ACCOUNT_CHANGED'] as const) : []),
        ],
    };
}

/** A certificate prepared before P32 says it in words НОИ's file has no place for. */
export function assertPreparedAnew(content: CertificatePayload): void {
    if (!isPreparedAnew(content)) {
        throw new ConflictError('This certificate was prepared before ERP wrote НОИ\'s file. Discard it and prepare it again.', { reason: 'ERP_BENEFIT_PREPARED_BEFORE' });
    }
}

/** What НОИ accepted before P32 cannot be repeated in its file, and НОИ finds a record by what it was filed with. */
export function assertFiledFromFile(held: CertificatePayload): void {
    if (!isPreparedAnew(held)) {
        throw new ConflictError('НОИ accepted this certificate before ERP wrote НОИ\'s file. Correct it, delete it or report the change at НОИ by hand.', { reason: 'ERP_BENEFIT_FILED_BEFORE' });
    }
}

export async function readStoredCertificateInTx(db: PrismaTx, tenantId: string, certificateId: string): Promise<StoredCertificate> {
    const c = await db.erpNoiCertificate.findFirstOrThrow({ where: { id: certificateId, tenantId }, select: { certificatePayload: true } });
    return JSON.parse(c.certificatePayload) as StoredCertificate;
}

/** What one document needs now: the certificate its records give, and the record that carries it. */
export interface Plan {
    readonly worked: WorkedOut;
    readonly next: NextRecord;
    readonly statements: CertificateStatements;
    readonly standingId: string | null;
    readonly lastReturnedDue: string | null;
}

/** What was stated last time stands until somebody states it anew. */
export async function planInTx(db: PrismaTx, ctx: RequestContext, d: DocumentRecord, given: CertificateStatements): Promise<Plan> {
    const last = d.certificates.filter((c) => c.status !== 'DISCARDED').at(-1) ?? null;
    const before = last === null ? {} : (await readStoredCertificateInTx(db, ctx.tenantId, last.id)).statements;
    const said = Object.fromEntries(Object.entries(given).filter(([, v]) => v !== undefined)) as CertificateStatements;
    const statements = { ...before, ...said };
    const worked = await workOutInTx(db, ctx, d, statements);
    const wanted = worked.keyHash !== null && worked.contentHash !== null ? { keyHash: worked.keyHash, contentHash: worked.contentHash } : null;
    return {
        worked, statements, next: nextRecord(d.documentStatus, d.certificates, wanted), standingId: standingOf(d.certificates)?.id ?? null,
        lastReturnedDue: last?.result === 'RETURNED' ? last.summary.refileDueOn : null,
    };
}
