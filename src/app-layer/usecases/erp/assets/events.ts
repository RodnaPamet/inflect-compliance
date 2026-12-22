/**
 * Changes to an asset in the register (Inflect Business P18.1): a transfer
 * between cost centres, an impairment, a new estimate of life or residual
 * value, and disposal.
 *
 * One person proposes a change with a reference to its evidence, and the
 * figures it leads to are worked out and stored. Another person approves
 * exactly those: they are worked out again, and a change whose figures moved
 * is refused and proposed anew. Impairment and disposal post a journal first
 * and are stamped after it; approving again finishes one that stopped in
 * between. A change never rewrites a schedule: it adds the next revision.
 *
 * @module usecases/erp/assets/events
 */
import type { Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest, ConflictError, notFound } from '@/lib/errors/types';
import { dateAsDay, dayAsDate } from '@/lib/erp/books';
import { contentHashOf } from '@/lib/erp/vat/hash';
import { planAssetEvent, type EventContent, type EventRefusal, type FixedAssetChange, type PlannedEvent } from '@/lib/erp/assets/events';
import { sharesIn, type AssetFacts } from '@/lib/erp/assets/register';
import { assertErpCommandId, assertErpPerson, erpFingerprint, erpStaleVersion, isErpRecordId } from '../policy';
import { asJson, cleanTaxRef, lockTaxBook, oneOf, readTaxBook } from '../tax-support';
import { moveAsset, readAssetInTx, type AssetRow } from './assets';
import { requireRegisterInTx } from './register';
import {
    ASSET_CLOSED_CODES, assertAssetAccounts, assertNoJournalStands, assertNothingUnfinished, assertPeriodOpen, assertShares, assetEventIds, audit, cleanAccountCode, cleanDay, cleanMinor, cleanMonths, cleanShares,
    journalToFinishInTx, postAssetJournal, refuseSelfApproval, type AssetShareInput,
} from './support';
import { approvedAloneInTx } from '../close/approver';

const eventSelect = {
    id: true, bookId: true, assetId: true, eventNo: true, eventKind: true, effectiveOn: true, contentJson: true, evidenceReference: true, eventStatus: true, journalId: true,
    proposedByUserId: true, decidedByUserId: true, approvedAlone: true, decidedAt: true, closedCode: true, commandHash: true, version: true, createdAt: true,
} satisfies Prisma.FixedAssetEventSelect;
export type AssetEventRow = Prisma.FixedAssetEventGetPayload<{ select: typeof eventSelect }>;
export { eventSelect as assetEventSelect };

/** What is stored: the change asked for, and the figures it leads to. */
interface StoredChange extends EventContent {
    readonly change: FixedAssetChange;
}

export function assetEventView(e: AssetEventRow) {
    const { contentJson, commandHash: _commandHash, effectiveOn, ...rest } = e;
    const { change, ...content } = contentJson as unknown as StoredChange;
    return { ...rest, effectiveOn: dateAsDay(effectiveOn), change, content };
}
export type ErpAssetEventView = ReturnType<typeof assetEventView>;

export type AssetChangeInput =
    | { kind: 'TRANSFER'; shares: AssetShareInput[] }
    | { kind: 'IMPAIRMENT'; components: Array<{ componentNo: number; amountMinor: number }> }
    | { kind: 'ESTIMATE'; components: Array<{ componentNo: number; remainingLifeMonths: number; residualMinor: number }> }
    | { kind: 'DISPOSAL'; proceedsMinor: number; proceedsAccount?: string | null };

function cleanChange(input: AssetChangeInput): FixedAssetChange {
    if (input.kind === 'TRANSFER') return { kind: 'TRANSFER', shares: cleanShares(input.shares) };
    if (input.kind === 'DISPOSAL') {
        const proceedsMinor = cleanMinor(input.proceedsMinor, 'proceedsMinor', 0);
        const proceedsAccount = input.proceedsAccount ? cleanAccountCode(input.proceedsAccount, 'proceedsAccount') : null;
        if ((proceedsMinor > 0) !== (proceedsAccount !== null)) throw badRequest('Name the account the proceeds stand on, and only when there are proceeds.', { reason: 'ERP_ASSET_PROCEEDS', field: 'proceedsAccount' });
        return { kind: 'DISPOSAL', proceedsMinor, proceedsAccount };
    }
    const numbers = input.components.map((c) => c.componentNo);
    if (numbers.length === 0 || new Set(numbers).size !== numbers.length) throw badRequest('Name each component once.', { reason: 'ERP_FIELD_INVALID', field: 'components' });
    const byNo = <T extends { componentNo: number }>(rows: readonly T[]) => [...rows].sort((a, b) => a.componentNo - b.componentNo);
    if (input.kind === 'IMPAIRMENT') {
        return { kind: 'IMPAIRMENT', components: byNo(input.components.map((c) => ({ componentNo: c.componentNo, amountMinor: cleanMinor(c.amountMinor, 'amountMinor', 1) }))) };
    }
    return {
        kind: 'ESTIMATE',
        components: byNo(input.components.map((c) => ({
            componentNo: c.componentNo, remainingLifeMonths: cleanMonths(c.remainingLifeMonths, 'remainingLifeMonths'), residualMinor: cleanMinor(c.residualMinor, 'residualMinor', 0),
        }))),
    };
}

function refusalOf(refused: EventRefusal, componentNo: number | undefined): Error {
    const details = { reason: `ERP_ASSET_${refused}`, ...(componentNo === undefined ? {} : { componentNo }) };
    switch (refused) {
        case 'DEPRECIATION_DUE': return new ConflictError('Post the asset\'s depreciation through that month first.', details);
        case 'PERIOD_ALREADY_CHARGED': return new ConflictError('That month\'s depreciation is posted already. Choose a later month.', details);
        case 'UNKNOWN_COMPONENT': return badRequest('The asset has no such component.', details);
        case 'AMOUNT_ABOVE_CARRYING': return badRequest('An impairment is at most what the component is still carried at.', details);
        case 'RESIDUAL_ABOVE_CARRYING': return badRequest('A residual value is at most what the component is still carried at.', details);
        case 'NOTHING_CHANGES': return badRequest('This changes nothing.', details);
    }
}

/** New figures never begin in a month that is closed: what they are due there could not be charged. */
async function assertStartsOpen(db: PrismaTx, ctx: RequestContext, bookId: string, periods: readonly string[]): Promise<void> {
    const closed = await db.erpFiscalPeriod.findFirst({
        where: { tenantId: ctx.tenantId, bookId, periodCode: { in: [...new Set(periods)] }, status: { not: 'OPEN' } }, select: { periodCode: true }, orderBy: { periodCode: 'asc' },
    });
    if (closed) throw new ConflictError('This month is closed.', { reason: 'ERP_PERIOD_CLOSED', periodCode: closed.periodCode });
}

/** The change worked out from what is stored now, or a refusal. */
async function planChange(db: PrismaTx, ctx: RequestContext, asset: AssetRow, change: FixedAssetChange, effectiveOn: string): Promise<PlannedEvent> {
    if (asset.assetStatus !== 'ACTIVE') throw new ConflictError('Only an asset in the register changes.', { reason: 'ERP_ASSET_STATE', assetStatus: asset.assetStatus });
    const month = effectiveOn.slice(0, 7);
    const facts: AssetFacts | undefined = (await requireRegisterInTx(db, ctx.tenantId, asset.bookId, { throughPeriod: month, assetIds: [asset.id] }))[0];
    if (!facts) throw notFound('Fixed asset not found.');
    const newest = await db.fixedAssetEvent.aggregate({ where: { tenantId: ctx.tenantId, assetId: asset.id, eventStatus: 'APPROVED' }, _max: { effectiveOn: true } });
    const earliest = [facts.inServiceOn, facts.recognisedOn, ...(newest._max.effectiveOn ? [dateAsDay(newest._max.effectiveOn)] : [])].sort().at(-1) as string;
    if (effectiveOn < earliest) throw badRequest('A change comes on or after the asset\'s start and its latest change.', { reason: 'ERP_ASSET_CHANGE_TOO_EARLY', field: 'effectiveOn', earliest });
    const plan = planAssetEvent(facts, change, effectiveOn);
    if ('refused' in plan) throw refusalOf(plan.refused, plan.componentNo);
    // An estimate posts nothing and starts the month after, so its own month may be closed.
    if (change.kind !== 'ESTIMATE') await assertPeriodOpen(db, ctx, asset.bookId, month);
    else await assertStartsOpen(db, ctx, asset.bookId, plan.content.components.map((c) => c.firstPeriod));
    if (change.kind === 'TRANSFER') await assertShares(db, ctx, asset.bookId, change.shares, [facts.accounts.expenseAccount]);
    if (change.kind === 'IMPAIRMENT') {
        await assertAssetAccounts(db, ctx, asset.bookId, [
            { field: 'impairmentAccount', code: facts.accounts.impairmentAccount, mayAskFor: ['COST_CENTER', 'DEPARTMENT'] }, { field: 'accumulatedAccount', code: facts.accounts.accumulatedAccount },
        ]);
        await assertShares(db, ctx, asset.bookId, sharesIn(facts, month), [facts.accounts.impairmentAccount]);
    }
    if (change.kind === 'DISPOSAL') {
        const { costAccount, accumulatedAccount, gainAccount, lossAccount } = facts.accounts;
        await assertAssetAccounts(db, ctx, asset.bookId, [
            { field: 'costAccount', code: costAccount }, { field: 'accumulatedAccount', code: accumulatedAccount }, { field: 'gainAccount', code: gainAccount }, { field: 'lossAccount', code: lossAccount },
            ...(change.proceedsAccount ? [{ field: 'proceedsAccount', code: change.proceedsAccount }] : []),
        ]);
        if (change.proceedsAccount && [costAccount, accumulatedAccount].includes(change.proceedsAccount)) {
            throw badRequest('The proceeds do not stand on the asset\'s own accounts.', { reason: 'ERP_ASSET_PROCEEDS', field: 'proceedsAccount' });
        }
    }
    return plan;
}

async function readEvent(db: PrismaTx, ctx: RequestContext, bookId: string, assetId: string, eventId: string): Promise<AssetEventRow> {
    const row = isErpRecordId(eventId) && isErpRecordId(assetId)
        ? await db.fixedAssetEvent.findFirst({ where: { id: eventId, assetId, tenantId: ctx.tenantId, bookId }, select: eventSelect })
        : null;
    if (!row) throw notFound('Asset change not found.');
    return row;
}

const eventAudit = (e: AssetEventRow, event: string) => audit(event, {
    bookId: e.bookId, assetId: e.assetId, eventNo: e.eventNo, eventKind: e.eventKind, effectiveOn: dateAsDay(e.effectiveOn), journalId: e.journalId, closedCode: e.closedCode, version: e.version,
    approvedAlone: e.approvedAlone,
});

export async function proposeErpAssetEvent(
    ctx: RequestContext, bookId: string, assetId: string, input: { commandId: string; effectiveOn: string; reference: string; change: AssetChangeInput },
) {
    await assertErpPerson(ctx, 'accounting_manage', 'FixedAsset', assetId);
    const commandId = assertErpCommandId(input.commandId);
    const effectiveOn = cleanDay(input.effectiveOn, 'effectiveOn');
    const evidenceReference = cleanTaxRef(input.reference, 'reference');
    const change = cleanChange(input.change);
    const commandHash = erpFingerprint({ command: 'asset.change', bookId, assetId, effectiveOn, evidenceReference, change, by: ctx.userId });
    return runInTenantContext(ctx, async (db) => {
        await readTaxBook(db, ctx, bookId);
        await lockTaxBook(db, bookId);
        const asset = await readAssetInTx(db, ctx, bookId, assetId);
        const earlier = await db.fixedAssetEvent.findFirst({ where: { tenantId: ctx.tenantId, commandId }, select: eventSelect });
        if (earlier) {
            if (earlier.commandHash !== commandHash) throw new ConflictError('This command id was used for something else.', { reason: 'ERP_COMMAND_REUSED' });
            return { ...assetEventView(earlier), replayed: true };
        }
        const waiting = await db.fixedAssetEvent.findFirst({ where: { tenantId: ctx.tenantId, assetId, eventStatus: 'PROPOSED' }, select: { id: true } });
        if (waiting) throw new ConflictError('Another change to this asset waits for a decision.', { reason: 'ERP_ASSET_CHANGE_WAITING', eventId: waiting.id });
        await assertNothingUnfinished(db, ctx, bookId);
        const { content } = await planChange(db, ctx, asset, change, effectiveOn);
        const newest = await db.fixedAssetEvent.aggregate({ where: { tenantId: ctx.tenantId, assetId }, _max: { eventNo: true } });
        const created = await db.fixedAssetEvent.create({
            data: {
                tenantId: ctx.tenantId, bookId, assetId, eventNo: (newest._max.eventNo ?? 0) + 1, eventKind: change.kind, effectiveOn: dayAsDate(effectiveOn),
                contentJson: asJson({ change, ...content }), evidenceReference, proposedByUserId: ctx.userId as string, commandId, commandHash,
            },
            select: eventSelect,
        });
        await logEvent(db, ctx, { action: 'ERP_ASSET_CHANGE_PROPOSED', entityType: 'FixedAssetEvent', entityId: created.id, detailsJson: eventAudit(created, 'erp_asset_change_proposed') });
        return { ...assetEventView(created), replayed: false };
    });
}

function assertProposed(e: AssetEventRow, expectedVersion: number): void {
    if (e.eventStatus !== 'PROPOSED') throw new ConflictError('This change was decided already.', { reason: 'ERP_ASSET_CHANGE_STATE', eventStatus: e.eventStatus });
    if (e.version !== expectedVersion) throw erpStaleVersion('asset change', assetEventView(e));
}

/** The figures again; approving takes exactly what was proposed. */
async function planStored(db: PrismaTx, ctx: RequestContext, e: AssetEventRow): Promise<PlannedEvent> {
    const stored = e.contentJson as unknown as StoredChange;
    await assertNothingUnfinished(db, ctx, e.bookId, e.id);
    const plan = await planChange(db, ctx, await readAssetInTx(db, ctx, e.bookId, e.assetId), stored.change, dateAsDay(e.effectiveOn));
    if (contentHashOf({ change: stored.change, ...plan.content }) !== contentHashOf(stored)) {
        throw new ConflictError('The asset\'s figures moved since this was proposed. Reject it and propose it again.', { reason: 'ERP_ASSET_CHANGE_STALE' });
    }
    return plan;
}

async function moveEvent(db: PrismaTx, ctx: RequestContext, e: AssetEventRow, data: Prisma.FixedAssetEventUncheckedUpdateManyInput, action: string, event: string): Promise<AssetEventRow> {
    const moved = await db.fixedAssetEvent.updateMany({ where: { id: e.id, tenantId: ctx.tenantId, version: e.version, eventStatus: 'PROPOSED' }, data: { ...data, version: e.version + 1 } });
    if (moved.count !== 1) throw erpStaleVersion('asset change', assetEventView(e));
    const row = await readEvent(db, ctx, e.bookId, e.assetId, e.id);
    await logEvent(db, ctx, { action, entityType: 'FixedAssetEvent', entityId: row.id, detailsJson: eventAudit(row, event) });
    return row;
}

/** Write what an approved change leads to: the next revisions, or the end of the asset. */
async function applyChange(db: PrismaTx, ctx: RequestContext, e: AssetEventRow): Promise<void> {
    const content = e.contentJson as unknown as StoredChange;
    const own = { tenantId: ctx.tenantId, assetId: e.assetId, eventId: e.id };
    if (content.shares && content.fromPeriod) {
        const newest = await db.fixedAssetAllocation.aggregate({ where: { tenantId: ctx.tenantId, assetId: e.assetId }, _max: { revision: true } });
        await db.fixedAssetAllocation.create({ data: { ...own, revision: (newest._max.revision ?? 0) + 1, fromPeriod: content.fromPeriod, sharesJson: asJson(content.shares) } });
    }
    if (content.components.length > 0) {
        const newest = await db.fixedAssetSchedule.groupBy({ by: ['componentId'], where: { tenantId: ctx.tenantId, assetId: e.assetId, schedulePurpose: 'BOOK' }, _max: { revision: true } });
        const revisionOf = new Map(newest.map((n) => [n.componentId, n._max.revision ?? 0]));
        await db.fixedAssetSchedule.createMany({
            data: content.components.map((c) => ({
                ...own, componentId: c.componentId, schedulePurpose: 'BOOK', revision: (revisionOf.get(c.componentId) ?? 0) + 1, depreciationMethod: 'STRAIGHT_LINE',
                depreciableMinor: c.depreciableMinor, residualMinor: c.residualMinor, lifeMonths: c.lifeMonths, priorDepreciatedMinor: c.priorMinor, firstPeriod: c.firstPeriod,
            })),
        });
    }
    if (content.disposal) {
        const asset = await readAssetInTx(db, ctx, e.bookId, e.assetId);
        await moveAsset(db, ctx, asset, { assetStatus: 'DISPOSED', disposedOn: e.effectiveOn });
    }
}

/** Approve a proposed change. */
export async function approveErpAssetEvent(ctx: RequestContext, bookId: string, assetId: string, eventId: string, input: { expectedVersion: number }, now = new Date()) {
    await assertErpPerson(ctx, 'accounting_approve', 'FixedAssetEvent', eventId);
    const isMine = (e: AssetEventRow) => e.eventStatus === 'APPROVED' && e.version === input.expectedVersion + 1 && e.decidedByUserId === ctx.userId;
    const ready = await runInTenantContext(ctx, async (db) => {
        await readTaxBook(db, ctx, bookId);
        await lockTaxBook(db, bookId);
        const e = await readEvent(db, ctx, bookId, assetId, eventId);
        if (isMine(e)) return { kind: 'DONE' as const, event: e };
        assertProposed(e, input.expectedVersion);
        if ((await approvedAloneInTx(db, ctx, bookId, e.proposedByUserId)) === null) return { kind: 'SELF' as const };
        const journalId = await journalToFinishInTx(db, ctx.tenantId, bookId, assetEventIds.change(e.id));
        const asset = await readAssetInTx(db, ctx, bookId, assetId);
        return { kind: 'READY' as const, event: e, assetNumber: asset.assetNumber, journalId, postings: journalId ? [] : (await planStored(db, ctx, e)).postings };
    });
    if (ready.kind === 'SELF') return refuseSelfApproval(ctx, 'FixedAssetEvent', eventId);
    if (ready.kind === 'DONE') return { ...assetEventView(ready.event), replayed: true };

    const { event, postings } = ready;
    const ref = `A-${ready.assetNumber}/${event.eventNo}`;
    const recheck = async (db: PrismaTx) => {
        const again = await readEvent(db, ctx, bookId, assetId, eventId);
        assertProposed(again, input.expectedVersion);
        if ((await approvedAloneInTx(db, ctx, bookId, again.proposedByUserId)) === null) return refuseSelfApproval(ctx, 'FixedAssetEvent', eventId);
        await planStored(db, ctx, again);
    };
    const journalId = ready.journalId ?? (postings.length === 0 ? null : await postAssetJournal(ctx, bookId, {
        eventId: assetEventIds.change(event.id), documentType: 'ASSET_CHANGE', sourceId: event.id, effectType: event.eventKind, entryDate: dateAsDay(event.effectiveOn),
        memo: `Fixed asset ${ref}`, documentRef: ref,
    }, postings, recheck));

    return runInTenantContext(ctx, async (db) => {
        await lockTaxBook(db, bookId);
        const current = await readEvent(db, ctx, bookId, assetId, eventId);
        if (isMine(current)) return { ...assetEventView(current), replayed: true };
        assertProposed(current, input.expectedVersion);
        const approvedAlone = await approvedAloneInTx(db, ctx, bookId, current.proposedByUserId);
        if (approvedAlone === null) return refuseSelfApproval(ctx, 'FixedAssetEvent', eventId);
        if (journalId === null) await recheck(db);
        else await journalToFinishInTx(db, ctx.tenantId, bookId, assetEventIds.change(current.id));
        const row = await moveEvent(db, ctx, current, { eventStatus: 'APPROVED', decidedByUserId: ctx.userId, approvedAlone, decidedAt: now, journalId }, 'ERP_ASSET_CHANGE_APPROVED', 'erp_asset_change_approved');
        await applyChange(db, ctx, row);
        return { ...assetEventView(row), replayed: false };
    });
}

/** Refuse a proposed change, or take one's own back. */
export async function closeErpAssetEvent(
    ctx: RequestContext, bookId: string, assetId: string, eventId: string, input: { expectedVersion: number; closedCode: string; as: 'REJECTED' | 'WITHDRAWN' }, now = new Date(),
) {
    await assertErpPerson(ctx, input.as === 'REJECTED' ? 'accounting_approve' : 'accounting_manage', 'FixedAssetEvent', eventId);
    const closedCode = oneOf(input.closedCode, ASSET_CLOSED_CODES, 'closedCode');
    const outcome = await runInTenantContext(ctx, async (db) => {
        await readTaxBook(db, ctx, bookId);
        await lockTaxBook(db, bookId);
        const e = await readEvent(db, ctx, bookId, assetId, eventId);
        if (e.eventStatus === input.as && e.version === input.expectedVersion + 1 && e.decidedByUserId === ctx.userId && e.closedCode === closedCode) return { row: e, replayed: true };
        assertProposed(e, input.expectedVersion);
        if (input.as === 'REJECTED' && (await approvedAloneInTx(db, ctx, bookId, e.proposedByUserId)) === null) return 'SELF' as const;
        await assertNoJournalStands(db, ctx.tenantId, bookId, assetEventIds.change(e.id));
        const rejected = input.as === 'REJECTED';
        const row = await moveEvent(db, ctx, e, { eventStatus: input.as, closedCode, decidedByUserId: ctx.userId, decidedAt: now },
            rejected ? 'ERP_ASSET_CHANGE_REJECTED' : 'ERP_ASSET_CHANGE_WITHDRAWN', rejected ? 'erp_asset_change_rejected' : 'erp_asset_change_withdrawn');
        return { row, replayed: false };
    });
    if (outcome === 'SELF') return refuseSelfApproval(ctx, 'FixedAssetEvent', eventId);
    return { ...assetEventView(outcome.row), replayed: outcome.replayed };
}
