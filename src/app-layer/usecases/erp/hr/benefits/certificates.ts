/**
 * Certificates to НОИ (Inflect Business P24.2): prepared from the records,
 * submitted, approved by somebody else, and read by their signer.
 *
 * What a certificate says is worked out once and never edited. Submitting and
 * approving work it out again: an absence, a contract or a paper that moved
 * meanwhile stops it, and it is discarded and prepared anew.
 *
 * There is no file for НОИ: its layout was not found in a form ERP could
 * check, so a person files from the control sheet.
 */
import type { PrismaTx } from '@/lib/db-context';
import type { RequestContext } from '@/app-layer/types';
import { logEvent } from '@/app-layer/events/audit';
import { ConflictError } from '@/lib/errors/types';
import { toCsv } from '@/lib/csv/format-csv';
import { dayAsDate } from '@/lib/erp/books';
import { annexOf, CERTIFICATE_DISCARD_CODES, leaveStartOf, type CertificateDiscardCode, type CertificateStatus, type RecordCode } from '@/lib/erp/benefits/contract';
import type { CertificateStatements, CertificateWarning } from '@/lib/erp/benefits/certificates';
import { lastCorrectionOn, presentAgainDueOn } from '@/lib/erp/benefits/deadlines';
import { sheetRows, type SheetLocale } from '@/lib/erp/benefits/sheet';
import type { BenefitCertificateContent, BenefitCertificateView, BenefitPage, PrepareCertificateInput } from '@/lib/erp/benefits/wire';
import { markedRows } from '@/lib/erp/cutover/test-mark';
import { ERP_DECLARATION_PREPARE_ACTIVE } from '@/lib/erp/declarations/brakes';
import { assertErpCommandId, erpPageSize, erpStaleVersion } from '../../policy';
import { assertNotOwnRecord } from '../own';
import { readPayrollBookInTx, requireOneOf, requireReference } from '../payroll/setup';
import { openEmploymentWhere, refuseHr } from '../policy';
import { actorId, lockEmploymentInTx, lockTimeMonthsInTx, pageGone, requireDay, todayIn } from '../records';
import { certificateOf, certificateSelect, certificateViewInTx, certificateViewsInTx, readCertificateInTx, type CertificateRow } from './certificate-records';
import { readDocumentInTx, type DocumentRecord } from './document-records';
import { assertBenefits, benefitDigest, commandReused, mayBenefits, optionalText, readBenefits, requireText, writeBenefits } from './gate';
import { isNamedSignerInTx } from './mandates';
import { contentDigest, keyDigest, planInTx, readStoredCertificateInTx, workOutInTx, type StoredCertificate } from './sources';
import { assertErpEffectsOpenInTx, isErpRehearsalInTx } from '../../cutover/authority';

const ENTITY = 'ErpNoiCertificate';

const logCertificate = (db: PrismaTx, ctx: RequestContext, action: string, c: Pick<CertificateRow, 'id' | 'bookId' | 'annex' | 'recordCode'>, codes = {}) =>
    logEvent(db, ctx, {
        action, entityType: ENTITY, entityId: c.id,
        detailsJson: { category: 'custom', event: action.toLowerCase(), bookId: c.bookId, annex: c.annex, recordCode: c.recordCode, ...codes },
    });

/** The locks every write takes: the employer's time first, because an absence is read, then the employment. */
async function lockForInTx(db: PrismaTx, ctx: RequestContext, bookId: string, employmentId: string): Promise<void> {
    await lockTimeMonthsInTx(db, ctx.tenantId, bookId);
    await lockEmploymentInTx(db, ctx.tenantId, employmentId);
}

function cleanStatements(input: PrepareCertificateInput): CertificateStatements {
    const { insuredThatDay, probationIs, countIn, interruptedFrom, paidLeave, otherCircumstances } = input;
    return {
        insuredThatDay, probationIs, countIn, interruptedFrom: interruptedFrom ? requireDay(interruptedFrom, 'interruptedFrom') : interruptedFrom,
        paidLeave: paidLeave ? {
            from: requireDay(paidLeave.from, 'paidLeave.from'), to: requireDay(paidLeave.to, 'paidLeave.to'),
            orderNumber: requireText(paidLeave.orderNumber, 'paidLeave.orderNumber', 1, 60), orderedOn: requireDay(paidLeave.orderedOn, 'paidLeave.orderedOn'),
        } : paidLeave,
        otherCircumstances: otherCircumstances === undefined ? undefined : optionalText(otherCircumstances, 'otherCircumstances', 1_000),
    };
}

const contentAltered = () =>
    new ConflictError('This certificate no longer matches what was prepared. Nothing may be filed from it.', { reason: 'ERP_BENEFIT_CONTENT_ALTERED' });
const documentDigest = (documentId: string, about: string) => benefitDigest('sources', { deletes: about, documentId });

interface Drafted {
    readonly recordCode: RecordCode;
    readonly stored: StoredCertificate;
    readonly aboutCertificateId: string | null;
    readonly sourceHash: string;
    readonly accountHash: string | null;
    readonly warnings: readonly CertificateWarning[];
    readonly dueOn: string;
}

/** What to file for this document now, or the reason nothing can be. */
async function draftInTx(db: PrismaTx, ctx: RequestContext, d: DocumentRecord, input: PrepareCertificateInput, now: Date): Promise<Drafted> {
    const instructionReference = input.instructionReference ? requireReference(input.instructionReference, 'instructionReference') : null;
    const { worked, next, statements, standingId, lastReturnedDue } = await planInTx(db, ctx, d, cleanStatements(input));
    if (next.why === 'NOT_ANSWERED') throw new ConflictError('A certificate for this document is still open. Finish or discard it first.', { reason: 'ERP_BENEFIT_CERTIFICATE_OPEN' });
    if (input.recordCode === 'DELETE' && standingId === null) throw new ConflictError('НОИ holds no certificate for this document to delete.', { reason: 'ERP_BENEFIT_NOTHING_TO_DELETE' });
    const recordCode = input.recordCode === 'DELETE' ? 'DELETE' : next.code;
    if (recordCode !== 'DELETE' && worked.built.problems.length > 0 && d.documentStatus === 'RECORDED') {
        throw new ConflictError('The records are not complete enough for a certificate.', { reason: 'ERP_BENEFIT_CERTIFICATE_BLOCKED', problems: worked.built.problems });
    }
    if (recordCode === null) throw new ConflictError('There is nothing to file for this document now.', { reason: 'ERP_BENEFIT_NOTHING_TO_FILE', why: next.why });

    const today = todayIn(d.employment.timeZone, now);
    const leaveFrom = leaveStartOf(d.details);
    const last = lastCorrectionOn(leaveFrom);
    const warnings = new Set<CertificateWarning>(recordCode === 'DELETE' ? [] : worked.built.warnings);
    if (recordCode !== 'PRESENT' && today > last) {
        if (instructionReference === null) {
            throw new ConflictError('НОИ takes a correction or a deletion this late only on its own instruction. Say where that is kept.', { reason: 'ERP_BENEFIT_CORRECTION_TOO_LATE' });
        }
        warnings.add('CORRECTION_ON_INSTRUCTION');
    }
    const presentDue = next.why === 'DELETED' ? presentAgainDueOn(d.dueOn, leaveFrom, today) : d.dueOn;
    const dueOn = lastReturnedDue ?? (recordCode === 'PRESENT' ? presentDue : last);
    if (today > dueOn && !warnings.has('CORRECTION_ON_INSTRUCTION')) warnings.add('PAST_DUE');
    const shared = { recordCode, instructionReference, warnings: [...warnings].sort(), dueOn };
    if (recordCode === 'DELETE') {
        const about = standingId as string;
        // A deletion repeats what НОИ holds: that is what it finds the record by.
        const { content } = await readStoredCertificateInTx(db, ctx.tenantId, about);
        const taken = await readCertificateInTx(db, ctx, about);
        if (contentDigest(content) !== taken.contentHash) throw contentAltered();
        return { ...shared, stored: { content, statements, instructionReference }, aboutCertificateId: about, sourceHash: documentDigest(d.id, about), accountHash: null };
    }
    const content = worked.built.payload;
    if (content === null) throw new ConflictError('The records are not complete enough for a certificate.', { reason: 'ERP_BENEFIT_CERTIFICATE_BLOCKED', problems: worked.built.problems });
    return {
        ...shared, stored: { content, statements, instructionReference }, aboutCertificateId: recordCode === 'CORRECT' ? standingId : null,
        sourceHash: worked.sourceHash, accountHash: worked.accountHash,
    };
}

export async function prepareNoiCertificate(ctx: RequestContext, documentId: string, input: PrepareCertificateInput, now: Date = new Date()): Promise<BenefitCertificateView> {
    await assertBenefits(ctx, 'manage', 'ErpSickDocument', documentId);
    if (!ERP_DECLARATION_PREPARE_ACTIVE) throw new ConflictError('Preparing declarations and certificates is paused.', { reason: 'ERP_DECLARATION_PREPARE_PAUSED' });
    const { commandId: _commandId, expectedVersion, ...said } = input;
    const commandId = assertErpCommandId(_commandId);
    await assertNotOwnRecord(ctx, 'sickDocument', documentId);
    const commandHash = benefitDigest('command', { documentId, expectedVersion, said });
    return writeBenefits(ctx, async (db) => {
        const peek = await readDocumentInTx(db, ctx, documentId);
        await lockForInTx(db, ctx, peek.bookId, peek.employmentId);
        const before = await db.erpNoiCertificate.findFirst({ where: { tenantId: ctx.tenantId, commandId }, select: certificateSelect });
        if (before) {
            if (before.commandHash !== commandHash) throw commandReused();
            return { ...(await certificateViewInTx(db, ctx, certificateOf(before), now)), replayed: true };
        }
        const d = await readDocumentInTx(db, ctx, documentId);
        if (d.version !== expectedVersion) throw erpStaleVersion('document', { id: d.id, version: d.version });
        await readPayrollBookInTx(db, ctx, d.bookId, true);
        const c = await draftInTx(db, ctx, d, input, now);
        const made = await db.erpNoiCertificate.create({
            data: {
                tenantId: ctx.tenantId, bookId: d.bookId, employmentId: d.employmentId, documentId: d.id, annex: annexOf(d.documentKind), recordCode: c.recordCode,
                sequence: (d.certificates.at(-1)?.summary.sequence ?? 0) + 1, aboutCertificateId: c.aboutCertificateId, certificatePayload: JSON.stringify(c.stored),
                contentHash: contentDigest(c.stored.content), keyHash: keyDigest(c.stored.content), sourceHash: c.sourceHash, accountHash: c.accountHash,
                warningCodes: [...c.warnings], acceptedWarnings: [], dueOn: dayAsDate(c.dueOn), preparedByUserId: actorId(ctx), resultCodes: [], commandId, commandHash,
            },
            select: certificateSelect,
        });
        const row = certificateOf(made);
        await logCertificate(db, ctx, 'ERP_NOI_CERTIFICATE_PREPARED', row);
        return certificateViewInTx(db, ctx, row, now);
    });
}

/** Whether today's records still give this very certificate. */
export async function sourceMovedInTx(db: PrismaTx, ctx: RequestContext, c: CertificateRow): Promise<boolean> {
    const stored = await readStoredCertificateInTx(db, ctx.tenantId, c.id);
    if (contentDigest(stored.content) !== c.contentHash) return true;
    if (c.recordCode === 'DELETE') return c.sourceHash !== documentDigest(c.documentId, c.aboutCertificateId ?? '');
    const d = await readDocumentInTx(db, ctx, c.documentId);
    return d.documentStatus !== 'RECORDED' || (await workOutInTx(db, ctx, d, stored.statements)).sourceHash !== c.sourceHash;
}

interface CertificateMove {
    readonly from: readonly CertificateStatus[];
    readonly inEffect: (c: CertificateRow) => boolean;
    readonly action: string;
    readonly write: (db: PrismaTx, c: CertificateRow) => Promise<{ data: Record<string, unknown>; codes?: Record<string, unknown> }>;
}

async function moveCertificate(ctx: RequestContext, certificateId: string, expectedVersion: number, now: Date, move: CertificateMove): Promise<BenefitCertificateView> {
    return writeBenefits(ctx, async (db) => {
        const peek = await readCertificateInTx(db, ctx, certificateId);
        await lockForInTx(db, ctx, peek.bookId, peek.employmentId);
        const c = await readCertificateInTx(db, ctx, certificateId);
        if (c.version === expectedVersion + 1 && move.inEffect(c)) return { ...(await certificateViewInTx(db, ctx, c, now)), replayed: true };
        if (c.version !== expectedVersion) throw erpStaleVersion('certificate', await certificateViewInTx(db, ctx, c, now));
        if (!move.from.includes(c.certificateStatus)) throw new ConflictError('This certificate is not at that step.', { reason: 'ERP_BENEFIT_STEP' });
        const { data, codes } = await move.write(db, c);
        const { count } = await db.erpNoiCertificate.updateMany({ where: { id: c.id, tenantId: ctx.tenantId, version: c.version }, data: { ...data, version: c.version + 1 } });
        if (count !== 1) throw erpStaleVersion('certificate', null);
        await logCertificate(db, ctx, move.action, c, codes);
        return certificateViewInTx(db, ctx, await readCertificateInTx(db, ctx, c.id), now);
    });
}

const sourceChanged = () =>
    new ConflictError('The records behind this certificate changed after it was prepared. Discard it and prepare it again.', { reason: 'ERP_BENEFIT_SOURCE_CHANGED' });

export async function submitNoiCertificate(ctx: RequestContext, certificateId: string, input: { readonly expectedVersion: number }, now: Date = new Date()): Promise<BenefitCertificateView> {
    await assertBenefits(ctx, 'manage', ENTITY, certificateId);
    await assertNotOwnRecord(ctx, 'certificate', certificateId);
    return moveCertificate(ctx, certificateId, input.expectedVersion, now, {
        from: ['DRAFT'], action: 'ERP_NOI_CERTIFICATE_SUBMITTED', inEffect: (c) => c.certificateStatus === 'PENDING_APPROVAL' && c.submittedByUserId === ctx.userId,
        write: async (db, c) => {
            if (await sourceMovedInTx(db, ctx, c)) throw sourceChanged();
            return { data: { certificateStatus: 'PENDING_APPROVAL', submittedByUserId: actorId(ctx), submittedAt: now } };
        },
    });
}

export interface ApproveCertificateInput {
    readonly expectedVersion: number;
    /** The content's hash the approver was shown. */
    readonly contentHash: string;
    readonly acceptedWarnings: readonly string[];
}

export async function approveNoiCertificate(ctx: RequestContext, certificateId: string, input: ApproveCertificateInput, now: Date = new Date()): Promise<BenefitCertificateView> {
    await assertBenefits(ctx, 'approve', ENTITY, certificateId);
    await assertNotOwnRecord(ctx, 'certificate', certificateId);
    const asked = await readBenefits(ctx, (db) => readCertificateInTx(db, ctx, certificateId));
    if (asked.preparedByUserId === ctx.userId || asked.submittedByUserId === ctx.userId) await refuseHr(ctx, ENTITY, certificateId, 'ERP_BENEFIT_SAME_PERSON');
    return moveCertificate(ctx, certificateId, input.expectedVersion, now, {
        from: ['PENDING_APPROVAL'], action: 'ERP_NOI_CERTIFICATE_APPROVED',
        inEffect: (c) => c.certificateStatus === 'APPROVED' && c.decidedByUserId === ctx.userId && c.contentHash === input.contentHash,
        write: async (db, c) => {
            if (c.contentHash !== input.contentHash) throw new ConflictError('This is not the certificate you were shown. Read it again.', { reason: 'ERP_BENEFIT_CONTENT_HASH' });
            const open = c.warningCodes.filter((w) => !input.acceptedWarnings.includes(w));
            if (open.length > 0) throw new ConflictError('Accept every warning of this certificate first.', { reason: 'ERP_BENEFIT_WARNINGS_NOT_ACCEPTED', warnings: open });
            if (await sourceMovedInTx(db, ctx, c)) throw sourceChanged();
            await assertErpEffectsOpenInTx(db, ctx, { bookId: c.bookId, domain: 'PAYROLL', act: 'ISSUE' });
            return {
                data: { certificateStatus: 'APPROVED', acceptedWarnings: c.warningCodes, decidedByUserId: actorId(ctx), decidedAt: now },
                codes: { acceptedWarnings: c.warningCodes },
            };
        },
    });
}

/** Put a certificate aside before anybody tried to file it; whoever prepares or approves them may. */
export async function discardNoiCertificate(ctx: RequestContext, certificateId: string, input: { readonly expectedVersion: number; readonly code: CertificateDiscardCode }, now: Date = new Date()): Promise<BenefitCertificateView> {
    await assertBenefits(ctx, mayBenefits(ctx, 'approve') ? 'approve' : 'manage', ENTITY, certificateId);
    await assertNotOwnRecord(ctx, 'certificate', certificateId);
    const discardCode = requireOneOf(input.code, CERTIFICATE_DISCARD_CODES, 'code');
    return moveCertificate(ctx, certificateId, input.expectedVersion, now, {
        from: ['DRAFT', 'PENDING_APPROVAL', 'APPROVED'], action: 'ERP_NOI_CERTIFICATE_DISCARDED',
        inEffect: (c) => c.discardCode === discardCode && c.decidedByUserId === ctx.userId,
        write: async (_db, c) => {
            if (c.certificateResult !== 'PENDING' || c.attempts.length > 0) {
                throw new ConflictError('Somebody already tried to file this certificate. Record what happened to it.', { reason: 'ERP_BENEFIT_ATTEMPT_OPEN' });
            }
            return { data: { certificateStatus: 'DISCARDED', discardCode, decidedByUserId: actorId(ctx), decidedAt: now }, codes: { discardCode } };
        },
    });
}

// ─── Reading ───────────────────────────────────────────────────────────────

export interface CertificatesInput {
    readonly bookId?: string;
    readonly documentId?: string;
    readonly status?: CertificateStatus;
    readonly cursor?: string;
    readonly limit?: number;
}

export async function listNoiCertificates(ctx: RequestContext, input: CertificatesInput = {}, now: Date = new Date()): Promise<BenefitPage<BenefitCertificateView>> {
    await assertBenefits(ctx, 'view', ENTITY);
    const take = erpPageSize(input.limit);
    const where = {
        tenantId: ctx.tenantId, employment: openEmploymentWhere(ctx), ...(input.bookId === undefined ? {} : { bookId: input.bookId }),
        ...(input.documentId === undefined ? {} : { documentId: input.documentId }), ...(input.status === undefined ? {} : { certificateStatus: input.status }),
    };
    return readBenefits(ctx, async (db) => {
        const after = input.cursor === undefined ? null : await db.erpNoiCertificate.findFirst({ where: { ...where, id: input.cursor }, select: { id: true, createdAt: true } });
        if (input.cursor !== undefined && after === null) throw pageGone();
        const found = await db.erpNoiCertificate.findMany({
            where: after ? { AND: [where, { OR: [{ createdAt: { lt: after.createdAt } }, { createdAt: after.createdAt, id: { lt: after.id } }] }] } : where,
            select: certificateSelect, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: take + 1,
        });
        const page = found.slice(0, take).map(certificateOf);
        return { rows: await certificateViewsInTx(db, ctx, page, now), nextCursor: found.length > take ? page[page.length - 1].id : null };
    });
}

export async function readNoiCertificate(ctx: RequestContext, certificateId: string, now: Date = new Date()): Promise<BenefitCertificateView> {
    await assertBenefits(ctx, 'view', ENTITY, certificateId);
    return readBenefits(ctx, async (db) => certificateViewInTx(db, ctx, await readCertificateInTx(db, ctx, certificateId), now));
}

/** The whole text, for the one person a live mandate names and never about themselves. Every read goes on record. */
async function readWhole<T>(ctx: RequestContext, certificateId: string, action: string, now: Date, show: (c: CertificateRow, stored: StoredCertificate, rehearsal: boolean) => T): Promise<T> {
    await assertBenefits(ctx, 'view', ENTITY, certificateId);
    await assertNotOwnRecord(ctx, 'certificate', certificateId);
    const named = await readBenefits(ctx, async (db) => isNamedSignerInTx(db, ctx, (await readCertificateInTx(db, ctx, certificateId)).bookId, now));
    if (!named) await refuseHr(ctx, ENTITY, certificateId, 'ERP_BENEFIT_NOT_THE_SIGNER');
    return readBenefits(ctx, async (db) => {
        const c = await readCertificateInTx(db, ctx, certificateId);
        const stored = await readStoredCertificateInTx(db, ctx.tenantId, c.id);
        if (contentDigest(stored.content) !== c.contentHash) throw contentAltered();
        const shown = show(c, stored, await isErpRehearsalInTx(db, ctx.tenantId));
        await logEvent(db, ctx, { action, entityType: ENTITY, entityId: c.id, detailsJson: { category: 'access', event: action.toLowerCase(), bookId: c.bookId } });
        return shown;
    });
}

export async function readNoiCertificateContent(ctx: RequestContext, certificateId: string, now: Date = new Date()): Promise<BenefitCertificateContent> {
    return readWhole(ctx, certificateId, 'ERP_NOI_CERTIFICATE_READ', now, (c, stored) => ({
        id: c.id, recordCode: c.recordCode, status: c.certificateStatus, contentHash: c.contentHash, content: stored.content,
    }));
}

/** What the signer types into НОИ's form, item by item. Only an approved certificate is filed. */
export async function exportNoiControlSheet(ctx: RequestContext, certificateId: string, locale: SheetLocale, now: Date = new Date()): Promise<{ readonly csv: string; readonly filename: string }> {
    return readWhole(ctx, certificateId, 'ERP_NOI_CERTIFICATE_SHEET_EXPORTED', now, (c, stored, rehearsal) => {
        if (c.certificateStatus !== 'APPROVED') throw new ConflictError('Only an approved certificate is filed.', { reason: 'ERP_BENEFIT_NOT_APPROVED' });
        const head = locale === 'bg' ? ['Точка', 'Поле', 'Стойност'] : ['Item', 'Field', 'Value'];
        return {
            csv: toCsv(markedRows([head, ...sheetRows(stored.content, c.recordCode, locale).map((r) => [r.item, r.label, r.value])], rehearsal)),
            // The name on a shared disk says nothing about whose it is.
            filename: `noi-certificate-${c.id.slice(-8)}.csv`,
        };
    });
}

/** The file НОИ would read. Refused by name until its layout can be checked. */
export async function exportNoiCertificateFile(ctx: RequestContext, certificateId: string): Promise<never> {
    await assertBenefits(ctx, 'view', ENTITY, certificateId);
    throw new ConflictError('ERP writes no file for НОИ yet: its layout could not be checked. File from the control sheet.', { reason: 'ERP_BENEFIT_LAYOUT_NOT_PINNED' });
}
