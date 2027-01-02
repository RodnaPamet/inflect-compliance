/**
 * The checklist of a cutover (Inflect Business P27.3). A system line says what
 * the records say each time it is read, and nobody answers it. Every other line
 * is answered by a person with a reference. An open line is a task in the shared
 * task engine, which closes and opens with it.
 */
import type { Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { changeModuleTaskInTx, createModuleTaskInTx, listModuleTasksInTx, moduleTaskFingerprint, moduleTasksChanged } from '@/app-layer/usecases/task-module';
import { badRequest, ConflictError, notFound } from '@/lib/errors/types';
import { dateAsDay, dayAsDate, isCalendarDay } from '@/lib/erp/books';
import { ERP_AREAS, type ErpArea } from '@/lib/erp/cutover/areas';
import { parallelScope } from '@/lib/erp/cutover/parallel';
import {
    ERP_CUTOVER_DRILLS, ERP_CUTOVER_FILING_DRILLS, ERP_CUTOVER_ITEM_TITLES, certificateMonths, cutoverLines, cutoverServices, isLastNumber, isSystemCode,
    notNeededAllowed, type CutoverLine, type ErpCutoverItemCode,
} from '@/lib/erp/cutover/plan';
import { ATTEMPT_ANSWER_GRACE_MS } from '@/lib/erp/filing/attempt-rules';
import { assertSeatsInTx } from '@/lib/server/module-seat-people';
import { oneClosePersonAllowedInTx } from '../close/approver';
import { registeredInMonth } from '../close/sources/vat';
import { assertErpPerson, erpStaleVersion } from '../policy';
import { cleanTaxRef, oneOf } from '../tax-support';
import { dayOfBook } from './authority';
import { readErpDrillStandingInTx } from './drills';
import { readErpParallelStandingInTx } from './parallel-certificate';
import {
    CUTOVER_TX, areasOf, cutoverItemSelect, dayOrNull, lockCutoverInTx, readCutoverItemsInTx, type CutoverBook, type CutoverItemRow, type CutoverRow,
} from './support';
import { readUnsettledErpEffectsInTx } from './unsettled-effects';

/** What a cutover's lines are made from. */
export type ChecklistCutover = Pick<CutoverRow, 'id' | 'bookId' | 'cutoverNo' | 'cutoverDay' | 'formerSystemLabel' | 'withCrm' | 'setupKind' | 'createdByUserId' | 'domains'>;

// ─── What the records say ─────────────────────────────────────────────────

/**
 * Whether anything the book sent has no answer. A payment or a filing sent in
 * the last day is not late, so its own register does not list it yet; a cutover
 * must know of it too, so the reader is asked as if a day had passed.
 */
async function hasUnsettledEffectsInTx(db: PrismaTx, tenantId: string, book: Pick<CutoverBook, 'id' | 'timeZone'>, now: Date): Promise<boolean> {
    const { effects, truncated } = await readUnsettledErpEffectsInTx(db, tenantId, { bookId: book.id, now: new Date(now.getTime() + ATTEMPT_ANSWER_GRACE_MS + 60_000) });
    const today = dayOfBook(book.timeZone, now);
    // A file the bank took whose day has not passed waits for the bank, and nobody can settle it earlier.
    return truncated || effects.some((e) => !(e.kind === 'PAYMENT_LINE' && e.state === 'DISPATCHED' && e.dueOn !== null && e.dueOn >= today));
}

const lineKey = (line: { itemCode: string; itemSubject: string }): string => `${line.itemCode}:${line.itemSubject}`;

/**
 * The accepted records the cutover starts from. They are of its own first day:
 * records of another day leave days in neither system. The one exception is a
 * later cutover of a book ERP keeps already, which stands on the records it began with.
 */
async function acceptedPackInTx(db: PrismaTx, where: { tenantId: string; bookId: string }, cutoverDay: Date): Promise<{ id: string } | null> {
    const kept = await db.erpCutoverDomain.findMany({ where: { ...where, domainState: 'NATIVE', nativeFrom: { lt: cutoverDay } }, select: { nativeFrom: true }, take: ERP_AREAS.length });
    const days = [cutoverDay, ...kept.flatMap((d) => (d.nativeFrom ? [d.nativeFrom] : []))];
    return db.erpMigrationPack.findFirst({ where: { ...where, packStatus: 'ACCEPTED', cutoverDay: { in: days } }, orderBy: [{ cutoverDay: 'desc' }, { packNo: 'desc' }], select: { id: true } });
}

/**
 * The newest certificate that vouches for this cutover: one whose seal holds, of
 * a month close enough, that compared every area ERP is given, and that two
 * people made unless this book lets one person approve alone.
 */
async function fittingCertificateInTx(db: PrismaTx, ctx: RequestContext, book: CutoverBook, cutover: ChecklistCutover): Promise<string | null> {
    const months = certificateMonths(dateAsDay(cutover.cutoverDay));
    const areas = areasOf(cutover);
    const vat = book.vatNumber !== null || (await registeredInMonth(db, { tenantId: ctx.tenantId, bookId: book.id, startsOn: cutover.cutoverDay, endsOn: cutover.cutoverDay }));
    const needed = parallelScope({ payroll: areas.includes('PAYROLL'), stock: areas.includes('STOCK'), vat });
    const one = await oneClosePersonAllowedInTx(db, ctx, book.id);
    const standing = await readErpParallelStandingInTx(db, ctx.tenantId, book.id);
    return standing.find((c) => months.includes(c.periodCode) && (one || !c.approvedAlone) && needed.every((k) => c.scope.includes(k)))?.certificateId ?? null;
}

/** Each system line that is met, with the record it is met by. A line not named here is open. */
export async function readSystemLinesInTx(db: PrismaTx, ctx: RequestContext, book: CutoverBook, cutover: ChecklistCutover, now: Date): Promise<ReadonlyMap<string, string | null>> {
    const { tenantId } = ctx;
    const where = { tenantId, bookId: book.id };
    const met = new Map<string, string | null>();
    const pack = await acceptedPackInTx(db, where, cutover.cutoverDay);
    if (pack) met.set('MIGRATION_ACCEPTED:', pack.id);
    const certificateId = await fittingCertificateInTx(db, ctx, book, cutover);
    if (certificateId) met.set('PARALLEL_CERTIFIED:', certificateId);
    const drills = await readErpDrillStandingInTx(db, tenantId, book.id, now);
    for (const kind of [...ERP_CUTOVER_DRILLS, ...ERP_CUTOVER_FILING_DRILLS]) {
        const standing = drills[kind];
        if (standing) met.set(`DRILL:${kind}`, standing.drillId);
    }
    if (!(await hasUnsettledEffectsInTx(db, tenantId, book, now))) met.set('EFFECTS_SETTLED:', null);
    const waiting = await db.moduleOutboxEvent.findFirst({ where: { tenantId, module: 'ERP', heldBackAt: null, consumedAt: null }, select: { id: true } });
    if (!waiting) met.set('QUEUES_DRAINED:', null);
    return met;
}

async function linesOfInTx(db: PrismaTx, tenantId: string, book: CutoverBook, cutover: Omit<ChecklistCutover, 'domains'>, areas: readonly ErpArea[]): Promise<CutoverLine[]> {
    const filed = await db.erpFilingObligation.findMany({ where: { tenantId, bookId: book.id }, distinct: ['service'], select: { service: true }, orderBy: { service: 'asc' }, take: 20 });
    const authorities = await db.erpNapAuthority.findMany({ where: { tenantId, taxpayerId: book.taxpayerId, status: 'ACTIVE' }, select: { services: true }, orderBy: { id: 'asc' }, take: 50 });
    const services = cutoverServices(areas, { vatRegistered: book.vatNumber !== null, named: [...filed.map((f) => f.service), ...authorities.flatMap((a) => a.services)] }, cutover.setupKind);
    return cutoverLines({ areas, withCrm: cutover.withCrm, formerSystem: cutover.formerSystemLabel !== null, services, setupKind: cutover.setupKind });
}

// ─── The lines and their tasks ────────────────────────────────────────────

async function openTaskInTx(db: PrismaTx, ctx: RequestContext, cutover: ChecklistCutover, item: CutoverItemRow): Promise<string> {
    const subject = item.itemSubject ? ` (${item.itemSubject})` : '';
    const { task } = await createModuleTaskInTx(db, ctx, 'ERP', {
        title: `Cutover ${cutover.cutoverNo}: ${ERP_CUTOVER_ITEM_TITLES[item.itemCode as ErpCutoverItemCode]}${subject}`,
        assigneeUserId: cutover.createdByUserId,
        links: [{ entityType: 'CUTOVER_ITEM', entityId: item.id }],
        createKey: `erp-cutover:${item.id}`,
        createFingerprint: moduleTaskFingerprint([cutover.id, item.itemCode, item.itemSubject]),
        auditEvent: 'erp_cutover_item_opened',
    }, 'ERP_CUTOVER_TASK_KEY_REUSED');
    return task.id;
}

/** The task closes with its line and opens again with it. A line met from the start has none until it opens. */
async function followTaskInTx(db: PrismaTx, ctx: RequestContext, cutover: ChecklistCutover, item: CutoverItemRow, done: boolean, now: Date): Promise<string | null> {
    if (item.taskId === null) return done ? null : openTaskInTx(db, ctx, cutover, item);
    const [task] = await listModuleTasksInTx(db, ctx, 'ERP', { about: { entityType: 'CUTOVER_ITEM', entityId: item.id } }, { take: 1 });
    if (task && (task.completedAt !== null) !== done) {
        const moved = await changeModuleTaskInTx(db, ctx, 'ERP', task.id, task.version, done ? { status: 'CLOSED', completedAt: now } : { status: 'OPEN', completedAt: null });
        if (!moved) throw erpStaleVersion('cutover task', { id: task.id });
    }
    return item.taskId;
}

const NO_ANSWER = {
    evidenceReference: null, validUntil: null, ownerUserId: null, backupUserId: null, formerLastNumber: null, answeredByUserId: null, answeredAt: null,
} as const satisfies Prisma.ErpCutoverItemUncheckedUpdateInput;

async function writeItemInTx(db: PrismaTx, ctx: RequestContext, cutover: ChecklistCutover, item: CutoverItemRow, data: Prisma.ErpCutoverItemUncheckedUpdateInput & { itemStatus: string }, now: Date): Promise<CutoverItemRow> {
    const taskId = await followTaskInTx(db, ctx, cutover, item, data.itemStatus !== 'OPEN', now);
    return db.erpCutoverItem.update({ where: { id: item.id }, data: { ...data, ...(taskId !== item.taskId ? { taskId } : {}), version: item.version + 1 }, select: cutoverItemSelect });
}

/**
 * Read every line again under the caller's lock on the book: add the ones a new
 * tax service asks for, set each system line to what the records say, and open
 * a proof that no longer holds on the cutover day. Only while it is PLANNED.
 */
export async function refreshLinesInTx(db: PrismaTx, ctx: RequestContext, book: CutoverBook, cutover: ChecklistCutover, now: Date): Promise<{ items: CutoverItemRow[]; changed: number }> {
    const wanted = await linesOfInTx(db, ctx.tenantId, book, cutover, areasOf(cutover));
    const met = await readSystemLinesInTx(db, ctx, book, cutover, now);
    const known = new Set((await readCutoverItemsInTx(db, ctx.tenantId, cutover.id)).map(lineKey));
    const missing = wanted.filter((l) => !known.has(lineKey(l)));
    if (missing.length > 0) {
        await db.erpCutoverItem.createMany({
            data: missing.map((l) => ({ tenantId: ctx.tenantId, cutoverId: cutover.id, bookId: book.id, itemCode: l.itemCode, itemSubject: l.itemSubject, systemChecked: isSystemCode(l.itemCode) })),
        });
    }
    const holdsUntil = [dateAsDay(cutover.cutoverDay), dayOfBook(book.timeZone, now)].sort()[1];
    const items: CutoverItemRow[] = [];
    let changed = missing.length;
    for (const item of await readCutoverItemsInTx(db, ctx.tenantId, cutover.id)) {
        const system = isSystemCode(item.itemCode) && item.itemStatus !== 'NOT_NEEDED';
        const lapsed = item.itemStatus === 'DONE' && item.validUntil !== null && dateAsDay(item.validUntil) < holdsUntil;
        const status = system ? (met.has(lineKey(item)) ? 'DONE' : 'OPEN') : lapsed ? 'OPEN' : item.itemStatus;
        const evidence = system ? (met.get(lineKey(item)) ?? null) : null;
        if (status === item.itemStatus && (status !== 'OPEN' || item.taskId !== null) && (!system || evidence === item.evidenceReference)) {
            items.push(item);
            continue;
        }
        if (status !== item.itemStatus) changed += 1;
        items.push(await writeItemInTx(db, ctx, cutover, item, system ? { itemStatus: status, evidenceReference: evidence } : { itemStatus: status, ...NO_ANSWER }, now));
    }
    return { items, changed };
}

/** Close the tasks of a cutover that is given up. Its lines stay as they were read. */
export async function closeCutoverTasksInTx(db: PrismaTx, ctx: RequestContext, cutover: ChecklistCutover, now: Date): Promise<void> {
    for (const item of await readCutoverItemsInTx(db, ctx.tenantId, cutover.id)) {
        if (item.taskId !== null) await followTaskInTx(db, ctx, cutover, item, true, now);
    }
}

export function itemView(item: CutoverItemRow) {
    return { ...item, validUntil: dayOrNull(item.validUntil) };
}

export function openLines(items: readonly CutoverItemRow[]): string[] {
    return items.filter((i) => i.itemStatus === 'OPEN').map((i) => (i.itemSubject ? `${i.itemCode}:${i.itemSubject}` : i.itemCode));
}

function assertPlanned(cutover: CutoverRow): void {
    if (cutover.cutoverStatus !== 'PLANNED') {
        throw new ConflictError('The checklist changes only while the cutover is planned. Take the freeze back first.', { reason: 'ERP_CUTOVER_NOT_PLANNED', cutoverStatus: cutover.cutoverStatus });
    }
}

// ─── The commands ─────────────────────────────────────────────────────────

/** Read the records again and say which lines are met. */
export async function refreshErpCutoverChecklist(ctx: RequestContext, cutoverId: string, now = new Date()) {
    await assertErpPerson(ctx, 'accounting_manage', 'ErpCutover', cutoverId);
    const out = await runInTenantContext(ctx, async (db) => {
        const { cutover, book } = await lockCutoverInTx(db, ctx, cutoverId);
        assertPlanned(cutover);
        const { items, changed } = await refreshLinesInTx(db, ctx, book, cutover, now);
        if (changed > 0) {
            await logEvent(db, ctx, {
                action: 'ERP_CUTOVER_CHECKLIST_READ', entityType: 'ErpCutover', entityId: cutover.id,
                detailsJson: { category: 'custom', event: 'erp_cutover_checklist_read', bookId: book.id, cutoverNo: cutover.cutoverNo, changed, open: openLines(items) },
            });
        }
        return { cutoverId: cutover.id, items: items.map(itemView), open: openLines(items), changed };
    }, CUTOVER_TX);
    if (out.changed > 0) await moduleTasksChanged(ctx);
    return out;
}

export interface AnswerCutoverItemInput {
    /** OPEN takes an answer back. */
    answer: 'DONE' | 'NOT_NEEDED' | 'OPEN';
    evidenceReference?: string;
    /** SERVICE_SIGN_OFF: the last day the proof holds. */
    validUntil?: string;
    /** DEADLINE_OWNER: who keeps the deadlines, and who does it when they are away. */
    ownerUserId?: string;
    backupUserId?: string;
    /** NUMBERS_CONTINUE: the last number the former system used. */
    lastNumber?: number;
    expectedVersion: number;
}

/** The two people of a deadline, both working here now and able to open what is due. */
async function assertDeadlinePeopleInTx(db: PrismaTx, ctx: RequestContext, ownerUserId: string | undefined, backupUserId: string | undefined): Promise<void> {
    if (!ownerUserId || !backupUserId || ownerUserId === backupUserId) {
        throw badRequest('A deadline has an owner and a different backup.', { reason: 'ERP_CUTOVER_BACKUP_REQUIRED' });
    }
    const members = await db.tenantMembership.findMany({
        where: { tenantId: ctx.tenantId, userId: { in: [ownerUserId, backupUserId] }, status: 'ACTIVE', role: { notIn: ['EXTERNAL_AUDITOR', 'CLIENT'] } }, select: { userId: true }, take: 2,
    });
    const notHere = badRequest('Both people must be active members of the workspace.', { reason: 'ERP_CUTOVER_NOT_A_MEMBER' });
    if (members.length < 2) throw notHere;
    await assertSeatsInTx(db, ctx, 'ERP', [ownerUserId, backupUserId], notHere);
}

async function cleanAnswerInTx(db: PrismaTx, ctx: RequestContext, book: CutoverBook, cutover: CutoverRow, item: CutoverItemRow, input: AnswerCutoverItemInput, now: Date) {
    if (input.answer === 'OPEN') return { itemStatus: 'OPEN', ...NO_ANSWER };
    const evidenceReference = cleanTaxRef(input.evidenceReference, 'evidenceReference');
    const answered = { ...NO_ANSWER, evidenceReference, answeredByUserId: ctx.userId as string, answeredAt: now };
    if (input.answer === 'NOT_NEEDED') {
        if (!notNeededAllowed(item.itemCode, cutover.formerSystemLabel !== null)) {
            throw new ConflictError('This line is needed for every cutover.', { reason: 'ERP_CUTOVER_ITEM_NEEDED', itemCode: item.itemCode });
        }
        return { itemStatus: 'NOT_NEEDED', ...answered };
    }
    if (item.itemCode === 'SERVICE_SIGN_OFF') {
        const validUntil = input.validUntil;
        if (!isCalendarDay(validUntil)) throw badRequest('A day is written YYYY-MM-DD.', { reason: 'ERP_FIELD_INVALID', field: 'validUntil' });
        if (validUntil < dateAsDay(cutover.cutoverDay) || validUntil < dayOfBook(book.timeZone, now)) {
            throw badRequest('The proof must still hold on the cutover day.', { reason: 'ERP_CUTOVER_SIGN_OFF_SHORT' });
        }
        return { itemStatus: 'DONE', ...answered, validUntil: dayAsDate(validUntil) };
    }
    if (item.itemCode === 'DEADLINE_OWNER') {
        await assertDeadlinePeopleInTx(db, ctx, input.ownerUserId, input.backupUserId);
        return { itemStatus: 'DONE', ...answered, ownerUserId: input.ownerUserId as string, backupUserId: input.backupUserId as string };
    }
    if (item.itemCode === 'NUMBERS_CONTINUE') {
        const stated = input.lastNumber !== undefined;
        if (stated ? !isLastNumber(input.lastNumber) : cutover.formerSystemLabel !== null) {
            throw badRequest('State the last number the former system used, up to ten digits.', { reason: 'ERP_CUTOVER_LAST_NUMBER', field: 'lastNumber' });
        }
        return { itemStatus: 'DONE', ...answered, formerLastNumber: input.lastNumber ?? null };
    }
    return { itemStatus: 'DONE', ...answered };
}

/** Whether the line already says exactly this, so a repeated answer is the same one. */
function alreadySays(item: CutoverItemRow, data: Awaited<ReturnType<typeof cleanAnswerInTx>>): boolean {
    return item.itemStatus === data.itemStatus && item.evidenceReference === data.evidenceReference && dayOrNull(item.validUntil) === dayOrNull(data.validUntil)
        && item.ownerUserId === data.ownerUserId && item.backupUserId === data.backupUserId && item.formerLastNumber === data.formerLastNumber;
}

/** Answer a line with the reference that proves it, or take the answer back. */
export async function answerErpCutoverItem(ctx: RequestContext, cutoverId: string, itemId: string, input: AnswerCutoverItemInput, now = new Date()) {
    await assertErpPerson(ctx, 'accounting_manage', 'ErpCutoverItem', itemId);
    oneOf(input.answer, ['DONE', 'NOT_NEEDED', 'OPEN'] as const, 'answer');
    const out = await runInTenantContext(ctx, async (db) => {
        const { cutover, book } = await lockCutoverInTx(db, ctx, cutoverId);
        assertPlanned(cutover);
        const item = await db.erpCutoverItem.findFirst({ where: { id: itemId, tenantId: ctx.tenantId, cutoverId: cutover.id }, select: cutoverItemSelect });
        if (!item) throw notFound('Checklist line not found.');
        const system = isSystemCode(item.itemCode);
        if (system && (input.answer === 'DONE' || (input.answer === 'OPEN' && item.itemStatus !== 'NOT_NEEDED'))) {
            throw new ConflictError('This line is read from the records. Nobody answers it.', { reason: 'ERP_CUTOVER_ITEM_SYSTEM', itemCode: item.itemCode });
        }
        const data = await cleanAnswerInTx(db, ctx, book, cutover, item, input, now);
        if (alreadySays(item, data)) return { item: itemView(item), replayed: true };
        if (item.version !== input.expectedVersion) throw erpStaleVersion('checklist line', itemView(item));
        // A system line somebody answered as not needed says so by their name, and goes back to the records when it opens.
        const saved = await writeItemInTx(db, ctx, cutover, item, { ...data, ...(system ? { systemChecked: input.answer === 'OPEN' } : {}) }, now);
        await logEvent(db, ctx, {
            action: 'ERP_CUTOVER_ITEM_ANSWERED', entityType: 'ErpCutoverItem', entityId: item.id,
            detailsJson: {
                category: 'custom', event: 'erp_cutover_item_answered', bookId: book.id, cutoverId: cutover.id, itemCode: item.itemCode, itemSubject: item.itemSubject,
                before: { itemStatus: item.itemStatus }, after: { itemStatus: saved.itemStatus }, version: saved.version,
            },
        });
        return { item: itemView(saved), replayed: false };
    }, CUTOVER_TX);
    if (!out.replayed) await moduleTasksChanged(ctx);
    return out;
}
