/**
 * Changes after НОИ accepted a certificate, and the log of the papers the
 * employer was handed (Inflect Business P32.1). What was recorded is never
 * rewritten: a mistake is withdrawn and recorded anew.
 */
import type { PrismaTx } from '@/lib/db-context';
import type { RequestContext } from '@/app-layer/types';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest, ConflictError } from '@/lib/errors/types';
import { toCsv } from '@/lib/csv/format-csv';
import { dateAsDay, dayAsDate } from '@/lib/erp/books';
import { changeDueOn, changeProblem, happensOnce, type BenefitChangeDetails } from '@/lib/erp/benefits/changes';
import { standingOf } from '@/lib/erp/benefits/certificates';
import { keepUntil } from '@/lib/erp/benefits/deadlines';
import { CHANGE_KINDS } from '@/lib/erp/benefits/noi-codes';
import type { SheetLocale, Words } from '@/lib/erp/benefits/noi-words';
import type { BenefitChangeView, BenefitPaperLog, BenefitPaperRow, RecordChangeInput } from '@/lib/erp/benefits/wire';
import { markedRows } from '@/lib/erp/cutover/test-mark';
import { addCalendarDays } from '@/lib/working-days';
import { isErpRehearsalInTx } from '../../cutover/authority';
import { assertErpCommandId, erpStaleVersion } from '../../policy';
import { readEmploymentInTx } from '../employment-views';
import { assertNotOwnRecord } from '../own';
import { invalidField, readPayrollBookInTx, requireOneOf } from '../payroll/setup';
import { openEmploymentWhere } from '../policy';
import { actorId, employeeNamesInTx, lockEmploymentInTx, lockTimeMonthsInTx, requireDay, todayIn } from '../records';
import { changeIn, needsCertificate } from './change-records';
import { changeStanding, documentOf, documentRow, documentSelect, readDocumentInTx, type ChangeRecord } from './document-records';
import { assertBenefits, benefitDigest, commandReused, optionalText, readBenefits, requireText, writeBenefits } from './gate';

const ENTITY = 'ErpBenefitChange';
/** More papers than one employer is handed in a year. */
const LOG_MAX = 5_000;

export function changeView(c: ChangeRecord, timeZone: string, may: boolean, now: Date): BenefitChangeView {
    const at = changeStanding(c, timeZone, now);
    const waits = at !== null && (at.state === 'TO_PREPARE' || at.state === 'RETURNED');
    return {
        id: c.id, receivedOn: c.receivedOn, dueOn: at?.dueOn ?? c.dueOn, details: c.details, state: at?.state ?? 'WITHDRAWN', overdue: at?.overdue ?? false,
        certificate: at?.certificate ?? null, version: c.version, can: { prepare: may && waits, withdraw: may && waits },
    };
}

function cleanChange(d: BenefitChangeDetails): BenefitChangeDetails {
    const day = (value: string | null, field: string) => (value === null ? null : requireDay(value, field));
    return {
        kinds: d.kinds.map((k) => requireOneOf(k, CHANGE_KINDS, 'details.kinds')), since: day(d.since, 'details.since'), diedOn: day(d.diedOn, 'details.diedOn'),
        paidLeave: d.paidLeave && {
            from: requireDay(d.paidLeave.from, 'details.paidLeave.from'), to: requireDay(d.paidLeave.to, 'details.paidLeave.to'),
            orderNumber: requireText(d.paidLeave.orderNumber, 'details.paidLeave.orderNumber', 1, 15), orderedOn: requireDay(d.paidLeave.orderedOn, 'details.paidLeave.orderedOn'),
        },
        otherText: optionalText(d.otherText, 'details.otherText', 250), logNumber: optionalText(d.logNumber, 'details.logNumber', 15),
    };
}

/** The first day without the contract; null while it runs. */
export async function endedFromInTx(db: PrismaTx, ctx: RequestContext, employmentId: string): Promise<string | null> {
    const { endedOn } = await readEmploymentInTx(db, ctx, employmentId);
    return endedOn && addCalendarDays(dateAsDay(endedOn), 1);
}

const logChange = (db: PrismaTx, ctx: RequestContext, action: string, changeId: string) =>
    logEvent(db, ctx, { action, entityType: ENTITY, entityId: changeId, detailsJson: { category: 'custom', event: action.toLowerCase() } });

export async function recordBenefitChange(ctx: RequestContext, documentId: string, input: RecordChangeInput, now: Date = new Date()): Promise<BenefitChangeView & { readonly replayed: boolean }> {
    await assertBenefits(ctx, 'manage', ENTITY);
    const commandId = assertErpCommandId(input.commandId);
    await assertNotOwnRecord(ctx, 'sickDocument', documentId);
    const details = cleanChange(input.details);
    const receivedOn = requireDay(input.receivedOn, 'receivedOn');
    const commandHash = benefitDigest('command', { documentId, receivedOn, details });
    return writeBenefits(ctx, async (db) => {
        const peek = await readDocumentInTx(db, ctx, documentId);
        await lockTimeMonthsInTx(db, ctx.tenantId, peek.bookId);
        await lockEmploymentInTx(db, ctx.tenantId, peek.employmentId);
        const d = await readDocumentInTx(db, ctx, documentId);
        const shown = async (id: string, replayed: boolean) => ({ ...changeView(changeIn(await readDocumentInTx(db, ctx, documentId), id), d.employment.timeZone, true, now), replayed });
        const before = await db.erpBenefitChange.findFirst({ where: { tenantId: ctx.tenantId, commandId }, select: { id: true, commandHash: true } });
        if (before) {
            if (before.commandHash !== commandHash) throw commandReused();
            return shown(before.id, true);
        }
        if (d.documentStatus !== 'RECORDED') throw new ConflictError('This document is not at that step.', { reason: 'ERP_BENEFIT_STEP' });
        if (standingOf(d.certificates) === null) throw needsCertificate();
        if (receivedOn > todayIn(d.employment.timeZone, now) || receivedOn < d.presentedOn) {
            throw badRequest('A change becomes known after the paper was handed over, and never on a day to come.', invalidField('receivedOn'));
        }
        const problem = changeProblem(details, d.details, receivedOn);
        if (problem !== null) throw badRequest('This change is not complete, or does not fit this document.', { reason: 'ERP_BENEFIT_CHANGE_INVALID', problem });
        if (details.kinds.includes('EMPLOYMENT_ENDED') && details.since !== (await endedFromInTx(db, ctx, d.employmentId))) {
            throw new ConflictError('The employment record says otherwise. Record the end of the contract first, and use the day after the last one worked.', { reason: 'ERP_BENEFIT_CHANGE_NOT_ENDED' });
        }
        if (d.changes.some((c) => !c.withdrawn && c.details.kinds.some((k) => happensOnce(k) && details.kinds.includes(k)))) {
            throw new ConflictError('This change is already recorded for this document.', { reason: 'ERP_BENEFIT_CHANGE_RECORDED' });
        }
        const made = await db.erpBenefitChange.create({
            data: {
                tenantId: ctx.tenantId, bookId: d.bookId, employmentId: d.employmentId, documentId: d.id, receivedOn: dayAsDate(receivedOn),
                dueOn: dayAsDate(changeDueOn(receivedOn)), benefitChangeDetails: JSON.stringify(details), changeHash: benefitDigest('change', { receivedOn, details }),
                recordedByUserId: actorId(ctx), commandId, commandHash,
            },
            select: { id: true },
        });
        await logChange(db, ctx, 'ERP_BENEFIT_CHANGE_RECORDED', made.id);
        return shown(made.id, false);
    });
}

/** Recorded in error: final, and only while НОИ holds nothing of it. */
export async function withdrawBenefitChange(ctx: RequestContext, documentId: string, changeId: string, input: { readonly expectedVersion: number }, now: Date = new Date()): Promise<BenefitChangeView & { readonly replayed: boolean }> {
    await assertBenefits(ctx, 'manage', ENTITY);
    await assertNotOwnRecord(ctx, 'sickDocument', documentId);
    return writeBenefits(ctx, async (db) => {
        const peek = await readDocumentInTx(db, ctx, documentId);
        await lockTimeMonthsInTx(db, ctx.tenantId, peek.bookId);
        await lockEmploymentInTx(db, ctx.tenantId, peek.employmentId);
        const d = await readDocumentInTx(db, ctx, documentId);
        const c = changeIn(d, changeId);
        const zone = d.employment.timeZone;
        if (c.withdrawn && c.version === input.expectedVersion + 1) return { ...changeView(c, zone, true, now), replayed: true };
        if (c.version !== input.expectedVersion) throw erpStaleVersion('change', changeView(c, zone, true, now));
        if (!changeView(c, zone, true, now).can.withdraw) throw new ConflictError('This change has a certificate that is open or accepted.', { reason: 'ERP_BENEFIT_STEP' });
        const { count } = await db.erpBenefitChange.updateMany({
            where: { id: c.id, tenantId: ctx.tenantId, version: c.version },
            data: { changeStatus: 'WITHDRAWN', withdrawnByUserId: actorId(ctx), withdrawnAt: now, version: c.version + 1 },
        });
        if (count !== 1) throw erpStaleVersion('change', null);
        await logChange(db, ctx, 'ERP_BENEFIT_CHANGE_WITHDRAWN', c.id);
        return { ...changeView(changeIn(await readDocumentInTx(db, ctx, documentId), c.id), zone, true, now), replayed: false };
    });
}

// ─── The log of papers ─────────────────────────────────────────────────────

export interface PaperLogInput {
    readonly bookId: string;
    readonly year: number;
}

async function paperLogInTx(db: PrismaTx, ctx: RequestContext, input: PaperLogInput, now: Date): Promise<BenefitPaperLog> {
    await readPayrollBookInTx(db, ctx, input.bookId, false);
    const within = { gte: dayAsDate(`${input.year}-01-01`), lte: dayAsDate(`${input.year}-12-31`) };
    const found = await db.erpSickDocument.findMany({
        where: {
            tenantId: ctx.tenantId, bookId: input.bookId, employment: openEmploymentWhere(ctx), documentStatus: { not: 'CANCELLED' },
            OR: [{ presentedOn: within }, { changes: { some: { receivedOn: within } } }],
        },
        select: documentSelect, orderBy: [{ presentedOn: 'asc' }, { id: 'asc' }], take: LOG_MAX + 1,
    });
    const documents = found.slice(0, LOG_MAX).map(documentOf);
    const names = await employeeNamesInTx(db, ctx.tenantId, documents.map((d) => d.employment.employeeId));
    const isIn = (day: string) => day.startsWith(`${input.year}-`);
    const rows = documents.flatMap((d): BenefitPaperRow[] => {
        const row = documentRow(d, names.get(d.employment.employeeId) ?? '', now);
        const shared = { documentId: d.id, person: row.person };
        const held = (certificates: typeof d.certificates) => certificates.findLast((c) => c.acceptedReference !== null)?.acceptedReference ?? null;
        return [
            ...(isIn(d.presentedOn) ? [{
                ...shared, kind: d.documentKind, logNumber: d.details.logNumber, receivedOn: d.presentedOn, dueOn: row.dueOn, state: row.state,
                acceptedReference: held(d.certificates), keepUntil: keepUntil(d.presentedOn),
            }] : []),
            // A change the employer found in its own books came on no paper.
            ...d.changes.filter((c) => c.details.logNumber !== null && isIn(c.receivedOn)).map((c) => {
                const view = changeView(c, d.employment.timeZone, false, now);
                return {
                    ...shared, kind: 'CHANGE_DECLARATION' as const, logNumber: c.details.logNumber ?? '', receivedOn: c.receivedOn, dueOn: view.dueOn, state: view.state,
                    acceptedReference: held(c.certificates), keepUntil: keepUntil(c.receivedOn),
                };
            }),
        ];
    });
    rows.sort((a, b) => (a.receivedOn < b.receivedOn ? -1 : a.receivedOn > b.receivedOn ? 1 : a.logNumber.localeCompare(b.logNumber, 'bg', { numeric: true })));
    await logEvent(db, ctx, {
        action: 'ERP_BENEFIT_LOG_READ', entityType: 'ErpSickDocument', entityId: '-',
        detailsJson: { category: 'access', event: 'erp_benefit_log_read', bookId: input.bookId, year: input.year, rows: rows.length },
    });
    return { rows, truncated: found.length > LOG_MAX };
}

/** Every paper handed over in a year, in the order it came. Who is away is health data, so the read goes on record. */
export async function readBenefitPaperLog(ctx: RequestContext, input: PaperLogInput, now: Date = new Date()): Promise<BenefitPaperLog> {
    await assertBenefits(ctx, 'view', 'ErpSickDocument');
    return readBenefits(ctx, (db) => paperLogInTx(db, ctx, input, now));
}

const HEAD: readonly Words[] = [
    { bg: 'Входящ №', en: 'Log number' }, { bg: 'Постъпил на', en: 'Received on' }, { bg: 'Документ', en: 'Document' }, { bg: 'Лице', en: 'Person' },
    { bg: 'Правоотношение №', en: 'Employment number' }, { bg: 'Срок към НОИ', en: 'Due at НОИ' }, { bg: 'Входящ № на НОИ', en: 'НОИ number' }, { bg: 'Пази се до', en: 'Keep until' },
];
const KIND: Readonly<Record<BenefitPaperRow['kind'], Words>> = {
    SICK_NOTE: { bg: 'болничен лист', en: 'sick note' }, BENEFIT_APPLICATION: { bg: 'заявление-декларация', en: 'application' },
    CHANGE_DECLARATION: { bg: 'декларация за промяна', en: 'declaration of a change' },
};
const shownDay = (day: string) => day.split('-').reverse().join('.');

/** The same log as a file, for the employer's own archive. */
export async function exportBenefitPaperLog(ctx: RequestContext, input: PaperLogInput, locale: SheetLocale, now: Date = new Date()): Promise<{ readonly csv: string; readonly filename: string }> {
    await assertBenefits(ctx, 'view', 'ErpSickDocument');
    return readBenefits(ctx, async (db) => {
        const { rows, truncated } = await paperLogInTx(db, ctx, input, now);
        if (truncated) throw new ConflictError('More papers were handed over that year than one file holds.', { reason: 'ERP_BENEFIT_LOG_TOO_LONG' });
        const lines = rows.map((r) => [
            r.logNumber, shownDay(r.receivedOn), KIND[r.kind][locale], r.person.name, r.person.employmentNumber, shownDay(r.dueOn), r.acceptedReference ?? '', shownDay(r.keepUntil),
        ]);
        return { csv: toCsv(markedRows([HEAD.map((h) => h[locale]), ...lines], await isErpRehearsalInTx(db, ctx.tenantId))), filename: `noi-papers-${input.year}.csv` };
    });
}
