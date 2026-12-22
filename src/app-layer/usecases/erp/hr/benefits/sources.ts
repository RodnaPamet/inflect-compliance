/**
 * The records a certificate is worked out from (Inflect Business P24.2), and
 * their digest: read again at every step, so an absence changed after the
 * certificate was prepared stops its approval.
 */
import type { PrismaTx } from '@/lib/db-context';
import type { RequestContext } from '@/app-layer/types';
import { notFound } from '@/lib/errors/types';
import { dateAsDay, dayAsDate } from '@/lib/erp/books';
import {
    buildAnnex10, buildAnnex9, keyFieldsOf, nextRecord, standingOf,
    type Built, type CertificatePayload, type CertificateSources, type CertificateStatements, type NextRecord,
} from '@/lib/erp/benefits/certificates';
import { isSickNote, type BenefitDetails } from '@/lib/erp/benefits/contract';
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
    const firstDay = isSickNote(d.details) ? d.details.leaveFrom : d.details.startsOn;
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
    const accountHash = benefit?.details.account ? accountDigest(benefit.details.account.iban) : null;
    // This document's own certificate goes on carrying the account it was first accepted with.
    const standing = standingOf(d.certificates);
    const own = standing === null ? null : await db.erpNoiCertificate.findFirst({ where: { id: standing.id, tenantId }, select: { accountHash: true } });
    const elsewhere = accountHash === null || (own !== null && own.accountHash === accountHash) ? 0 : await db.erpNoiCertificate.count({
        where: { tenantId, accountHash, certificateResult: 'ACCEPTED', recordCode: { not: 'DELETE' }, documentId: { not: d.id }, employment: { employeeId: e.employeeId } },
    });
    const sources: CertificateSources = {
        employer: { title: book.entityLabel, taxpayerId: book.taxpayerId },
        person: statutory && { fullName: statutory.statutoryName, identifierKind: statutory.identifierKind, identifier: statutory.personalIdentifier },
        details: benefit?.details ?? null, accountFiled: elsewhere > 0, versions,
        startedOn: e.actualStartOn && dateAsDay(e.actualStartOn), endedOn: e.endedOn && dateAsDay(e.endedOn),
        relationships: here.length, serial: here.findIndex((r) => r.id === e.id) + 1, service: d.service,
        absence: absence && { from: dateAsDay(absence.startsOn), to: dateAsDay(absence.endsOn), approved: absence.absenceKind === 'SICKNESS' && absence.absenceStatus === 'APPROVED' },
        unpaidThatDay: unpaid > 0, otherNotes: others.flatMap((o) => noteOf(documentOf(o))), presentedOn: d.presentedOn, statements,
    };
    const built = isSickNote(d.details) ? buildAnnex9(d.details, noteOf(d)[0], sources) : buildAnnex10(d.details, sources);
    return {
        built, employeeId: e.employeeId,
        sourceHash: benefitDigest('sources', { document: d.details, documentStatus: d.documentStatus, sources }),
        keyHash: built.payload && keyDigest(built.payload), contentHash: built.payload && contentDigest(built.payload),
        accountHash: built.payload?.account ? accountHash : null,
    };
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
