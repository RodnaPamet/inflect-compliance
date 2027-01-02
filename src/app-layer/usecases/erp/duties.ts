/**
 * The deadlines of a book: one list of every duty with a date, and how each
 * stands (Inflect Business P30.3).
 *
 * The list is worked out on every read, from the duty catalogue, from what ERP
 * already keeps (the filing register, the statements, payroll's declarations,
 * employment events, benefit papers) and from what a person recorded. Nothing
 * here files, pays or contacts an authority.
 *
 * - A duty is DONE only on a recorded result: the register's own, or a number
 *   and a day a person wrote down. A closed task says nothing about it.
 * - What ERP keeps in another place is answered there. A person's record is
 *   refused for it, or two places would say different things.
 * - Payroll's, medical and restricted records keep their own keys. Somebody
 *   without one gets the same answer for every month, so no month says that
 *   somebody was ill, was hurt or was paid. A record and a task about such a
 *   duty follow the same key.
 *
 * @module usecases/erp/duties
 */
import type { RequestContext } from '@/app-layer/types';
import { logEvent } from '@/app-layer/events/audit';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { badRequest, ConflictError, notFound } from '@/lib/errors/types';
import { dateAsDay, dayAsDate, isCalendarDay, periodBounds } from '@/lib/erp/books';
import {
    byDay, coveringYear, DUTY_FIRST_YEAR, DUTY_LAST_YEAR, DUTY_RULES_REVIEW, DUTY_SOURCES_READ_ON, dutiesOfYear, dutyOccurrence, dutyOf, isDutyPeriod, isPrivateDuty, NOTED_EVENTS,
    type DutyCode, type DutyOccurrence,
} from '@/lib/erp/duties/catalogue';
import { assertSeatsInTx } from '@/lib/server/module-seat-people';
import { addCalendarDays } from '@/lib/working-days';
import { createModuleTaskInTx, listModuleTasksInTx, moduleTaskFingerprint, moduleTasksChanged, type ModuleTaskRow } from '../task-module';
import { getErpFilingCalendar, type FilingCalendarRow } from './filing/register';
import { taskAudiencesOf } from '@/lib/modules/task-audiences';
import { CONFINED_ROLES } from '@/lib/roles';
import { holdsHrKey, holdsMedicalView, holdsPayrollView, openEmploymentWhere, refuseHr } from './hr/policy';
import { assertErp, assertErpCommandId, assertErpPerson, holdsErpKey, isErpPerson } from './policy';
import { cleanTaxRef, lockTaxBook, oneOf, readTaxBook, sofiaDay } from './tax-support';
import { activityDutyInTx } from './year-end/activity-standing';

/** Where ERP itself keeps a duty's state. */
export type DutyKeeper = 'TAX' | 'FILINGS' | 'STATEMENTS' | 'YEAR_END' | 'PAYROLL' | 'BENEFITS' | 'EMPLOYMENT';
/** OWED: it is. CONDITIONAL: only if its condition is met, which nobody has said. UNDECIDED: a decision about the filing is missing. */
export type DutyPosition = 'OWED' | 'CONDITIONAL' | 'UNDECIDED';
export type DutyStanding = 'OPEN' | 'DONE' | 'NOT_OWED' | 'KEPT_ELSEWHERE';

interface Answer {
    readonly position: DutyPosition;
    readonly standing: DutyStanding;
    readonly keeper: DutyKeeper | null;
    readonly reference: string | null;
    readonly doneOn: string | null;
    /** Filed, and the books hold something else since. */
    readonly changedSince: boolean;
}

export interface ErpDutyRow extends DutyOccurrence, Answer {
    readonly authority: string;
    readonly act: string;
    readonly source: { readonly text: string; readonly url: string };
    /** How many events fall on this day, for the Employment Register. */
    readonly count: number | null;
    readonly overdue: boolean;
    readonly task: { readonly id: string; readonly key: string; readonly status: string } | null;
    /** Whether the caller may record its result here, and open it as a task. */
    readonly recordable: boolean;
    readonly taskable: boolean;
}

const OPEN_ANSWER: Answer = { position: 'OWED', standing: 'OPEN', keeper: null, reference: null, doneOn: null, changedSince: false };
/** The catalogue's duties that the filing register keeps, by its own service names. */
const REGISTER_SERVICE: Partial<Record<DutyCode, FilingCalendarRow['service']>> = {
    VAT_RETURN: 'VAT_RETURN', VIES_RETURN: 'VIES_RETURN', PROFIT_TAX_RETURN: 'CIT_ANNUAL_RETURN', SAFT_MONTH: 'SAF_T', SAFT_YEAR: 'SAF_T',
};
const DECLARATION_KIND: Partial<Record<DutyCode, string>> = { CONTRIBUTION_DECLARATIONS: 'CONTRIBUTIONS', WAGE_TAX_DECLARATION: 'TAX' };
const EVENT_CODE = { HIRE: 'EMPLOYMENT_HIRE', AMENDMENT: 'EMPLOYMENT_AMENDMENT', TERMINATION: 'EMPLOYMENT_TERMINATION' } as const satisfies Record<string, DutyCode>;
const READ_MAX = 1000;

const taskKey = (bookId: string, code: string, period: string) => `erp:duty:${bookId}:${code}:${period}`;
/** The first day of a period. */
function startOf(period: string): string {
    if (/^\d{4}$/.test(period)) return `${period}-01-01`;
    if (period.includes('Q')) return `${period.slice(0, 4)}-${String(Number(period.slice(6)) * 3 - 2).padStart(2, '0')}-01`;
    return period.length === 7 ? `${period}-01` : period;
}

/** The day a period ends, for asking whether the books cover it. */
function endOf(period: string): string {
    if (/^\d{4}$/.test(period)) return `${period}-12-31`;
    if (period.includes('Q')) return dateAsDay(new Date(Date.UTC(Number(period.slice(0, 4)), Number(period.slice(6)) * 3, 0)));
    return period.length === 7 ? periodBounds(period).endsOn : period;
}

interface Known {
    readonly firstDay: string | null;
    readonly policies: ReadonlyArray<{ readonly from: string; readonly registered: boolean }>;
    readonly records: ReadonlyMap<string, DutyRecordRow>;
    readonly filings: ReadonlyMap<string, FilingCalendarRow>;
    readonly declarations: ReadonlyMap<string, 'ACCEPTED' | 'OPEN'>;
    /** The book's payroll is kept in ERP and the caller may not read it: every month answers alike. */
    readonly payrollHidden: boolean;
    /** The caller may not read medical papers: every month answers alike, and no record of a private duty is read. */
    readonly healthHidden: boolean;
    /** A read was cut at its limit, so a count or a month may be incomplete. */
    readonly truncated: boolean;
    readonly statements: ReadonlyMap<string, { readonly filed: boolean; readonly reference: string | null; readonly filedOn: string | null }>;
    /** The activity report of the year before the one listed, where the year-end page has a word on it. */
    readonly activity: ReadonlyMap<string, NonNullable<Awaited<ReturnType<typeof activityDutyInTx>>>>;
    /** Benefit papers handed in per month and how many are settled; null without the medical key. */
    readonly benefits: ReadonlyMap<string, { readonly papers: number; readonly accepted: number }> | null;
    /** Months somebody was employed in, as far as the caller may know. */
    readonly employed: (month: string) => boolean;
}

const recordSelect = { dutyCode: true, periodLabel: true, recordNo: true, dutyState: true, authorityReference: true, doneOn: true, recordedByUserId: true, createdAt: true } as const;
interface DutyRecordRow { dutyCode: string; periodLabel: string; recordNo: number; dutyState: string; authorityReference: string | null; doneOn: Date | null; recordedByUserId: string; createdAt: Date }

/** Who may learn that somebody was ill or hurt. */
const mayReadHealth = (ctx: RequestContext): boolean => holdsMedicalView(ctx) && holdsHrKey(ctx, 'view');

/** The newest record of each duty and period; a withdrawn one says nothing. */
async function recordsInTx(db: PrismaTx, ctx: RequestContext, bookId: string): Promise<{ records: Map<string, DutyRecordRow>; cut: boolean }> {
    const rows = await db.erpDutyRecord.findMany({
        where: { tenantId: ctx.tenantId, bookId }, distinct: ['dutyCode', 'periodLabel'], orderBy: [{ dutyCode: 'asc' }, { periodLabel: 'asc' }, { recordNo: 'desc' }], take: READ_MAX + 1, select: recordSelect,
    });
    const known = rows.filter((r) => r.dutyState !== 'WITHDRAWN' && (!isPrivateDuty(r.dutyCode) || mayReadHealth(ctx)));
    return { records: new Map(known.map((r) => [`${r.dutyCode}|${r.periodLabel}`, r])), cut: rows.length > READ_MAX };
}

/** Whether ERP covers a period: one from before the books began is a person's to answer. */
const inBooks = (known: Pick<Known, 'firstDay'>, period: string) => known.firstDay !== null && endOf(period) >= known.firstDay;

/** What the filing register says. It lists what a book owes by its own records, so a period without a line there is a person's to answer. */
function fromRegister(known: Known, code: DutyCode, period: string): Answer | null {
    const service = REGISTER_SERVICE[code];
    const row = service && inBooks(known, period) ? known.filings.get(`${service}|${period}`) : undefined;
    if (!row) return null;
    // One marked not required and owed after all is open again there, and so here.
    const notOwed = row.position === 'OUT_OF_SCOPE' || (row.filing?.status === 'NOT_REQUIRED' && row.settled);
    return {
        keeper: row.service === 'VAT_RETURN' || row.service === 'VIES_RETURN' ? 'TAX' : 'FILINGS', position: row.position === 'UNDECIDED' ? 'UNDECIDED' : 'OWED',
        standing: notOwed ? 'NOT_OWED' : row.settled ? 'DONE' : 'OPEN', reference: row.settled ? row.filing?.filingReference ?? null : null, doneOn: null, changedSince: row.changedSinceFiled,
    };
}

/** Registered for VAT on any day of a period, as the approved policies say: the month a registration ends still has its return. Null when none covers it. */
function registeredIn(known: Pick<Known, 'policies'>, period: string): boolean | null {
    const [start, end] = [startOf(period), endOf(period)];
    const atStart = known.policies.find((p) => p.from <= start);
    const during = known.policies.filter((p) => p.from > start && p.from <= end);
    if (!atStart && during.length === 0) return null;
    return [...(atStart ? [atStart] : []), ...during].some((p) => p.registered);
}

function fromOtherKeepers(known: Known, code: DutyCode, period: string): Answer | null {
    if (DECLARATION_KIND[code]) {
        if (known.payrollHidden) return { ...OPEN_ANSWER, position: 'CONDITIONAL', keeper: 'PAYROLL', standing: 'KEPT_ELSEWHERE' };
        const said = known.declarations.get(`${DECLARATION_KIND[code]}|${period}`);
        if (said) return { ...OPEN_ANSWER, keeper: 'PAYROLL', standing: said === 'ACCEPTED' ? 'DONE' : 'OPEN' };
    }
    if (code === 'ANNUAL_STATEMENTS') {
        const said = known.statements.get(period);
        if (said) return { ...OPEN_ANSWER, keeper: 'STATEMENTS', standing: said.filed ? 'DONE' : 'OPEN', reference: said.reference, doneOn: said.filedOn };
    }
    if (code === 'ACTIVITY_REPORT') {
        const said = known.activity.get(period);
        if (said) return { ...OPEN_ANSWER, keeper: 'YEAR_END', standing: said.standing, reference: said.reference, doneOn: said.filedOn, changedSince: said.toCorrect };
    }
    if (code === 'BENEFIT_CERTIFICATES') {
        if (known.healthHidden) return { ...OPEN_ANSWER, position: 'CONDITIONAL', keeper: 'BENEFITS', standing: 'KEPT_ELSEWHERE' };
        const said = known.benefits?.get(period);
        if (said) return { ...OPEN_ANSWER, keeper: 'BENEFITS', standing: said.accepted === said.papers && said.papers > 0 ? 'DONE' : 'OPEN' };
    }
    return null;
}

function fromPerson(known: Known, code: DutyCode, period: string): Answer | null {
    const year = coveringYear(code, period);
    const own = known.records.get(`${code}|${period}`);
    const whole = year ? known.records.get(`${code}|${year}`) : undefined;
    const r = own ?? whole;
    if (!r) return null;
    return {
        ...OPEN_ANSWER, standing: r.dutyState === 'DONE' ? 'DONE' : r.dutyState === 'NOT_OWED' ? 'NOT_OWED' : 'OPEN',
        reference: r.authorityReference, doneOn: r.doneOn ? dateAsDay(r.doneOn) : null,
    };
}

function unanswered(known: Known, code: DutyCode, period: string): Answer {
    const duty = dutyOf(code);
    const owed = (position: DutyPosition): Answer => ({ ...OPEN_ANSWER, position });
    switch (duty?.condition) {
        case 'OWED_BY_ALL':
            return owed('OWED');
        case 'VAT_REGISTERED': {
            const registered = registeredIn(known, period);
            return registered === false ? { ...OPEN_ANSWER, standing: 'NOT_OWED' } : owed(registered ? 'OWED' : 'CONDITIONAL');
        }
        case 'EMPLOYER':
            return owed(known.employed(period.length === 4 ? `${period}-12` : period) ? 'OWED' : 'CONDITIONAL');
        case 'SCOPE':
            return owed('UNDECIDED');
        default:
            // No VIES statement is owed by a company that was not registered for VAT.
            return code === 'VIES_RETURN' && registeredIn(known, period) === false ? { ...OPEN_ANSWER, standing: 'NOT_OWED' } : owed('CONDITIONAL');
    }
}

/** ERP's own record first, then a person's, then what the condition alone says. */
const answerFor = (known: Known, code: DutyCode, period: string): Answer =>
    fromRegister(known, code, period) ?? fromOtherKeepers(known, code, period) ?? fromPerson(known, code, period) ?? unanswered(known, code, period);

async function knownInTx(db: PrismaTx, ctx: RequestContext, bookId: string, year: number, calendars: readonly FilingCalendarRow[][]): Promise<Known> {
    const where = { tenantId: ctx.tenantId, bookId };
    const first = await db.erpFiscalPeriod.findFirst({ where, orderBy: { startsOn: 'asc' }, select: { startsOn: true } });
    const policies = await db.erpAccountingPolicy.findMany({
        where: { ...where, status: 'APPROVED', effectiveFrom: { lte: dayAsDate(`${year}-12-31`) } }, orderBy: [{ effectiveFrom: 'desc' }, { id: 'asc' }], take: 100, select: { effectiveFrom: true, vatStatus: true },
    });
    const declarations = await db.erpDeclaration.findMany({
        where: { ...where, declarationStatus: { not: 'DISCARDED' }, periodLabel: { gte: `${year - 1}-12`, lte: `${year}-12` } },
        distinct: ['declarationKind', 'periodLabel'], orderBy: { sequence: 'desc' }, take: 60, select: { declarationKind: true, periodLabel: true, settledOutcome: true },
    });
    const packages = await db.erpPublicationPackage.findMany({
        where: { ...where, fiscalYear: year - 1, packageStatus: { not: 'WITHDRAWN' } }, orderBy: { packageNo: 'desc' }, take: 20, select: { packageStatus: true, externalReference: true, filedOn: true },
    });
    const activity = await activityDutyInTx(db, ctx.tenantId, bookId, year - 1);
    const usesPayroll = (await db.erpDeclaration.findFirst({ where, select: { id: true } })) !== null;
    const records = await recordsInTx(db, ctx, bookId);
    const benefits = mayReadHealth(ctx) ? await benefitsInTx(db, ctx, bookId, year) : null;
    const employed = await employedInTx(db, ctx, bookId, year);
    const filed = packages.find((p) => p.packageStatus === 'FILED');
    return {
        firstDay: first ? dateAsDay(first.startsOn) : null,
        policies: policies.map((p) => ({ from: dateAsDay(p.effectiveFrom), registered: p.vatStatus === 'REGISTERED' })),
        records: records.records,
        payrollHidden: usesPayroll && !holdsPayrollView(ctx),
        healthHidden: !mayReadHealth(ctx),
        truncated: records.cut || (benefits?.cut ?? false) || employed.cut,
        filings: new Map(calendars.flat().map((r) => [`${r.service}|${r.periodLabel}`, r])),
        declarations: new Map(declarations.map((d) => [`${d.declarationKind}|${d.periodLabel}`, d.settledOutcome === 'ACCEPTED' ? 'ACCEPTED' as const : 'OPEN' as const])),
        statements: new Map(packages.length > 0 ? [[String(year - 1), { filed: Boolean(filed), reference: filed?.externalReference ?? null, filedOn: filed?.filedOn ? dateAsDay(filed.filedOn) : null }]] : []),
        activity: new Map(activity ? [[String(year - 1), activity]] : []),
        benefits: benefits?.months ?? null,
        employed: employed.in,
    };
}

async function benefitsInTx(db: PrismaTx, ctx: RequestContext, bookId: string, year: number) {
    const papers = await db.erpSickDocument.findMany({
        where: {
            tenantId: ctx.tenantId, bookId, employment: openEmploymentWhere(ctx), documentStatus: { not: 'WITHDRAWN' }, presentedOn: { gte: dayAsDate(`${year - 1}-12-01`), lte: dayAsDate(`${year}-11-30`) },
        },
        take: READ_MAX + 1,
        select: { presentedOn: true, certificates: { where: { certificateResult: 'ACCEPTED' }, take: 1, select: { id: true } } },
    });
    const months = new Map<string, { papers: number; accepted: number }>();
    for (const p of papers) {
        const month = dateAsDay(p.presentedOn).slice(0, 7);
        const at = months.get(month) ?? { papers: 0, accepted: 0 };
        months.set(month, { papers: at.papers + 1, accepted: at.accepted + (p.certificates.length > 0 ? 1 : 0) });
    }
    return { months, cut: papers.length > READ_MAX };
}

/** Who worked in which month, for somebody who may read employments. Nobody else learns that anybody did. */
async function employedInTx(db: PrismaTx, ctx: RequestContext, bookId: string, year: number): Promise<{ in: (month: string) => boolean; cut: boolean }> {
    if (!holdsHrKey(ctx, 'view') || !isErpPerson(ctx)) return { in: () => false, cut: false };
    const people = await db.erpEmployment.findMany({
        where: { tenantId: ctx.tenantId, bookId, ...openEmploymentWhere(ctx), status: { in: ['ACTIVE', 'ENDED'] }, scheduledStartOn: { lte: dayAsDate(`${year}-12-31`) } }, take: READ_MAX + 1, select: { scheduledStartOn: true, actualStartOn: true, endedOn: true },
    });
    const spans = people.map((p) => ({ from: dateAsDay(p.actualStartOn ?? p.scheduledStartOn).slice(0, 7), to: p.endedOn ? dateAsDay(p.endedOn).slice(0, 7) : '9999-12' }));
    return { in: (month) => spans.some((s) => s.from <= month && month <= s.to), cut: people.length > READ_MAX };
}

type Line = DutyOccurrence & { readonly answer: Answer; readonly count: number | null };

/** The Employment Register's events of a year, one line for a kind and a day, without saying whose they are. */
async function employmentRowsInTx(db: PrismaTx, ctx: RequestContext, bookId: string, year: number): Promise<{ rows: Line[]; cut: boolean }> {
    if (!holdsHrKey(ctx, 'view') || !isErpPerson(ctx)) return { rows: [], cut: false };
    const within = { gte: dayAsDate(`${year}-01-01`), lte: dayAsDate(`${year}-12-31`) };
    const events = await db.erpEmploymentEvent.findMany({
        where: {
            tenantId: ctx.tenantId, status: { not: 'CANCELLED' }, employment: { bookId, ...openEmploymentWhere(ctx) }, OR: [{ submitBy: within }, { correctBy: within }],
        },
        orderBy: [{ submitBy: 'asc' }, { id: 'asc' }], take: READ_MAX + 1, select: { eventKind: true, submitBy: true, correctBy: true, status: true },
    });
    const lines = new Map<string, { code: DutyCode; day: string; open: number; all: number }>();
    for (const e of events) {
        const day = dateAsDay(e.correctBy ?? e.submitBy);
        if (Number(day.slice(0, 4)) !== year) continue;
        const code = EVENT_CODE[e.eventKind];
        const at = lines.get(`${code}|${day}`) ?? { code, day, open: 0, all: 0 };
        const open = e.status === 'OPEN' || e.correctBy !== null;
        lines.set(`${code}|${day}`, { ...at, open: at.open + (open ? 1 : 0), all: at.all + 1 });
    }
    const rows = [...lines.values()].map((l): Line => ({
        code: l.code, period: l.day, nominalDay: l.day, dueDay: l.day, moved: false, possiblyUntil: null, doubts: [], count: l.all,
        answer: { ...OPEN_ANSWER, keeper: 'EMPLOYMENT' as const, standing: l.open > 0 ? 'OPEN' as const : 'DONE' as const },
    }));
    return { rows, cut: events.length > READ_MAX };
}

const taskView = (t: ModuleTaskRow | undefined) => (t ? { id: t.id, key: t.key as string, status: t.status as string } : null);

function cleanYear(year: unknown): number {
    if (!Number.isInteger(year) || (year as number) < DUTY_FIRST_YEAR || (year as number) > DUTY_LAST_YEAR) {
        throw badRequest('Deadlines are listed for the years 2026 to 2030.', { reason: 'ERP_FIELD_INVALID', field: 'year' });
    }
    return year as number;
}

/** The lines of one year: the calendar's, what people noted, and the register's events. */
async function linesInTx(db: PrismaTx, ctx: RequestContext, bookId: string, year: number, calendars: readonly FilingCalendarRow[][]): Promise<{ lines: Line[]; truncated: boolean; known: Known }> {
    const known = await knownInTx(db, ctx, bookId, year, calendars);
    const noted = [...known.records.values()]
        .filter((r) => (NOTED_EVENTS as readonly string[]).includes(r.dutyCode))
        .map((r) => dutyOccurrence(r.dutyCode as DutyCode, r.periodLabel))
        .filter((o): o is DutyOccurrence => o !== null && o.dueDay.startsWith(`${year}-`));
    const events = await employmentRowsInTx(db, ctx, bookId, year);
    const lines = [...[...dutiesOfYear(year), ...noted].map((o): Line => ({ ...o, answer: answerFor(known, o.code, o.period), count: null })), ...events.rows].sort(byDay);
    return { lines, truncated: known.truncated || events.cut, known };
}

const isOverdue = (l: Pick<Line, 'answer' | 'dueDay'>, today: string) => l.answer.standing === 'OPEN' && l.answer.position === 'OWED' && l.dueDay < today;

/**
 * Every duty due in a year, once, with its source and how it stands. The
 * current year also brings what is overdue from the year before, or a return
 * missed in December would be out of sight in January.
 */
export async function getErpDeadlines(ctx: RequestContext, query: { bookId: string; year: number }, now = new Date()) {
    await assertErp(ctx, 'view', 'ErpDutyRecord', query.bookId);
    const year = cleanYear(query.year);
    const today = sofiaDay(now);
    const withEarlier = today.startsWith(`${year}-`);
    const calendarOf = async (y: number) => (await getErpFilingCalendar(ctx, { bookId: query.bookId, year: y }, now)).rows;
    // A year's duties are mostly about the months and the year before them.
    const [own, before] = [await calendarOf(year), await calendarOf(year - 1)];
    const longBefore = withEarlier ? await calendarOf(year - 2) : [];
    return runInTenantContext(ctx, async (db) => {
        const book = await readTaxBook(db, ctx, query.bookId);
        const current = await linesInTx(db, ctx, book.id, year, [own, before]);
        const earlier = withEarlier ? await linesInTx(db, ctx, book.id, year - 1, [before, longBefore]) : null;
        const shown = new Set(current.lines.map((l) => `${l.code}|${l.period}`));
        const lines = [
            ...(earlier?.lines ?? []).filter((l) => isOverdue(l, today) && !shown.has(`${l.code}|${l.period}`) && current.known.firstDay !== null && l.dueDay >= current.known.firstDay),
            ...current.lines,
        ];
        const tasks = new Map((await listModuleTasksInTx(db, ctx, 'ERP', { createKeys: lines.map((l) => taskKey(book.id, l.code, l.period)) }, { take: lines.length + 1 })).map((t) => [t.createKey, t]));
        const mayRecord = isErpPerson(ctx) && holdsErpKey(ctx, 'filings_manage');
        const mayOpenTask = isErpPerson(ctx) && holdsErpKey(ctx, 'accounting_manage');
        const rows = lines.map(({ answer, count, ...o }): ErpDutyRow => {
            const duty = dutyOf(o.code);
            return {
                ...o, ...answer, count, authority: duty?.authority ?? '', act: duty?.act ?? '', source: { text: duty?.source.text ?? '', url: duty?.source.url ?? '' },
                overdue: isOverdue({ answer, dueDay: o.dueDay }, today), task: taskView(tasks.get(taskKey(book.id, o.code, o.period))),
                recordable: mayRecord && answer.keeper === null,
                taskable: mayOpenTask && count === null && (!isPrivateDuty(o.code) || mayOpenPrivateTask(ctx)),
            };
        });
        return {
            bookId: book.id, year, today, rows, rules: { readOn: DUTY_SOURCES_READ_ON, review: DUTY_RULES_REVIEW }, truncated: current.truncated || (earlier?.truncated ?? false),
            /** Lines about employees are left out or answered alike for somebody who may not read those records: said, not guessed at. */
            employmentShown: holdsHrKey(ctx, 'view') && isErpPerson(ctx), can: { record: mayRecord, noteHealth: mayRecord && mayReadHealth(ctx) },
        };
    });
}

/** A task about somebody's illness or accident is for the people who keep employment records, and its opener is one of them. */
const mayOpenPrivateTask = (ctx: RequestContext): boolean => mayReadHealth(ctx) && taskAudiencesOf(ctx).includes('ERP_HR');

async function assertMayTouch(ctx: RequestContext, bookId: string, code: DutyCode, allowed: boolean): Promise<void> {
    if (isPrivateDuty(code) && !allowed) await refuseHr(ctx, 'ErpDutyRecord', bookId, 'ERP_MEDICAL_VIEW_REQUIRED');
}

function cleanDuty(code: unknown, period: unknown): { code: DutyCode; period: string } {
    const duty = typeof code === 'string' ? dutyOf(code) : null;
    if (!duty) throw badRequest('That is not a duty of the list.', { reason: 'ERP_FIELD_INVALID', field: 'dutyCode' });
    const event = duty.every === 'EVENT';
    if (typeof period !== 'string' || (event && !isCalendarDay(period)) || !isDutyPeriod(duty.code, period)) {
        throw badRequest('That duty has no such period.', { reason: 'ERP_FIELD_INVALID', field: 'period' });
    }
    return { code: duty.code, period };
}

/** Whether ERP keeps this duty for this period somewhere else. Payroll's answer is the same for every month to somebody who may not read it. */
async function keptElsewhereInTx(db: PrismaTx, ctx: RequestContext, bookId: string, code: DutyCode, period: string, filings: readonly FilingCalendarRow[]): Promise<boolean> {
    const where = { tenantId: ctx.tenantId, bookId };
    if (code.startsWith('EMPLOYMENT_')) return true;
    const service = REGISTER_SERVICE[code];
    if (service) {
        const first = await db.erpFiscalPeriod.findFirst({ where, orderBy: { startsOn: 'asc' }, select: { startsOn: true } });
        return inBooks({ firstDay: first ? dateAsDay(first.startsOn) : null }, period) && filings.some((f) => f.service === service && f.periodLabel === period);
    }
    if (DECLARATION_KIND[code]) {
        const one = holdsPayrollView(ctx) ? { declarationKind: DECLARATION_KIND[code], periodLabel: period, declarationStatus: { not: 'DISCARDED' } } : {};
        return (await db.erpDeclaration.findFirst({ where: { ...where, ...one }, select: { id: true } })) !== null;
    }
    if (code === 'ANNUAL_STATEMENTS') return (await db.erpPublicationPackage.count({ where: { ...where, fiscalYear: Number(period), packageStatus: { not: 'WITHDRAWN' } } })) > 0;
    if (code === 'ACTIVITY_REPORT') return (await activityDutyInTx(db, ctx.tenantId, bookId, Number(period))) !== null;
    if (code === 'BENEFIT_CERTIFICATES') {
        const [from, to] = [dayAsDate(startOf(period)), dayAsDate(endOf(period))];
        return (await db.erpSickDocument.findFirst({ where: { ...where, employment: openEmploymentWhere(ctx), documentStatus: { not: 'WITHDRAWN' }, presentedOn: { gte: from, lte: to } }, select: { id: true } })) !== null;
    }
    return false;
}

export interface ErpDutyRecordInput {
    bookId: string;
    dutyCode: string;
    /** The duty's period, the day something happened, or a whole year for NOT_OWED. */
    period: string;
    /** `OPEN` notes that something happened; `WITHDRAWN` takes back the record before it. */
    state: string;
    authorityReference?: string | null;
    doneOn?: string | null;
    /** The number of the newest record the caller saw, 0 for none. */
    expectedRecordNo: number;
    commandId: string;
}

/** Write down what became of a duty. Done takes the authority's number and its day; nothing else marks a duty done. */
export async function recordErpDuty(ctx: RequestContext, input: ErpDutyRecordInput, now = new Date()) {
    await assertErpPerson(ctx, 'filings_manage', 'ErpDutyRecord', input.bookId);
    const commandId = assertErpCommandId(input.commandId);
    const state = oneOf(input.state, ['OPEN', 'DONE', 'NOT_OWED', 'WITHDRAWN'] as const, 'state');
    const duty = dutyOf(input.dutyCode);
    const wholeYear = duty && /^\d{4}$/.test(input.period) && (duty.every === 'MONTH' || duty.every === 'QUARTER' || duty.every === 'INSTALMENT');
    if (wholeYear && state !== 'NOT_OWED' && state !== 'WITHDRAWN') throw badRequest('Only "not owed" is said for a whole year.', { reason: 'ERP_FIELD_INVALID', field: 'period' });
    const { code, period } = wholeYear ? { code: duty.code, period: input.period } : cleanDuty(input.dutyCode, input.period);
    if (state === 'OPEN' && !(NOTED_EVENTS as readonly string[]).includes(code)) throw badRequest('Only something that happened is noted this way.', { reason: 'ERP_FIELD_INVALID', field: 'state' });
    const today = sofiaDay(now);
    if (duty?.every === 'EVENT' && period > today) throw badRequest('The day it happened is not in the future.', { reason: 'ERP_FIELD_INVALID', field: 'period' });
    let done: { authorityReference: string; doneOn: string } | null = null;
    if (state === 'DONE') {
        if (!isCalendarDay(input.doneOn) || input.doneOn > today || input.doneOn < addCalendarDays(today, -3650)) throw badRequest('The day it was done is YYYY-MM-DD and not in the future.', { reason: 'ERP_FIELD_INVALID', field: 'doneOn' });
        done = { authorityReference: cleanTaxRef(input.authorityReference, 'authorityReference'), doneOn: input.doneOn };
    } else if (input.authorityReference || input.doneOn) {
        throw badRequest('A number and a day belong to a duty that is done.', { reason: 'ERP_FIELD_INVALID', field: 'authorityReference' });
    }
    await assertMayTouch(ctx, input.bookId, code, mayReadHealth(ctx));
    const filings = REGISTER_SERVICE[code] ? (await getErpFilingCalendar(ctx, { bookId: input.bookId, year: Number(period.slice(0, 4)) }, now)).rows : [];
    return runInTenantContext(ctx, async (db) => {
        const book = await readTaxBook(db, ctx, input.bookId);
        await lockTaxBook(db, book.id);
        const where = { tenantId: ctx.tenantId, bookId: book.id, dutyCode: code, periodLabel: period };
        const same = await db.erpDutyRecord.findFirst({ where: { tenantId: ctx.tenantId, commandId }, select: { ...recordSelect, bookId: true } });
        if (same) {
            const asked = same.bookId === book.id && same.dutyCode === code && same.periodLabel === period && same.authorityReference === (done?.authorityReference ?? null)
                && (same.dutyState === state || (state === 'WITHDRAWN' && same.dutyState === 'OPEN')) && (same.doneOn ? dateAsDay(same.doneOn) : null) === (done?.doneOn ?? null);
            if (!asked) throw new ConflictError('That command was already used for another record.', { reason: 'ERP_COMMAND_REUSED' });
            return { record: recordView(same), replayed: true };
        }
        if (!wholeYear && await keptElsewhereInTx(db, ctx, book.id, code, period, filings)) {
            throw new ConflictError('ERP keeps this duty in its own register. Record the result there.', { reason: 'ERP_DUTY_KEPT_ELSEWHERE' });
        }
        const last = await db.erpDutyRecord.findFirst({ where, orderBy: { recordNo: 'desc' }, select: recordSelect });
        // An event that was taken off the list may be noted again by somebody who no longer sees it there.
        const anew = state === 'OPEN' && last?.dutyState === 'WITHDRAWN' && input.expectedRecordNo === 0;
        if (!anew && (last?.recordNo ?? 0) !== input.expectedRecordNo) {
            throw new ConflictError('Somebody recorded this duty since it was read. Read it again.', { reason: 'ERP_DUTY_CHANGED', latest: last ? recordView(last) : null });
        }
        if (state === 'WITHDRAWN' && (!last || last.dutyState === 'WITHDRAWN')) throw new ConflictError('There is no record to take back.', { reason: 'ERP_DUTY_NOTHING_RECORDED' });
        // Taking back a wrong result leaves the event itself: it happened, and it is owed again.
        const written = state === 'WITHDRAWN' && duty?.every === 'EVENT' && last?.dutyState !== 'OPEN' ? 'OPEN' : state;
        const row = await db.erpDutyRecord.create({
            data: {
                ...where, recordNo: (last?.recordNo ?? 0) + 1, dutyState: written, authorityReference: done?.authorityReference ?? null, doneOn: done ? dayAsDate(done.doneOn) : null,
                recordedByUserId: ctx.userId as string, commandId,
            },
            select: { ...recordSelect, id: true },
        });
        await logEvent(db, ctx, {
            action: 'ERP_DUTY_RECORDED', entityType: 'ErpDutyRecord', entityId: row.id,
            detailsJson: { category: 'custom', event: 'erp_duty_recorded', bookId: book.id, recordNo: row.recordNo,
                // The trail is read by more people than medical papers are.
                ...(isPrivateDuty(code) ? { dutyCode: 'PRIVATE' } : { dutyCode: code, periodLabel: period, state: written }) },
        });
        return { record: recordView(row), replayed: false };
    });
}

const recordView = (r: DutyRecordRow) => ({
    recordNo: r.recordNo, state: r.dutyState, period: r.periodLabel, authorityReference: r.authorityReference, doneOn: r.doneOn ? dateAsDay(r.doneOn) : null, recordedByUserId: r.recordedByUserId, createdAt: r.createdAt,
});

/** What was recorded about one duty, newest first, its whole-year records beside its own. */
export async function getErpDutyHistory(ctx: RequestContext, query: { bookId: string; dutyCode: string; period: string }) {
    await assertErp(ctx, 'view', 'ErpDutyRecord', query.bookId);
    const { code, period } = cleanDuty(query.dutyCode, query.period);
    await assertMayTouch(ctx, query.bookId, code, mayReadHealth(ctx));
    const year = coveringYear(code, period);
    return runInTenantContext(ctx, async (db) => {
        const book = await readTaxBook(db, ctx, query.bookId);
        const rows = await db.erpDutyRecord.findMany({
            where: { tenantId: ctx.tenantId, bookId: book.id, dutyCode: code, periodLabel: { in: year ? [period, year] : [period] } }, orderBy: [{ createdAt: 'desc' }, { recordNo: 'desc' }], take: 50, select: recordSelect,
        });
        return { records: rows.map(recordView) };
    });
}

/** What a task is called, in the words every ERP task uses. */
const TASK_TITLES: Record<DutyCode, string> = {
    VAT_RETURN: 'File the VAT return', VAT_PAYMENT: 'Pay VAT', VIES_RETURN: 'File the VIES statement', CONTRIBUTION_DECLARATIONS: 'File declarations 1 and 6', CONTRIBUTION_PAYMENT: 'Pay social and health contributions',
    WAGE_TAX_DECLARATION: 'File declaration 6 for wage tax', WAGE_TAX: 'Pay wage tax', VOUCHER_TAX: 'Pay the tax on food vouchers', SAFT_MONTH: 'File the monthly SAF-T file', PERSONAL_TAX_DECLARATION: 'Declare tax withheld from people', FOREIGN_TAX_DECLARATION: 'Declare tax withheld from companies abroad', DIVIDEND_TAX: 'Pay dividend tax',
    FOREIGN_WITHHOLDING_TAX: 'Pay tax withheld from companies abroad', CIVIL_CONTRACT_TAX: 'Pay tax on civil contracts', PROFIT_TAX_ADVANCE: 'Pay the corporate tax advance',
    WAGE_TAX_YEAR_END: 'Settle the year\'s wage tax', WAGE_TAX_YEAR_END_PAYMENT: 'Pay tax from the yearly settlement', INCOME_STATEMENTS: 'File the statement of income paid to people',
    PROFIT_TAX_ADVANCE_DECLARATION: 'Declare corporate tax advances', PROFIT_TAX_RETURN: 'File the corporate tax return', PROFIT_TAX_PAYMENT: 'Pay corporate tax', SAFT_YEAR: 'File the yearly SAF-T file',
    BENEFIT_CERTIFICATES: 'Send benefit certificates to the social security institute', WORK_ACCIDENT: 'Declare a work accident', ACTIVITY_REPORT: 'File the annual activity report with the statistics institute',
    EMPLOYMENT_HIRE: 'Register new contracts', EMPLOYMENT_AMENDMENT: 'Register changed contracts', EMPLOYMENT_TERMINATION: 'Register ended contracts', OVERTIME_REPORT: 'Report the year\'s overtime to the labour inspectorate', ANNUAL_STATEMENTS: 'Publish the annual financial statements',
    NO_ACTIVITY_DECLARATION: 'Declare a year without activity', REGISTER_CHANGE: 'File a change in the Commercial Register', BENEFICIAL_OWNER_CHANGE: 'File a change of beneficial owner',
};

/** Open the duty as a task in the shared list, once. The task reminds; closing it marks nothing as filed. */
export async function openErpDutyTask(ctx: RequestContext, input: { bookId: string; dutyCode: string; period: string; assigneeUserId?: string | null }) {
    await assertErpPerson(ctx, 'accounting_manage', 'ErpDutyRecord', input.bookId);
    const { code, period } = cleanDuty(input.dutyCode, input.period);
    await assertMayTouch(ctx, input.bookId, code, mayOpenPrivateTask(ctx));
    const occurrence = dutyOccurrence(code, period);
    if (!occurrence) throw notFound('Duty not found.');
    const priv = isPrivateDuty(code);
    if (priv && input.assigneeUserId && input.assigneeUserId !== ctx.userId) {
        throw badRequest('A task about somebody\'s health is opened for yourself.', { reason: 'ERP_FIELD_INVALID', field: 'assigneeUserId' });
    }
    const { task, opened } = await runInTenantContext(ctx, async (db) => {
        const book = await readTaxBook(db, ctx, input.bookId);
        await lockTaxBook(db, book.id);
        const key = taskKey(book.id, code, period);
        const [there] = await listModuleTasksInTx(db, ctx, 'ERP', { createKeys: [key] }, { take: 1 });
        if (there) return { task: there, opened: false };
        const assigneeUserId = input.assigneeUserId ?? (ctx.userId as string);
        const member = await db.tenantMembership.findFirst({ where: { tenantId: ctx.tenantId, userId: assigneeUserId, status: 'ACTIVE', role: { notIn: [...CONFINED_ROLES] } }, select: { userId: true } });
        const notHere = badRequest('The task goes to an active member of the workspace.', { reason: 'ERP_FIELD_INVALID', field: 'assigneeUserId' });
        if (!member) throw notHere;
        await assertSeatsInTx(db, ctx, 'ERP', [assigneeUserId], notHere);
        const made = await createModuleTaskInTx(db, ctx, 'ERP', {
            title: `${TASK_TITLES[code]} (${book.code}, ${period})`, assigneeUserId, deadline: { kind: 'DATE', on: occurrence.dueDay, timeZone: 'Europe/Sofia' },
            links: [{ entityType: 'FILING_DUTY', entityId: `${book.id}:${code}:${period}` }], createKey: key, createFingerprint: moduleTaskFingerprint([book.id, code, period]), auditEvent: 'erp_duty_task_opened', ...(priv ? { visibleToAudience: 'ERP_HR' as const } : {}),
        });
        return { task: made.task, opened: !made.replayed };
    });
    if (opened) await moduleTasksChanged(ctx);
    return { task: taskView(task), opened };
}
