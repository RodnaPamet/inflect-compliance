/**
 * The register of sick notes and benefit applications an employer was handed
 * (Inflect Business P24.2): record, change, hold while appealed, release,
 * withdraw.
 *
 * A document is changed or withdrawn whatever its certificate's step: the
 * certificate keeps what it said, its approval then finds the records moved,
 * and what НОИ already holds is corrected or deleted by the next one.
 *
 * Every write goes through `updateMany`: the audit extension copies the plain
 * columns of an `update`, and here a date beside a person says who was ill.
 */
import type { Prisma } from '@prisma/client';
import type { PrismaTx } from '@/lib/db-context';
import type { RequestContext } from '@/app-layer/types';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest, ConflictError } from '@/lib/errors/types';
import { dateAsDay, dayAsDate } from '@/lib/erp/books';
import { isSickNote, kindOf, documentNumberOf, leaveStartOf, WITHDRAWAL_CODES, type DocumentDetails, type ServiceStatement, type WithdrawalCode } from '@/lib/erp/benefits/contract';
import { certificateDueOn, keepUntil, lastCorrectionOn } from '@/lib/erp/benefits/deadlines';
import { documentStateOf, isOpenState, standingOf, STATED_WHEN_PREPARING } from '@/lib/erp/benefits/certificates';
import type { BenefitDocumentDetail, BenefitDocumentRow, BenefitPage, ChangeDocumentInput, RecordDocumentInput } from '@/lib/erp/benefits/wire';
import { assertErpCommandId, erpPageSize, erpStaleVersion, isErpRecordId } from '../../policy';
import { readEmploymentInTx } from '../employment-views';
import { assertNotOwnRecord, ownEmployeeIdsInTx } from '../own';
import { invalidField, readPayrollBookInTx, requireOneOf } from '../payroll/setup';
import { openEmploymentWhere } from '../policy';
import { actorId, employeeNamesInTx, lockEmploymentInTx, lockTimeMonthsInTx, memberNamesInTx, requireDay, todayIn } from '../records';
import { cleanDetails, cleanPresentedOn, cleanService } from './document-input';
import { documentOf, documentRow, documentSelect, readDocumentInTx, type DocumentRecord } from './document-records';
import { assertBenefits, benefitDigest, commandReused, mayBenefits, readBenefits, requireText, writeBenefits } from './gate';
import { changeView, endedFromInTx } from './changes';
import { planInTx } from './sources';

const ENTITY = 'ErpSickDocument';
/** Rows read for one page before it ends early, when a filter leaves most of them out. */
const SCAN = 100;
const SCANS = 5;

// ─── Reading ───────────────────────────────────────────────────────────────

export interface BenefitDocumentsInput {
    readonly bookId?: string;
    readonly employmentId?: string;
    /** Only those something is still to be prepared, filed or answered for. */
    readonly openOnly?: boolean;
    readonly cursor?: string;
    readonly limit?: number;
}

function afterCursor(cursor: string | undefined): Prisma.ErpSickDocumentWhereInput {
    if (cursor === undefined) return {};
    const [day, id] = [cursor.slice(0, 10), cursor.slice(11)];
    if (cursor[10] !== '_' || !isErpRecordId(id)) throw badRequest('The page cursor is not valid.', invalidField('cursor'));
    const dueOn = dayAsDate(requireDay(day, 'cursor'));
    return { OR: [{ dueOn: { lt: dueOn } }, { dueOn, id: { lt: id } }] };
}

/**
 * The register, the latest due first: who, by when and at which step, and
 * never the number or the reason. A page may hold fewer rows than asked for
 * and still name a next one.
 */
export async function listBenefitDocuments(ctx: RequestContext, input: BenefitDocumentsInput = {}, now: Date = new Date()): Promise<BenefitPage<BenefitDocumentRow>> {
    await assertBenefits(ctx, 'view', ENTITY);
    const take = erpPageSize(input.limit);
    const where: Prisma.ErpSickDocumentWhereInput = {
        tenantId: ctx.tenantId, employment: openEmploymentWhere(ctx),
        ...(input.bookId === undefined ? {} : { bookId: input.bookId }), ...(input.employmentId === undefined ? {} : { employmentId: input.employmentId }),
    };
    return readBenefits(ctx, async (db) => {
        const kept: DocumentRecord[] = [];
        let after = input.cursor;
        let more = true;
        for (let i = 0; i < SCANS && more && kept.length < take; i += 1) { // guardrail-allow: n+1 (a keyset scan of at most SCANS pages, each needing the last one's cursor)
            const found = await db.erpSickDocument.findMany({
                where: { AND: [where, afterCursor(after)] }, select: documentSelect, orderBy: [{ dueOn: 'desc' }, { id: 'desc' }], take: SCAN + 1,
            });
            const batch = found.slice(0, SCAN).map(documentOf);
            more = found.length > SCAN;
            for (const [n, d] of batch.entries()) {
                after = `${d.dueOn}_${d.id}`;
                const row = documentRow(d, '', now);
                if (input.openOnly !== true || isOpenState(row.state) || row.changeDueOn !== null) kept.push(d);
                if (kept.length === take) {
                    more = more || n < batch.length - 1;
                    break;
                }
            }
        }
        const names = await employeeNamesInTx(db, ctx.tenantId, kept.map((d) => d.employment.employeeId));
        return { rows: kept.map((d) => documentRow(d, names.get(d.employment.employeeId) ?? '', now)), nextCursor: more && after !== undefined ? after : null };
    });
}

async function absencesToLinkInTx(db: PrismaTx, ctx: RequestContext, d: DocumentRecord) {
    if (!isSickNote(d.details)) return [];
    const rows = await db.erpAbsence.findMany({
        where: {
            tenantId: ctx.tenantId, employmentId: d.employmentId, absenceKind: 'SICKNESS', absenceStatus: 'APPROVED',
            startsOn: { lte: dayAsDate(d.details.leaveTo) }, endsOn: { gte: dayAsDate(d.details.leaveFrom) },
        },
        select: { id: true, startsOn: true, endsOn: true }, orderBy: { startsOn: 'asc' }, take: SCAN,
    });
    return rows.map((a) => ({ id: a.id, from: dateAsDay(a.startsOn), to: dateAsDay(a.endsOn) }));
}

/** One document whole, with what it still needs. The read goes on record. */
export async function readBenefitDocument(ctx: RequestContext, documentId: string, now: Date = new Date()): Promise<BenefitDocumentDetail> {
    await assertBenefits(ctx, 'view', ENTITY, documentId);
    return readBenefits(ctx, async (db) => {
        const d = await readDocumentInTx(db, ctx, documentId);
        const view = await detailInTx(db, ctx, d, now);
        await logEvent(db, ctx, {
            action: 'ERP_BENEFIT_DOCUMENT_READ', entityType: ENTITY, entityId: d.id, detailsJson: { category: 'access', event: 'erp_benefit_document_read' },
        });
        return view;
    });
}

async function detailInTx(db: PrismaTx, ctx: RequestContext, d: DocumentRecord, now: Date): Promise<BenefitDocumentDetail> {
    const names = await employeeNamesInTx(db, ctx.tenantId, [d.employment.employeeId]);
    const people = await memberNamesInTx(db, ctx.tenantId, [d.serviceStatedByUserId]);
    const { worked, next } = await planInTx(db, ctx, d, {});
    const absence = d.absenceId === null ? null : await db.erpAbsence.findFirst({
        where: { id: d.absenceId, tenantId: ctx.tenantId }, select: { id: true, startsOn: true, endsOn: true, absenceStatus: true },
    });
    const live = d.documentStatus === 'RECORDED' || d.documentStatus === 'ON_HOLD';
    const zone = d.employment.timeZone;
    const recorded = d.changes.filter((c) => !c.withdrawn);
    // An account counts as told once НОИ took it, so a change still on its way is left out here.
    const toReport = d.documentStatus !== 'RECORDED' ? [] : worked.toReport.filter((kind) => !recorded.some((c) =>
        c.details.kinds.includes(kind) && (kind !== 'ACCOUNT_CHANGED' || isOpenState(documentStateOf('RECORDED', c.certificates)))));
    const may = mayBenefits(ctx, 'manage') && !(await ownEmployeeIdsInTx(db, ctx)).has(d.employment.employeeId);
    return {
        ...documentRow(d, names.get(d.employment.employeeId) ?? '', now), details: d.details,
        absence: absence && { id: absence.id, from: dateAsDay(absence.startsOn), to: dateAsDay(absence.endsOn), status: absence.absenceStatus },
        service: d.service && {
            ...d.service, statedByName: people.get(d.serviceStatedByUserId ?? '') ?? null, statedAt: (d.serviceStatedAt as Date).toISOString(),
        },
        hold: d.heldAt === null ? null : { reference: d.sickHoldReference ?? '', heldAt: d.heldAt.toISOString(), releasedAt: d.releasedAt?.toISOString() ?? null },
        withdrawalCode: d.withdrawalCode, keepUntil: keepUntil(d.presentedOn),
        lastCorrectionOn: lastCorrectionOn(leaveStartOf(d.details)), next,
        problems: live ? worked.built.problems : [], warnings: live ? worked.built.warnings : [], certificates: d.certificates.map((c) => c.summary),
        changes: d.changes.map((c) => changeView(c, zone, may && d.documentStatus === 'RECORDED', now)), toReport, endedFrom: await endedFromInTx(db, ctx, d.employmentId),
        absencesToLink: live && d.absenceId === null ? await absencesToLinkInTx(db, ctx, d) : [],
        can: {
            change: may && live, hold: may && d.documentStatus === 'RECORDED', release: may && d.documentStatus === 'ON_HOLD', withdraw: may && live,
            prepare: may && next.code !== null && (next.code === 'DELETE' || worked.built.problems.every((p) => STATED_WHEN_PREPARING.includes(p))),
            // What is only said on the certificate, a leave cut short for one, may change after НОИ accepted it.
            restate: may && next.why === 'NOTHING_CHANGED' && worked.built.payload !== null,
            recordChange: may && d.documentStatus === 'RECORDED' && standingOf(d.certificates) !== null,
        },
    };
}

// ─── Writing ───────────────────────────────────────────────────────────────

const numberDigest = (details: DocumentDetails) => benefitDigest('number', documentNumberOf(details));

/** One employment holds a number once; the database also keeps it one person's. */
async function assertNumberFreeInTx(db: PrismaTx, ctx: RequestContext, employmentId: string, sickNumberHash: string, exceptId: string): Promise<void> {
    const taken = await db.erpSickDocument.findFirst({
        where: { tenantId: ctx.tenantId, employmentId, sickNumberHash, documentStatus: { not: 'CANCELLED' }, id: { not: exceptId } }, select: { id: true },
    });
    if (taken) throw new ConflictError('This document is already recorded for this employment.', { reason: 'ERP_BENEFIT_NUMBER_TAKEN' });
}

/** Only sickness of the same employment that stands, on days the note covers. */
async function assertAbsenceFitsInTx(db: PrismaTx, ctx: RequestContext, employmentId: string, absenceId: string, details: DocumentDetails): Promise<void> {
    const found = isSickNote(details) && isErpRecordId(absenceId) && await db.erpAbsence.findFirst({
        where: {
            id: absenceId, tenantId: ctx.tenantId, employmentId, absenceKind: 'SICKNESS', absenceStatus: 'APPROVED',
            startsOn: { lte: dayAsDate(details.leaveTo) }, endsOn: { gte: dayAsDate(details.leaveFrom) },
        },
        select: { id: true },
    });
    if (!found) throw new ConflictError('Choose a recorded absence of the same employment on these days.', { reason: 'ERP_BENEFIT_ABSENCE' });
}

interface Paper {
    readonly details: DocumentDetails;
    readonly presentedOn: string;
    readonly absenceId: string | null;
    readonly service: ServiceStatement | null;
}
const paperDigest = (p: Paper) => benefitDigest('document', p);

const logDocument = (db: PrismaTx, ctx: RequestContext, action: string, documentId: string, more: Prisma.InputJsonObject = {}) =>
    logEvent(db, ctx, { action, entityType: ENTITY, entityId: documentId, detailsJson: { category: 'custom', event: action.toLowerCase(), ...more } });

const rowInTx = async (db: PrismaTx, ctx: RequestContext, documentId: string, now: Date): Promise<BenefitDocumentRow> => {
    const d = await readDocumentInTx(db, ctx, documentId);
    return documentRow(d, (await employeeNamesInTx(db, ctx.tenantId, [d.employment.employeeId])).get(d.employment.employeeId) ?? '', now);
};

export async function recordBenefitDocument(ctx: RequestContext, input: RecordDocumentInput, now: Date = new Date()): Promise<BenefitDocumentRow & { readonly replayed: boolean }> {
    await assertBenefits(ctx, 'manage', ENTITY);
    const commandId = assertErpCommandId(input.commandId);
    await assertNotOwnRecord(ctx, 'employment', input.employmentId);
    const details = cleanDetails(input.details);
    const service = input.service ? cleanService(input.service) : null;
    return writeBenefits(ctx, async (db) => {
        const peek = await readEmploymentInTx(db, ctx, input.employmentId);
        await lockTimeMonthsInTx(db, ctx.tenantId, peek.bookId);
        await lockEmploymentInTx(db, ctx.tenantId, peek.id);
        const presentedOn = cleanPresentedOn(input.presentedOn, details, peek.timeZone, now);
        const paper: Paper = { details, presentedOn, absenceId: input.absenceId ?? null, service };
        const commandHash = benefitDigest('command', { employmentId: peek.id, paper });
        const before = await db.erpSickDocument.findFirst({ where: { tenantId: ctx.tenantId, commandId }, select: { id: true, commandHash: true } });
        if (before) {
            if (before.commandHash !== commandHash) throw commandReused();
            return { ...(await rowInTx(db, ctx, before.id, now)), replayed: true };
        }
        await readPayrollBookInTx(db, ctx, peek.bookId, true);
        const e = await readEmploymentInTx(db, ctx, peek.id);
        if (e.status === 'CANCELLED' || e.actualStartOn === null) {
            throw new ConflictError('This person has not started work under this contract.', { reason: 'ERP_BENEFIT_NOT_EMPLOYED' });
        }
        const sickNumberHash = numberDigest(details);
        await assertNumberFreeInTx(db, ctx, e.id, sickNumberHash, '-');
        if (paper.absenceId !== null) await assertAbsenceFitsInTx(db, ctx, e.id, paper.absenceId, details);
        const made = await db.erpSickDocument.create({
            data: {
                tenantId: ctx.tenantId, bookId: e.bookId, employmentId: e.id, absenceId: paper.absenceId, documentKind: kindOf(details), documentStatus: 'RECORDED',
                presentedOn: dayAsDate(presentedOn), dueOn: dayAsDate(certificateDueOn(presentedOn)), sickDocumentDetails: JSON.stringify(details),
                sickNumberHash, sickDocumentHash: paperDigest(paper), recordedByUserId: actorId(ctx), commandId, commandHash,
                ...(service ? { insuredServiceStatement: JSON.stringify(service), serviceStatedByUserId: actorId(ctx), serviceStatedAt: now } : {}),
            },
            select: { id: true },
        });
        await logDocument(db, ctx, 'ERP_BENEFIT_DOCUMENT_RECORDED', made.id);
        return { ...(await rowInTx(db, ctx, made.id, now)), replayed: false };
    });
}

interface Move {
    /** The act already happened, by this person, at the version they named. */
    readonly inEffect: (d: DocumentRecord) => boolean;
    readonly write: (db: PrismaTx, d: DocumentRecord) => Promise<{ data: Prisma.ErpSickDocumentUncheckedUpdateManyInput; action: string; codes?: Prisma.InputJsonObject }>;
}

/** Every later act on a document: the keys, the caller's own record, the locks, the version, one write. */
async function moveDocument(ctx: RequestContext, documentId: string, expectedVersion: number, now: Date, move: Move) {
    await assertBenefits(ctx, 'manage', ENTITY, documentId);
    await assertNotOwnRecord(ctx, 'sickDocument', documentId);
    return writeBenefits(ctx, async (db) => {
        const peek = await readDocumentInTx(db, ctx, documentId);
        await lockTimeMonthsInTx(db, ctx.tenantId, peek.bookId);
        await lockEmploymentInTx(db, ctx.tenantId, peek.employmentId);
        const d = await readDocumentInTx(db, ctx, documentId);
        if (d.version === expectedVersion + 1 && move.inEffect(d)) return { ...(await rowInTx(db, ctx, d.id, now)), replayed: true };
        if (d.version !== expectedVersion) throw erpStaleVersion('document', await rowInTx(db, ctx, d.id, now));
        const { data, action, codes } = await move.write(db, d);
        const { count } = await db.erpSickDocument.updateMany({
            where: { id: d.id, tenantId: ctx.tenantId, version: d.version }, data: { ...data, version: d.version + 1 },
        });
        if (count !== 1) throw erpStaleVersion('document', null);
        await logDocument(db, ctx, action, d.id, codes);
        return { ...(await rowInTx(db, ctx, d.id, now)), replayed: false };
    });
}

const wrongStep = () => new ConflictError('This document is not at that step.', { reason: 'ERP_BENEFIT_STEP' });

/** Correct what was typed, link the absence, or state the insured service. */
export async function changeBenefitDocument(ctx: RequestContext, documentId: string, input: ChangeDocumentInput, now: Date = new Date()) {
    const details = input.details && cleanDetails(input.details);
    const service = input.service && cleanService(input.service);
    const paperOf = (d: DocumentRecord): Paper => {
        const says = details ?? d.details;
        return {
            details: says, presentedOn: input.presentedOn === undefined ? d.presentedOn : cleanPresentedOn(input.presentedOn, says, d.employment.timeZone, now),
            absenceId: input.absenceId === undefined ? d.absenceId : input.absenceId, service: service ?? d.service,
        };
    };
    return moveDocument(ctx, documentId, input.expectedVersion, now, {
        inEffect: (d) => paperDigest(paperOf(d)) === d.sickDocumentHash,
        write: async (db, d) => {
            if (d.documentStatus !== 'RECORDED' && d.documentStatus !== 'ON_HOLD') throw wrongStep();
            const paper = paperOf(d);
            if (kindOf(paper.details) !== d.documentKind) throw badRequest('A sick note does not become an application. Withdraw it and record the other.', invalidField('details'));
            const sickNumberHash = numberDigest(paper.details);
            await assertNumberFreeInTx(db, ctx, d.employmentId, sickNumberHash, d.id);
            if (paper.absenceId !== null && (paper.absenceId !== d.absenceId || details)) await assertAbsenceFitsInTx(db, ctx, d.employmentId, paper.absenceId, paper.details);
            // A release put the day back once; the paper's own day never brings it forward again.
            const due = [certificateDueOn(paper.presentedOn), ...(d.releasedAt ? [certificateDueOn(todayIn(d.employment.timeZone, d.releasedAt))] : [])].sort();
            return {
                action: 'ERP_BENEFIT_DOCUMENT_CHANGED',
                codes: { changed: (['details', 'presentedOn', 'absenceId', 'service'] as const).filter((k) => input[k] !== undefined) },
                data: {
                    sickDocumentDetails: JSON.stringify(paper.details), sickNumberHash, sickDocumentHash: paperDigest(paper), absenceId: paper.absenceId,
                    presentedOn: dayAsDate(paper.presentedOn), dueOn: dayAsDate(due[due.length - 1]),
                    ...(service ? { insuredServiceStatement: JSON.stringify(service), serviceStatedByUserId: actorId(ctx), serviceStatedAt: now } : {}),
                },
            };
        },
    });
}

/** The note is under appeal: nothing is certified until it is decided. */
export async function holdBenefitDocument(ctx: RequestContext, documentId: string, input: { readonly expectedVersion: number; readonly reference: string }, now: Date = new Date()) {
    const reference = requireText(input.reference, 'reference', 3, 500);
    return moveDocument(ctx, documentId, input.expectedVersion, now, {
        inEffect: (d) => d.documentStatus === 'ON_HOLD' && d.heldByUserId === ctx.userId && d.sickHoldReference === reference,
        write: async (_db, d) => {
            if (d.documentStatus !== 'RECORDED') throw wrongStep();
            return {
                action: 'ERP_BENEFIT_DOCUMENT_HELD',
                data: { documentStatus: 'ON_HOLD', sickHoldReference: reference, heldByUserId: actorId(ctx), heldAt: now, releasedByUserId: null, releasedAt: null },
            };
        },
    });
}

/** The appeal is over and the note stands: the clock starts again from today. */
export async function releaseBenefitDocument(ctx: RequestContext, documentId: string, input: { readonly expectedVersion: number }, now: Date = new Date()) {
    return moveDocument(ctx, documentId, input.expectedVersion, now, {
        inEffect: (d) => d.documentStatus === 'RECORDED' && d.releasedByUserId === ctx.userId,
        write: async (_db, d) => {
            if (d.documentStatus !== 'ON_HOLD') throw wrongStep();
            return {
                action: 'ERP_BENEFIT_DOCUMENT_RELEASED',
                data: {
                    documentStatus: 'RECORDED', releasedByUserId: actorId(ctx), releasedAt: now,
                    dueOn: dayAsDate(certificateDueOn(todayIn(d.employment.timeZone, now))),
                },
            };
        },
    });
}

/** Annulled by who issued it, issued anew, or never this person's: final. What НОИ holds is then deleted. */
export async function withdrawBenefitDocument(ctx: RequestContext, documentId: string, input: { readonly expectedVersion: number; readonly code: WithdrawalCode }, now: Date = new Date()) {
    const code = requireOneOf(input.code, WITHDRAWAL_CODES, 'code');
    return moveDocument(ctx, documentId, input.expectedVersion, now, {
        inEffect: (d) => d.withdrawalCode === code && d.withdrawnByUserId === ctx.userId,
        write: async (_db, d) => {
            if (d.documentStatus !== 'RECORDED' && d.documentStatus !== 'ON_HOLD') throw wrongStep();
            return {
                action: 'ERP_BENEFIT_DOCUMENT_WITHDRAWN', codes: { code },
                data: { documentStatus: code === 'RECORDED_IN_ERROR' ? 'CANCELLED' : 'ANNULLED', withdrawalCode: code, withdrawnByUserId: actorId(ctx), withdrawnAt: now },
            };
        },
    });
}
