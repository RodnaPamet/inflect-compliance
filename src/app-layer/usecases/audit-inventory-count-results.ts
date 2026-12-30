/**
 * THE RESULTS OF A TEST COUNT (Infleqt Audit 7b-2): what was counted beside what the
 * book says, what that says of the whole list, what the auditor decided about each
 * difference, and the conclusion with its review.
 *
 *   - Worked out each time it is read (`lib/audit-inventory/results.ts`), and nothing
 *     of it is stored. What a person adds is: a decision, a conclusion, a review.
 *   - A decision speaks of one difference, a conclusion of everything that was recorded
 *     when it was given. Later work leaves both readable and out of date.
 *   - Nothing here is blocked by an unfinished count, a missing conclusion or a missing
 *     review; each says so for as long as it is so, also when the audit is completed.
 *   - The program concludes nothing. Another person than the one who concluded reviews.
 *
 * This is the desk: the figures of the book and every person's numbers are here, and
 * nothing of it in what a person counting reads. Fieldwork, while the audit is planned
 * or in progress; a review asks for `audits.manage`. Audit edition only.
 */
import type { Prisma } from '@prisma/client';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { badRequest, ConflictError, forbidden, notFound } from '@/lib/errors/types';
import { NOT_IN_EDITION } from '@/lib/edition/edition';
import { readTenantEdition } from '@/lib/edition/tenant-edition';
import { fromMillionths, toMillionths } from '@/lib/audit-datasets/kinds';
import { readQuantity } from '@/lib/audit-inventory/count';
import { CONCLUSION_MAX, DECISIONS_PER_LINE, DECISION_NOTE_MAX, SIGN_OFFS_PER_COUNT, figuresThen, judgeLine, rulesVersionOf } from '@/lib/audit-inventory/results';
import { assertCanReadInventory, assertCanRecordInventory, assertCanReviewInventory } from '../policies/audit-inventory.policies';
import { AuditInventoryCountRepository, type StoredCount, type StoredLine } from '../repositories/AuditInventoryCountRepository';
import { AuditInventoryJudgementRepository, type StoredSignOff } from '../repositories/AuditInventoryJudgementRepository';
import { logEvent } from '../events/audit';
import { readResults, theDay, toBookLine, toCountedEntry, toPlaceDay, type AttachmentView, type ConclusionView, type CountResultsView, type DecisionView, type ResultEntry, type ResultLine } from '../services/audit-inventory-count-results';
import { holdCount, keyReused } from '../services/audit-inventory-hold';
import { cleanOrNull } from '../services/audit-inventory-records';
import { signOffStanding, standingOn } from '../services/audit-inventory-sign-off';
import type { ConcludeInventoryCountInput, DecideInventoryDifferenceInput, ReviewInventoryCountInput } from '../schemas/audit-inventory.schemas';
import type { RequestContext } from '../types';

export type { AttachmentView, ConclusionView, CountResultsView, DecisionView, ResultEntry, ResultLine };

async function assertInEdition(ctx: RequestContext): Promise<void> {
    if ((await readTenantEdition({ tenantId: ctx.tenantId })) !== 'AUDIT') {
        throw forbidden(NOT_IN_EDITION, { reason: NOT_IN_EDITION });
    }
}

/** The results of a test count, for the desk. */
export async function getInventoryCountResults(ctx: RequestContext, countId: string): Promise<CountResultsView> {
    assertCanReadInventory(ctx);
    await assertInEdition(ctx);
    return runInTenantContext(ctx, async (db) => {
        const count = await AuditInventoryCountRepository.get(db, ctx, countId);
        if (!count) throw notFound('Test count not found');
        return readResults(db, ctx, count);
    });
}

// ─── A decision ───

/** How much is explained, without a sign, or a refusal. */
function readExplained(typed: string | null): string {
    if (typed === null) return '0';
    const read = readQuantity(typed);
    if (!read.ok) throw badRequest('This is not a quantity. Use digits, one decimal mark, * and +.', { reason: 'QUANTITY_INVALID', field: 'explained', why: read.reason });
    if (read.value === '0') throw badRequest('Say how much of the difference this explains, or decide that it is an error.', { reason: 'EXPLAINED_NEEDED' });
    return read.value;
}

/** The difference a line has now, or a refusal that says why there is nothing to decide. */
async function differenceToDecide(db: PrismaTx, ctx: RequestContext, count: StoredCount, line: StoredLine): Promise<string> {
    const entries = await AuditInventoryCountRepository.entriesOfLine(db, ctx, line.id);
    const records = (await AuditInventoryCountRepository.placeRecords(db, ctx, count.id)).filter(({ place }) => place === line.place);
    const { state, why, difference } = judgeLine(toBookLine(line), entries.map(toCountedEntry), theDay(count), records.map(toPlaceDay), null);
    if (state === 'NOT_COUNTED') throw new ConflictError('This line could not be counted, so there is nothing to explain. Check it another way, or leave it as an error.', { reason: 'COUNT_LINE_NOT_COUNTED' });
    if (difference === null) throw new ConflictError('This line has no difference from the book yet.', { reason: 'NO_DIFFERENCE', why });
    if (difference === '0') throw new ConflictError('This line has no difference from the book.', { reason: 'NO_DIFFERENCE', why: 'EQUAL' });
    return difference;
}

/** Decide about the difference of one line: that it is an error, or how much of it is none and why. The last decision counts. */
export async function decideInventoryDifference(ctx: RequestContext, countId: string, input: DecideInventoryDifferenceInput): Promise<CountResultsView> {
    assertCanRecordInventory(ctx);
    await assertInEdition(ctx);
    const { code, commandKey } = input;
    const note = cleanOrNull(input.note, DECISION_NOTE_MAX);
    if (note === null) throw badRequest('Say in words why you decide so.', { reason: 'NOTE_NEEDED' });
    const about = toMillionths(input.about);
    const size = toMillionths(readExplained(input.explained));
    const explained = about < BigInt(0) ? -size : size;
    return runInTenantContext(ctx, async (db) => {
        const { count, assertOpen } = await holdCount(db, ctx, countId);
        const line = await AuditInventoryCountRepository.line(db, ctx, count.id, input.lineId);
        if (!line) throw notFound('Line not found');
        // One command for two lines at once: the second one finds the first.
        await AuditInventoryCountRepository.waitTurn(db, ctx, `command:${commandKey}`);
        // The turn of those who count it too, so its difference stays as it is meanwhile.
        await AuditInventoryCountRepository.waitTurn(db, ctx, `line:${line.id}`);
        const before = await AuditInventoryJudgementRepository.decisionByCommand(db, ctx, commandKey);
        if (before) {
            const isSame =
                before.countLineId === line.id && before.decidedByUserId === ctx.userId && before.decisionCode === code && before.inventoryDecisionNote === note &&
                before.about.toFixed() === fromMillionths(about) && before.explained.toFixed() === fromMillionths(explained);
            if (!isSame) throw keyReused();
            return readResults(db, ctx, count);
        }
        assertOpen();
        const difference = await differenceToDecide(db, ctx, count, line);
        if (toMillionths(difference) !== about) throw new ConflictError('The difference of this line has just changed. Reload the page.', { reason: 'DIFFERENCE_CHANGED' });
        if (size > (about < BigInt(0) ? -about : about)) throw badRequest('This explains more than the whole difference.', { reason: 'EXPLAINED_TOO_MUCH' });
        const last = (await AuditInventoryJudgementRepository.decisionsOfLine(db, ctx, line.id)).at(-1)?.ordinal ?? 0;
        if (last !== input.after) throw new ConflictError('Somebody decided about this line since you opened the page. Reload it and read their decision.', { reason: 'DECISION_CHANGED' });
        if (last >= DECISIONS_PER_LINE) throw new ConflictError(`A line holds up to ${DECISIONS_PER_LINE} decisions.`, { reason: 'DECISIONS_MAX', max: DECISIONS_PER_LINE });
        const stored = await AuditInventoryJudgementRepository.addDecision(db, ctx, {
            auditId: count.auditId,
            source: 'COUNT_LINE',
            countId: count.id,
            countLineId: line.id,
            ordinal: last + 1,
            about: fromMillionths(about),
            explained: fromMillionths(explained),
            decisionCode: code,
            inventoryDecisionNote: note,
            commandKey,
        });
        await logEvent(db, ctx, {
            action: 'INVENTORY_DIFFERENCE_DECIDED',
            entityType: 'AuditInventoryDecision',
            entityId: stored.id,
            detailsJson: { category: 'custom', event: 'inventory_difference_decided', auditId: count.auditId, countId: count.id, lineId: line.id, number: stored.ordinal, code },
        });
        return readResults(db, ctx, count);
    });
}

// ─── Conclusion and review ───

const nextSignOff = (signOffs: readonly StoredSignOff[]): number => {
    if (signOffs.length >= SIGN_OFFS_PER_COUNT) throw new ConflictError(`A count holds up to ${SIGN_OFFS_PER_COUNT} conclusions and reviews.`, { reason: 'SIGN_OFFS_MAX', max: SIGN_OFFS_PER_COUNT });
    return (signOffs.at(-1)?.ordinal ?? 0) + 1;
};

/** Conclude about a count in words, on the results as they were read. The last conclusion counts. */
export async function concludeInventoryCount(ctx: RequestContext, countId: string, input: ConcludeInventoryCountInput): Promise<CountResultsView> {
    assertCanRecordInventory(ctx);
    await assertInEdition(ctx);
    const conclusion = cleanOrNull(input.conclusion, CONCLUSION_MAX);
    if (conclusion === null) throw badRequest('Write what you conclude.', { reason: 'CONCLUSION_NEEDED' });
    return runInTenantContext(ctx, async (db) => {
        const { count, assertOpen } = await holdCount(db, ctx, countId, 'ALONE');
        await AuditInventoryCountRepository.waitTurn(db, ctx, `command:${input.commandKey}`);
        const before = await AuditInventoryJudgementRepository.signOffByCommand(db, ctx, input.commandKey);
        if (before) {
            if (before.countId !== count.id || before.step !== 'CONCLUDED' || before.concludedByUserId !== ctx.userId || before.inventoryConclusion !== conclusion) throw keyReused();
            return readResults(db, ctx, count);
        }
        assertOpen();
        const now = (await standingOn(db, ctx, [count.id])).get(count.id)!;
        if (now !== input.standsOn) throw new ConflictError('Something was recorded in this count since you opened the page. Reload it and read the results again.', { reason: 'RESULTS_CHANGED' });
        // The results as they are under this lock, which are those that were read.
        const read = await readResults(db, ctx, count);
        if (read.lastSignOff !== input.after) throw new ConflictError('Somebody concluded or reviewed since you opened the page. Reload it and read that first.', { reason: 'CONCLUSION_CHANGED' });
        const ordinal = nextSignOff(await AuditInventoryJudgementRepository.signOffs(db, ctx, count.id));
        const figures = figuresThen(read.projection, read.open, read.records);
        const stored = await AuditInventoryJudgementRepository.addSignOff(db, ctx, { auditId: count.auditId, source: 'COUNT', countId: count.id, ordinal, step: 'CONCLUDED', inventoryConclusion: conclusion, concludedByUserId: ctx.userId, standsOn: now, rulesVersion: rulesVersionOf(count), figures: figures as unknown as Prisma.InputJsonValue, commandKey: input.commandKey });
        const view = await readResults(db, ctx, count);
        await logEvent(db, ctx, {
            action: 'INVENTORY_CONCLUDED',
            entityType: 'AuditInventorySignOff',
            entityId: stored.id,
            detailsJson: { category: 'custom', event: 'inventory_concluded', auditId: count.auditId, countId: count.id, number: ordinal, standsOn: now, linesToCount: view.open.toCount, undecided: view.open.undecided },
        });
        return view;
    });
}

/** Review the last conclusion, as another person who manages audits. It is refused for one given before the last change. */
export async function reviewInventoryCount(ctx: RequestContext, countId: string, input: ReviewInventoryCountInput): Promise<CountResultsView> {
    assertCanReviewInventory(ctx);
    await assertInEdition(ctx);
    return runInTenantContext(ctx, async (db) => {
        const { count, assertOpen } = await holdCount(db, ctx, countId, 'ALONE');
        await AuditInventoryCountRepository.waitTurn(db, ctx, `command:${input.commandKey}`);
        const signOffs = await AuditInventoryJudgementRepository.signOffs(db, ctx, count.id);
        const before = await AuditInventoryJudgementRepository.signOffByCommand(db, ctx, input.commandKey);
        if (before) {
            const reviewed = signOffs.find(({ ordinal }) => ordinal === before.ordinal - 1);
            if (before.countId !== count.id || before.step !== 'REVIEWED' || before.reviewedByUserId !== ctx.userId || reviewed?.ordinal !== input.conclusion) throw keyReused();
            return readResults(db, ctx, count);
        }
        assertOpen();
        const now = (await standingOn(db, ctx, [count.id])).get(count.id)!;
        const { conclusion, outOfDate, review } = signOffStanding(signOffs, now);
        if (conclusion === null) throw new ConflictError('There is no conclusion to review yet.', { reason: 'NOT_CONCLUDED' });
        if (conclusion.ordinal !== input.conclusion) throw new ConflictError('There is a newer conclusion. Reload the page and read it.', { reason: 'CONCLUSION_CHANGED' });
        if (conclusion.concludedByUserId === ctx.userId) throw forbidden('Another person has to review your conclusion.', { reason: 'OWN_CONCLUSION' });
        if (outOfDate) throw new ConflictError('This conclusion was given before the last change. It has to be given again first.', { reason: 'CONCLUSION_OUT_OF_DATE' });
        if (review !== null) throw new ConflictError('This conclusion was already reviewed.', { reason: 'ALREADY_REVIEWED' });
        const ordinal = nextSignOff(signOffs);
        const stored = await AuditInventoryJudgementRepository.addSignOff(db, ctx, { auditId: count.auditId, source: 'COUNT', countId: count.id, ordinal, step: 'REVIEWED', concludedByUserId: conclusion.concludedByUserId, reviewedByUserId: ctx.userId, standsOn: now, rulesVersion: conclusion.rulesVersion, commandKey: input.commandKey });
        await logEvent(db, ctx, {
            action: 'INVENTORY_REVIEWED',
            entityType: 'AuditInventorySignOff',
            entityId: stored.id,
            detailsJson: { category: 'custom', event: 'inventory_reviewed', auditId: count.auditId, countId: count.id, number: ordinal, conclusion: conclusion.ordinal, standsOn: now },
        });
        return readResults(db, ctx, count);
    });
}
