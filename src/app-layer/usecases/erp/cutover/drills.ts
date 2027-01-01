/**
 * The drills a company runs before ERP takes over (Inflect Business P27.2):
 * what was tried, what was measured and where the proof is, checked by another
 * person.
 *
 * Recording a drill runs nothing. The exercise happens in the product (an
 * attempt, a restore, a second writer) and the record says what came out of it.
 * It is written once; a wrong one is refused by its reviewer and recorded again.
 */
import type { Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { canonicalJson } from '@/lib/canonical-json';
import { badRequest, ConflictError, forbidden, notFound } from '@/lib/errors/types';
import {
    drillStanding, ERP_DRILL_KINDS, ERP_DRILL_OUTCOMES, readDrillMeasures, type ErpDrillKind, type ErpDrillOutcome, type ErpDrillStanding,
} from '@/lib/erp/cutover/drills';
import { approvedAloneInTx, oneClosePersonAllowedInTx } from '../close/approver';
import { assertVersion, commandReused } from '../close/support';
import { assertErp, assertErpCommandId, assertErpPerson, erpPageSize, erpStaleVersion, holdsErpKey, isErpPerson, isErpRecordId, recordErpDenial } from '../policy';
import { asJson, cleanTaxRef, lockTaxBook, oneOf, readTaxBook } from '../tax-support';

const DRILL_REVIEWS = ['CONFIRMED', 'REFUSED'] as const;
export type ErpDrillReview = (typeof DRILL_REVIEWS)[number];

const drillSelect = {
    id: true, bookId: true, drillKind: true, drillOutcome: true, startedAt: true, finishedAt: true, measuresJson: true, evidenceReference: true, attemptId: true,
    recordedByUserId: true, reviewedByUserId: true, reviewedAt: true, reviewOutcome: true, approvedAlone: true, createKey: true, version: true, createdAt: true,
} satisfies Prisma.ErpCutoverDrillSelect;
type DrillRow = Prisma.ErpCutoverDrillGetPayload<{ select: typeof drillSelect }>;

const drillView = ({ createKey: _key, measuresJson, ...d }: DrillRow) => ({
    ...d, drillKind: d.drillKind as ErpDrillKind, drillOutcome: d.drillOutcome as ErpDrillOutcome, reviewOutcome: d.reviewOutcome as ErpDrillReview | null,
    measures: measuresJson as Record<string, number>,
});

const drillAudit = (event: string, d: DrillRow, more: Record<string, unknown> = {}) =>
    ({ category: 'custom' as const, event, bookId: d.bookId, drillKind: d.drillKind, drillOutcome: d.drillOutcome, ...more });

/** A moment that has passed. */
function pastMoment(value: unknown, field: string): Date {
    const at = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(value) ? new Date(value) : null;
    if (!at || Number.isNaN(at.getTime()) || at.getTime() > Date.now()) throw badRequest('Give the time the drill started and finished. Neither is in the future.', { reason: 'ERP_FIELD_INVALID', field });
    return at;
}

export interface RecordErpDrillInput {
    readonly bookId: string;
    readonly drillKind: ErpDrillKind;
    readonly outcome: ErpDrillOutcome;
    /** ISO moments. */
    readonly startedAt: string;
    readonly finishedAt: string;
    /** What was measured: codes with whole numbers, at least one. */
    readonly measures: Record<string, number>;
    /** Where the proof is kept. */
    readonly evidenceReference: string;
    /** The filing or declaration attempt the drill was made on. */
    readonly attemptId?: string;
    readonly commandId: string;
}

/** Record a drill as it went. One that failed is recorded too. */
export async function recordErpDrill(ctx: RequestContext, input: RecordErpDrillInput) {
    await assertErpPerson(ctx, 'accounting_manage', 'ErpCutoverDrill', input.bookId);
    const createKey = assertErpCommandId(input.commandId);
    const drillKind = oneOf(input.drillKind, ERP_DRILL_KINDS, 'drillKind');
    const drillOutcome = oneOf(input.outcome, ERP_DRILL_OUTCOMES, 'outcome');
    const startedAt = pastMoment(input.startedAt, 'startedAt');
    const finishedAt = pastMoment(input.finishedAt, 'finishedAt');
    if (finishedAt < startedAt) throw badRequest('A drill finishes after it started.', { reason: 'ERP_FIELD_INVALID', field: 'finishedAt' });
    const measures = readDrillMeasures(input.measures);
    if (!measures) throw badRequest('Give what the drill measured, as codes with whole numbers.', { reason: 'ERP_DRILL_MEASURES_INVALID' });
    const evidenceReference = cleanTaxRef(input.evidenceReference, 'evidenceReference');
    const attemptId = input.attemptId ?? null;
    if (attemptId !== null && !isErpRecordId(attemptId)) throw badRequest('Name an attempt of this book.', { reason: 'ERP_FIELD_INVALID', field: 'attemptId' });

    return runInTenantContext(ctx, async (db) => {
        const book = await readTaxBook(db, ctx, input.bookId);
        await lockTaxBook(db, book.id);
        const before = await db.erpCutoverDrill.findFirst({ where: { tenantId: ctx.tenantId, createKey }, select: drillSelect });
        if (before) {
            const same = before.bookId === book.id && before.drillKind === drillKind && before.drillOutcome === drillOutcome && before.startedAt.getTime() === startedAt.getTime()
                && before.finishedAt.getTime() === finishedAt.getTime() && canonicalJson(before.measuresJson) === canonicalJson(measures) && before.evidenceReference === evidenceReference
                && before.attemptId === attemptId && before.recordedByUserId === ctx.userId;
            return same ? { ...drillView(before), replayed: true } : commandReused();
        }
        if (attemptId !== null && !(await attemptIsOfBookInTx(db, ctx.tenantId, book.id, attemptId))) throw notFound('Attempt not found.');
        const drill = await db.erpCutoverDrill.create({
            data: { tenantId: ctx.tenantId, bookId: book.id, drillKind, drillOutcome, startedAt, finishedAt, measuresJson: asJson(measures), evidenceReference, attemptId, recordedByUserId: ctx.userId as string, createKey },
            select: drillSelect,
        });
        await logEvent(db, ctx, {
            action: 'ERP_DRILL_RECORDED', entityType: 'ErpCutoverDrill', entityId: drill.id, detailsJson: drillAudit('erp_drill_recorded', drill, { measures, attemptId }),
        });
        return { ...drillView(drill), replayed: false };
    });
}

/** An attempt to file with an authority, of either register. */
async function attemptIsOfBookInTx(db: PrismaTx, tenantId: string, bookId: string, attemptId: string): Promise<boolean> {
    const where = { id: attemptId, tenantId, bookId };
    return (await db.erpFilingAttempt.findFirst({ where, select: { id: true } })) !== null || (await db.erpDeclarationAttempt.findFirst({ where, select: { id: true } })) !== null;
}

/** Say, as somebody who did not run it, whether the record is right. Once. */
export async function reviewErpDrill(ctx: RequestContext, drillId: string, input: { decision: ErpDrillReview; expectedVersion: number }) {
    await assertErpPerson(ctx, 'accounting_approve', 'ErpCutoverDrill', drillId);
    const decision = oneOf(input.decision, DRILL_REVIEWS, 'decision');
    const expectedVersion = assertVersion(input.expectedVersion);
    const outcome = await runInTenantContext(ctx, async (db) => {
        const { bookId } = await readDrillInTx(db, ctx, drillId);
        await lockTaxBook(db, bookId);
        const drill = await readDrillInTx(db, ctx, drillId);
        if (drill.reviewOutcome === decision && drill.version === expectedVersion + 1 && drill.reviewedByUserId === ctx.userId) return { ...drillView(drill), replayed: true };
        if (drill.reviewOutcome !== null) throw new ConflictError('This drill is already reviewed.', { reason: 'ERP_DRILL_REVIEWED' });
        if (drill.version !== expectedVersion) throw erpStaleVersion('drill', drillView(drill));
        const approvedAlone = await approvedAloneInTx(db, ctx, bookId, drill.recordedByUserId);
        if (approvedAlone === null) return { selfApproval: true as const };
        const after = await db.erpCutoverDrill.update({
            where: { id: drill.id }, data: { reviewOutcome: decision, reviewedByUserId: ctx.userId, reviewedAt: new Date(), approvedAlone, version: drill.version + 1 }, select: drillSelect,
        });
        await logEvent(db, ctx, {
            action: 'ERP_DRILL_REVIEWED', entityType: 'ErpCutoverDrill', entityId: drill.id, detailsJson: drillAudit('erp_drill_reviewed', drill, { decision, approvedAlone }),
        });
        return { ...drillView(after), replayed: false };
    });
    if ('selfApproval' in outcome) {
        await recordErpDenial(ctx, 'ErpCutoverDrill', drillId, 'ERP_DRILL_SELF_REVIEW');
        throw forbidden('Somebody who did not record the drill reviews it.', { reason: 'ERP_DRILL_SELF_REVIEW' });
    }
    return outcome;
}

async function readDrillInTx(db: PrismaTx, ctx: RequestContext, drillId: string): Promise<DrillRow> {
    const drill = isErpRecordId(drillId) ? await db.erpCutoverDrill.findFirst({ where: { id: drillId, tenantId: ctx.tenantId }, select: drillSelect }) : null;
    if (!drill) throw notFound('Drill not found.');
    return drill;
}

/** The newest reviewed drill of each kind, where it passed and was confirmed, and its age. Null: that kind has none, or the newest one did not count. */
export async function readErpDrillStandingInTx(db: PrismaTx, tenantId: string, bookId: string, now: Date = new Date()): Promise<Record<ErpDrillKind, ErpDrillStanding | null>> {
    const drills = await db.erpCutoverDrill.findMany({
        where: { tenantId, bookId, reviewOutcome: { not: null } }, orderBy: [{ drillKind: 'asc' }, { finishedAt: 'desc' }, { id: 'desc' }], distinct: ['drillKind'],
        select: { id: true, drillKind: true, drillOutcome: true, reviewOutcome: true, finishedAt: true, approvedAlone: true }, take: ERP_DRILL_KINDS.length,
    });
    return drillStanding(drills, now);
}

export async function listErpDrills(ctx: RequestContext, query: { bookId: string; drillKind?: ErpDrillKind; limit?: number }) {
    await assertErp(ctx, 'view', 'ErpCutoverDrill', query.bookId);
    const drillKind = query.drillKind === undefined ? undefined : oneOf(query.drillKind, ERP_DRILL_KINDS, 'drillKind');
    return runInTenantContext(ctx, async (db) => {
        const book = await readTaxBook(db, ctx, query.bookId);
        const rows = await db.erpCutoverDrill.findMany({
            where: { tenantId: ctx.tenantId, bookId: book.id, ...(drillKind ? { drillKind } : {}) }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: erpPageSize(query.limit), select: drillSelect,
        });
        const person = isErpPerson(ctx);
        const reviews = person && holdsErpKey(ctx, 'accounting_approve');
        const alone = reviews && (await oneClosePersonAllowedInTx(db, ctx, book.id));
        return {
            bookId: book.id,
            drills: rows.map((d) => {
                const own = d.recordedByUserId === ctx.userId;
                // Their own record waits for somebody else, unless the book lets one person do both.
                return { ...drillView(d), needsAnother: d.reviewOutcome === null && own && !alone, canReview: d.reviewOutcome === null && reviews && (!own || alone) };
            }),
            standing: await readErpDrillStandingInTx(db, ctx.tenantId, book.id),
            can: { record: person && holdsErpKey(ctx, 'accounting_manage'), review: reviews },
        };
    });
}
