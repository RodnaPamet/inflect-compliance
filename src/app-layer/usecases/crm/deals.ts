/**
 * CRM deals (Inflect Business P04.1): what a seller is trying to win at an
 * account, and the pipeline totals the board and the list both show.
 *
 * A deal is seen exactly where its account is seen (a private account's deals
 * are its owner's alone), and changed by its owner with `crm.deals_manage`, or
 * by a sales manager. It opens in an open stage of a pipeline, with a
 * `CREATED` stage change; every later stage change goes through
 * `moveCrmDeal` (deal-moves.ts). Opening a deal takes an idempotency key: the
 * same key from the same person with the same fields returns the first deal,
 * and anything else under the key is refused.
 *
 * Money is an integer count of the currency's minor units (src/lib/crm/money),
 * returned with its decimal text. Totals are per currency, never converted;
 * the list and the totals are read with ONE where clause
 * (`dealListWhere`), so a total can never count a deal the list would not show.
 */
import { createHash } from 'node:crypto';
import type { CrmDealLostReason, CrmStageKind, Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest, ConflictError, internal, notFound } from '@/lib/errors/types';
import { nameKey } from '@/lib/crm/normalize';
import { formatMinorAsDecimal, normaliseCurrency, parseAmountToMinor } from '@/lib/crm/money';
import {
    assertCrm,
    assertMayWorkDeal,
    isRecordId,
    mayWorkDeal,
    resolveRecordOwner,
    visibleDealWhere,
    visibleRecordWhere,
} from './policy';
import { appendTimeline, pageSize, staleVersion } from './records';
import { ensureDefaultPipelineInTx } from './pipelines';
import { escapeLike } from '@/lib/db/like-text';

/** A deal title's longest form, in characters. */
export const CRM_DEAL_TITLE_MAX = 300;
/** An idempotency key's shape: 8 to 200 letters, digits or `. _ : -`. */
export const CRM_COMMAND_KEY = /^[A-Za-z0-9._:-]{8,200}$/;

export const dealSelect = {
    id: true,
    pipelineId: true,
    stageId: true,
    accountId: true,
    title: true,
    amountMinor: true,
    currency: true,
    expectedCloseDate: true,
    ownerUserId: true,
    lostReason: true,
    closedAt: true,
    stageEnteredAt: true,
    version: true,
    createdByUserId: true,
    createdAt: true,
    updatedAt: true,
    stage: { select: { name: true, kind: true } },
    account: { select: { name: true, visibility: true, ownerUserId: true } },
} as const;

export type CrmDealRow = Prisma.CrmDealGetPayload<{ select: typeof dealSelect }>;

export interface CrmDealView {
    id: string;
    pipelineId: string;
    stageId: string;
    stageName: string;
    stageKind: CrmStageKind;
    accountId: string;
    accountName: string;
    title: string;
    /** Minor units of `currency`. */
    amountMinor: number;
    /** The same value as decimal text in major units, e.g. `"1250.00"`. */
    amount: string;
    currency: string;
    /** `YYYY-MM-DD`, or null. */
    expectedCloseDate: string | null;
    ownerUserId: string | null;
    lostReason: CrmDealLostReason | null;
    closedAt: Date | null;
    stageEnteredAt: Date;
    version: number;
    createdAt: Date;
    updatedAt: Date;
    /** Whether the caller may edit and move it, as the server decides. */
    canWork: boolean;
}

export function toDealView(ctx: RequestContext, row: CrmDealRow): CrmDealView {
    return {
        id: row.id,
        pipelineId: row.pipelineId,
        stageId: row.stageId,
        stageName: row.stage.name,
        stageKind: row.stage.kind,
        accountId: row.accountId,
        accountName: row.account.name,
        title: row.title,
        amountMinor: row.amountMinor,
        amount: formatMinorAsDecimal(row.amountMinor, row.currency),
        currency: row.currency,
        expectedCloseDate: row.expectedCloseDate ? row.expectedCloseDate.toISOString().slice(0, 10) : null,
        ownerUserId: row.ownerUserId,
        lostReason: row.lostReason,
        closedAt: row.closedAt,
        stageEnteredAt: row.stageEnteredAt,
        version: row.version,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
        canWork: mayWorkDeal(ctx, row),
    };
}

/** One deal the caller may see, or not found. */
export async function readVisibleDeal(db: PrismaTx, ctx: RequestContext, dealId: string): Promise<CrmDealRow> {
    if (!isRecordId(dealId)) throw notFound('Deal not found.', { reason: 'CRM_DEAL_NOT_FOUND' });
    const row = await db.crmDeal.findFirst({
        where: { id: dealId, tenantId: ctx.tenantId, ...visibleDealWhere(ctx) },
        select: dealSelect,
    });
    if (!row) throw notFound('Deal not found.', { reason: 'CRM_DEAL_NOT_FOUND' });
    return row;
}

function dealTitle(value: string): { title: string; titleKey: string } {
    const title = (value ?? '').trim().replace(/\s+/g, ' ');
    if (!title) throw badRequest('A deal needs a title.', { reason: 'CRM_DEAL_TITLE_REQUIRED' });
    if (title.length > CRM_DEAL_TITLE_MAX) {
        throw badRequest('The title is too long.', { reason: 'CRM_DEAL_TITLE_TOO_LONG', max: CRM_DEAL_TITLE_MAX });
    }
    return { title, titleKey: nameKey(title) };
}

function dealMoney(amount: string, currencyText: string | null | undefined): { amountMinor: number; currency: string } {
    const currency = normaliseCurrency(currencyText ?? 'EUR');
    if (!currency) throw badRequest('That is not a currency code.', { reason: 'CRM_DEAL_CURRENCY_INVALID' });
    const parsed = parseAmountToMinor(String(amount), currency);
    if (!parsed.ok) {
        throw badRequest('That amount cannot be used for this currency.', {
            reason: `CRM_DEAL_AMOUNT_${parsed.reason}`,
            currency,
        });
    }
    return { amountMinor: parsed.minor, currency };
}

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

function closeDate(value: string | null | undefined): Date | null {
    if (value === null || value === undefined || value === '') return null;
    const d = DATE_ONLY.test(value) ? new Date(`${value}T00:00:00.000Z`) : null;
    if (!d || Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== value) {
        throw badRequest('The expected close date is not a date.', { reason: 'CRM_DEAL_DATE_INVALID' });
    }
    return d;
}

/**
 * The owner of a deal: the caller unless they name another member (a sales
 * manager's act). A deal at a private account belongs to that account's owner.
 */
async function dealOwner(
    db: PrismaTx,
    ctx: RequestContext,
    dealId: string,
    account: { visibility: string; ownerUserId: string | null },
    requested: string | null | undefined,
): Promise<string | null> {
    if (account.visibility === 'PRIVATE') {
        const owner = requested ?? ctx.userId ?? null;
        if (owner !== account.ownerUserId) {
            throw badRequest('A deal at a private account belongs to the account’s owner.', { reason: 'CRM_DEAL_PRIVATE_OWNER' });
        }
        return owner;
    }
    return resolveRecordOwner(db, ctx, 'CrmDeal', dealId, requested, 'TEAM');
}

export interface CreateCrmDealInput {
    accountId: string;
    title: string;
    /** Decimal text in major units of `currency`. */
    amount: string;
    /** ISO 4217. Default EUR. */
    currency?: string | null;
    /** `YYYY-MM-DD`. */
    expectedCloseDate?: string | null;
    /** Absent: the caller. An id: that member (`crm.team_manage`). */
    ownerUserId?: string | null;
    /** Absent: the default pipeline. */
    pipelineId?: string | null;
    /** An open stage of the pipeline. Absent: its first open stage. */
    stageId?: string | null;
    /** The caller's idempotency key for this command. */
    createKey?: string | null;
}

/** A seller opens a deal at an account they may see. */
export async function createCrmDeal(
    ctx: RequestContext,
    input: CreateCrmDealInput,
): Promise<{ deal: CrmDealView; replayed: boolean }> {
    await assertCrm(ctx, 'deals_manage', 'CrmDeal');
    const { title, titleKey } = dealTitle(input.title);
    const money = dealMoney(input.amount, input.currency);
    const expectedCloseDate = closeDate(input.expectedCloseDate);
    const createKey = input.createKey ?? null;
    if (createKey !== null && !CRM_COMMAND_KEY.test(createKey)) {
        throw badRequest('A command key is 8 to 200 letters, digits or . _ : -', { reason: 'CRM_COMMAND_KEY_INVALID' });
    }
    if (!isRecordId(input.accountId)) throw notFound('Account not found.', { reason: 'CRM_ACCOUNT_NOT_FOUND' });
    return runInTenantContext(ctx, async (db) => {
        const account = await db.crmAccount.findFirst({
            where: { id: input.accountId, tenantId: ctx.tenantId, ...visibleRecordWhere(ctx) },
            select: { id: true, visibility: true, ownerUserId: true },
        });
        if (!account) throw notFound('Account not found.', { reason: 'CRM_ACCOUNT_NOT_FOUND' });
        const owner = await dealOwner(db, ctx, '-', account, input.ownerUserId);

        const pipelineId = input.pipelineId ?? (await ensureDefaultPipelineInTx(db, ctx));
        const stages = await db.crmStage.findMany({
            where: { tenantId: ctx.tenantId, pipelineId, kind: 'OPEN', retiredAt: null },
            orderBy: [{ position: 'asc' }, { id: 'asc' }],
            take: 50,
            select: { id: true },
        });
        if (stages.length === 0) throw notFound('Pipeline not found.', { reason: 'CRM_PIPELINE_NOT_FOUND' });
        const stageId = input.stageId ?? stages[0].id;
        if (!stages.some((s) => s.id === stageId)) {
            throw badRequest('A deal opens in an open stage of its pipeline.', { reason: 'CRM_DEAL_STAGE_NOT_OPEN' });
        }

        const fingerprint = createKey ? createFingerprintOf(ctx, input, money, expectedCloseDate) : null;
        const row = {
            tenantId: ctx.tenantId,
            pipelineId,
            stageId,
            accountId: account.id,
            title,
            titleKey,
            amountMinor: money.amountMinor,
            currency: money.currency,
            expectedCloseDate,
            ownerUserId: owner,
            createKey,
            createFingerprint: fingerprint,
            createdByUserId: ctx.userId ?? null,
        };
        let dealId: string;
        if (createKey) {
            // ON CONFLICT DO NOTHING: a concurrent first use of the same key
            // waits for the winner, then inserts nothing and reads its deal.
            const inserted = await db.crmDeal.createMany({ data: [row], skipDuplicates: true });
            const found = await db.crmDeal.findFirst({
                where: { tenantId: ctx.tenantId, createKey },
                select: { id: true, createdByUserId: true, createFingerprint: true },
            });
            if (!found) throw internal('CRM deal missing after its insert');
            if (inserted.count === 0) {
                if (found.createdByUserId !== ctx.userId || found.createFingerprint !== fingerprint) {
                    throw new ConflictError('That key was already used for another deal.', { reason: 'CRM_DEAL_KEY_REUSED' });
                }
                return { deal: toDealView(ctx, await readVisibleDeal(db, ctx, found.id)), replayed: true };
            }
            dealId = found.id;
        } else {
            dealId = (await db.crmDeal.create({ data: row, select: { id: true } })).id;
        }
        await db.crmStageChange.create({
            data: {
                tenantId: ctx.tenantId,
                dealId,
                kind: 'CREATED',
                commandId: `create:${dealId}`,
                toStageId: stageId,
                toPipelineId: pipelineId,
                toVersion: 1,
                actorUserId: ctx.userId ?? null,
            },
        });
        await appendTimeline(db, ctx, {
            kind: 'DEAL_CREATED',
            accountId: account.id,
            data: { dealId, stageId, ownerUserId: owner },
        });
        await logEvent(db, ctx, {
            action: 'CRM_DEAL_CREATED',
            entityType: 'CrmDeal',
            entityId: dealId,
            details: 'Deal created',
            detailsJson: {
                category: 'custom',
                event: 'crm_deal_created',
                accountId: account.id,
                pipelineId,
                stageId,
                currency: money.currency,
                amountMinor: money.amountMinor,
                targetUserId: owner,
                replayKey: createKey ? true : false,
            },
        });
        return { deal: toDealView(ctx, await readVisibleDeal(db, ctx, dealId)), replayed: false };
    });
}

/**
 * The opening command's input, as asked (before defaults are applied), hashed:
 * a repeated key is the same command only with the same input, from the same
 * person. A later edit of the deal does not change it, so a faithful retry
 * still returns the deal.
 */
function createFingerprintOf(
    ctx: RequestContext,
    input: CreateCrmDealInput,
    money: { amountMinor: number; currency: string },
    expectedCloseDate: Date | null,
): string {
    const asked = [
        ctx.userId ?? '',
        input.accountId,
        dealTitle(input.title).title,
        String(money.amountMinor),
        money.currency,
        expectedCloseDate ? expectedCloseDate.toISOString().slice(0, 10) : '',
        input.ownerUserId ?? '',
        input.pipelineId ?? '',
        input.stageId ?? '',
    ];
    return createHash('sha256').update(JSON.stringify(asked)).digest('hex');
}

export interface CrmDealFilters {
    /** Absent: the default pipeline. */
    pipelineId?: string | null;
    stageId?: string | null;
    /** A member's id, or `none` for deals nobody owns. */
    ownerUserId?: string | null;
    accountId?: string | null;
    /** `YYYY-MM-DD`, inclusive. */
    expectedCloseFrom?: string | null;
    expectedCloseTo?: string | null;
    /** open: in an open stage. won, lost: in that outcome. all (default): every deal. */
    outcome?: 'open' | 'won' | 'lost' | 'all' | null;
    /** ISO 4217: only deals in that currency. */
    currency?: string | null;
    /** Words in the deal's title or its account's name, any case, accents folded. */
    q?: string | null;
    /**
     * Closed (won or lost) within these instants, both included: the sales
     * report's period (P11.1). Not a list parameter: the report passes the
     * period it read in its zone.
     */
    closedFrom?: Date | null;
    closedTo?: Date | null;
}

function filterCurrency(value: string | null | undefined): string | null {
    if (value === null || value === undefined || value === '') return null;
    const currency = normaliseCurrency(value);
    if (!currency) throw badRequest('That is not a currency code.', { reason: 'CRM_DEAL_CURRENCY_INVALID' });
    return currency;
}

/**
 * The one where clause the list, the board and the totals share. It always
 * carries the caller's visibility and one pipeline, so a total is a total of
 * exactly the deals the list would show.
 */
/** `pipelineId` null: every pipeline. */
export function dealListWhere(ctx: RequestContext, pipelineId: string | null, f: CrmDealFilters): Prisma.CrmDealWhereInput {
    const and: Prisma.CrmDealWhereInput[] = [visibleDealWhere(ctx)];
    if (f.stageId) and.push({ stageId: f.stageId });
    if (f.ownerUserId === 'none') and.push({ ownerUserId: null });
    else if (f.ownerUserId) and.push({ ownerUserId: f.ownerUserId });
    if (f.accountId) and.push({ accountId: f.accountId });
    const from = closeDate(f.expectedCloseFrom);
    const to = closeDate(f.expectedCloseTo);
    if (from || to) and.push({ expectedCloseDate: { ...(from ? { gte: from } : {}), ...(to ? { lte: to } : {}) } });
    if (f.outcome === 'open') and.push({ stage: { kind: 'OPEN' } });
    if (f.outcome === 'won') and.push({ stage: { kind: 'WON' } });
    if (f.outcome === 'lost') and.push({ stage: { kind: 'LOST' } });
    const currency = filterCurrency(f.currency);
    if (currency) and.push({ currency });
    const q = nameKey(f.q ?? '');
    if (q) and.push({ OR: [{ titleKey: { contains: escapeLike(q) } }, { account: { nameKey: { contains: escapeLike(q) } } }] });
    if (f.closedFrom || f.closedTo) {
        and.push({ closedAt: { not: null, ...(f.closedFrom ? { gte: f.closedFrom } : {}), ...(f.closedTo ? { lte: f.closedTo } : {}) } });
    }
    return { tenantId: ctx.tenantId, ...(pipelineId === null ? {} : { pipelineId }), AND: and };
}

/** The pipeline a read names, or the workspace's default one (made on first use). */
export async function pipelineOf(db: PrismaTx, ctx: RequestContext, pipelineId: string | null | undefined): Promise<string> {
    if (!pipelineId) return ensureDefaultPipelineInTx(db, ctx);
    if (!isRecordId(pipelineId)) throw notFound('Pipeline not found.', { reason: 'CRM_PIPELINE_NOT_FOUND' });
    const found = await db.crmPipeline.findFirst({ where: { id: pipelineId, tenantId: ctx.tenantId }, select: { id: true } });
    if (!found) throw notFound('Pipeline not found.', { reason: 'CRM_PIPELINE_NOT_FOUND' });
    return found.id;
}

/** The deals the caller may see in one pipeline, newest first; with `everyPipeline`, in all of them. */
export async function listCrmDeals(
    ctx: RequestContext,
    input: CrmDealFilters & { limit?: number; cursor?: string | null; everyPipeline?: boolean } = {},
): Promise<{ pipelineId: string; items: CrmDealView[]; nextCursor: string | null }> {
    await assertCrm(ctx, 'view', 'CrmDeal');
    const take = pageSize(input.limit);
    return runInTenantContext(ctx, async (db) => {
        const pipelineId = await pipelineOf(db, ctx, input.pipelineId);
        const rows = await db.crmDeal.findMany({
            where: dealListWhere(ctx, input.everyPipeline ? null : pipelineId, input),
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            take: take + 1,
            ...(input.cursor ? { cursor: { id: input.cursor }, skip: 1 } : {}),
            select: dealSelect,
        });
        const items = rows.slice(0, take).map((r) => toDealView(ctx, r));
        return { pipelineId, items, nextCursor: rows.length > take ? items[items.length - 1].id : null };
    });
}

/**
 * The deals the caller may see at one account, in every pipeline, newest
 * first (the account profile's Deals tab, P04.3). The same visibility as the
 * list: an account the caller cannot see shows no deals.
 */
export async function listCrmAccountDeals(
    ctx: RequestContext,
    accountId: string,
    input: { limit?: number } = {},
): Promise<{ items: CrmDealView[]; truncated: boolean }> {
    await assertCrm(ctx, 'view', 'CrmDeal');
    if (!isRecordId(accountId)) return { items: [], truncated: false };
    const take = pageSize(input.limit);
    return runInTenantContext(ctx, async (db) => {
        const rows = await db.crmDeal.findMany({
            where: { tenantId: ctx.tenantId, accountId, AND: [visibleDealWhere(ctx)] },
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            take: take + 1,
            select: dealSelect,
        });
        return { items: rows.slice(0, take).map((r) => toDealView(ctx, r)), truncated: rows.length > take };
    });
}

export interface CrmStageChangeView {
    id: string;
    kind: string;
    fromStageId: string | null;
    toStageId: string;
    fromPipelineId: string | null;
    toPipelineId: string;
    fromVersion: number | null;
    toVersion: number;
    lostReason: CrmDealLostReason | null;
    moveNote: string | null;
    correctsChangeId: string | null;
    actorUserId: string | null;
    createdAt: Date;
}

export const stageChangeSelect = {
    id: true,
    kind: true,
    fromStageId: true,
    toStageId: true,
    fromPipelineId: true,
    toPipelineId: true,
    fromVersion: true,
    toVersion: true,
    lostReason: true,
    moveNote: true,
    correctsChangeId: true,
    actorUserId: true,
    createdAt: true,
} as const;

/** The most stage changes a deal page reads at once. */
export const CRM_DEAL_HISTORY_MAX = 100;

/** One deal the caller may see, with its stage history newest first. */
export async function getCrmDeal(
    ctx: RequestContext,
    dealId: string,
): Promise<{ deal: CrmDealView; history: CrmStageChangeView[]; historyTruncated: boolean }> {
    await assertCrm(ctx, 'view', 'CrmDeal', dealId);
    return runInTenantContext(ctx, async (db) => {
        const deal = await readVisibleDeal(db, ctx, dealId);
        const history = await db.crmStageChange.findMany({
            where: { tenantId: ctx.tenantId, dealId },
            orderBy: [{ createdAt: 'desc' }, { toVersion: 'desc' }],
            take: CRM_DEAL_HISTORY_MAX + 1,
            select: stageChangeSelect,
        });
        return {
            deal: toDealView(ctx, deal),
            history: history.slice(0, CRM_DEAL_HISTORY_MAX),
            historyTruncated: history.length > CRM_DEAL_HISTORY_MAX,
        };
    });
}

export interface UpdateCrmDealInput {
    expectedVersion: number;
    title?: string;
    /** With `currency` when the currency changes. */
    amount?: string;
    currency?: string;
    expectedCloseDate?: string | null;
    ownerUserId?: string | null;
}

/** The deal's owner or a sales manager edits a deal's fields; its stage moves only by `moveCrmDeal`. */
export async function updateCrmDeal(ctx: RequestContext, dealId: string, input: UpdateCrmDealInput): Promise<CrmDealView> {
    await assertCrm(ctx, 'deals_manage', 'CrmDeal', dealId);
    return runInTenantContext(ctx, async (db) => {
        const deal = await readVisibleDeal(db, ctx, dealId);
        await assertMayWorkDeal(ctx, deal);
        const data: Prisma.CrmDealUpdateManyMutationInput = {};
        const changed: string[] = [];
        if (input.title !== undefined) {
            Object.assign(data, dealTitle(input.title));
            changed.push('title');
        }
        if (input.currency !== undefined && input.amount === undefined) {
            throw badRequest('Give the amount again when the currency changes.', { reason: 'CRM_DEAL_AMOUNT_REQUIRED' });
        }
        if (input.amount !== undefined) {
            Object.assign(data, dealMoney(input.amount, input.currency ?? deal.currency));
            changed.push('amount');
        }
        if (input.expectedCloseDate !== undefined) {
            data.expectedCloseDate = closeDate(input.expectedCloseDate);
            changed.push('expectedCloseDate');
        }
        let newOwner: string | null = deal.ownerUserId;
        // The owner it has already is no choice: they stay, with a seat or without one.
        if (input.ownerUserId !== undefined && input.ownerUserId !== deal.ownerUserId) {
            newOwner =
                input.ownerUserId === null && deal.account.visibility !== 'PRIVATE'
                    ? await clearOwner(ctx, deal.id)
                    : await dealOwner(db, ctx, deal.id, deal.account, input.ownerUserId);
            data.ownerUserId = newOwner;
            changed.push('ownerUserId');
        }
        if (changed.length === 0) return toDealView(ctx, deal);
        const updated = await db.crmDeal.updateMany({
            where: { id: deal.id, tenantId: ctx.tenantId, version: input.expectedVersion },
            data: { ...data, version: { increment: 1 } },
        });
        if (updated.count === 0) throw staleVersion('CrmDeal', deal.version);
        await logEvent(db, ctx, {
            action: 'CRM_DEAL_UPDATED',
            entityType: 'CrmDeal',
            entityId: deal.id,
            details: 'Deal updated',
            detailsJson: {
                category: 'custom',
                event: 'crm_deal_updated',
                changed,
                ...(input.ownerUserId !== undefined ? { fromUserId: deal.ownerUserId, targetUserId: newOwner } : {}),
            },
        });
        return toDealView(ctx, await readVisibleDeal(db, ctx, deal.id));
    });
}

/** Leaving a deal unowned is a sales manager's act. */
async function clearOwner(ctx: RequestContext, dealId: string): Promise<null> {
    await assertCrm(ctx, 'team_manage', 'CrmDeal', dealId);
    return null;
}

export interface CrmMoneyTotal {
    currency: string;
    count: number;
    /** Minor units, as decimal digits: a total may pass what a number holds exactly. */
    sumMinor: string;
    /** Major units, e.g. `"4650.00"`. */
    sum: string;
}

export interface CrmPipelineSummary {
    pipelineId: string;
    /** Every live stage of the pipeline in board order, and any retired stage still counted. */
    stages: Array<{ stageId: string; name: string; kind: CrmStageKind; count: number; totals: CrmMoneyTotal[] }>;
    totals: { all: CrmMoneyTotal[]; open: CrmMoneyTotal[]; won: CrmMoneyTotal[]; lost: CrmMoneyTotal[] };
    /** The time the totals answer for (now, unless an earlier time was asked and nothing changed since), and the latest change among the deals they count. */
    asOf: Date;
    watermark: Date | null;
    /** The filters applied, so a drill-down asks the list for exactly these deals. */
    filters: CrmDealFilters & { pipelineId: string };
}

function addTotal(into: Map<string, { count: number; sum: bigint }>, currency: string, count: number, sum: bigint): void {
    const t = into.get(currency) ?? { count: 0, sum: BigInt(0) };
    t.count += count;
    t.sum += sum;
    into.set(currency, t);
}

function totalsOf(m: Map<string, { count: number; sum: bigint }>): CrmMoneyTotal[] {
    return [...m.entries()]
        .sort(([a], [b]) => (a === 'EUR' ? -1 : b === 'EUR' ? 1 : a.localeCompare(b)))
        .map(([currency, t]) => ({
            currency,
            count: t.count,
            sumMinor: t.sum.toString(),
            sum: formatMinorAsDecimal(t.sum, currency),
        }));
}

/** A report asked for a time a few seconds ahead is the clock's difference, not the future. */
const AS_OF_CLOCK_SKEW_MS = 5_000;

/**
 * The time a report answers for. Absent: now. A time still to come is
 * refused. A time in the past is answered only when no deal the caller may
 * see has changed since, because then the deals as they are now are the deals
 * as they were: a deal's earlier amounts are not kept, so an earlier stage
 * total cannot be rebuilt, and a guess is never shown as history.
 */
async function reportAsOf(db: PrismaTx, ctx: RequestContext, requested: Date | null | undefined): Promise<Date> {
    const now = new Date();
    if (!requested) return now;
    if (Number.isNaN(requested.getTime())) {
        throw badRequest('The report time is not a time.', { reason: 'CRM_REPORT_AS_OF_INVALID' });
    }
    if (requested.getTime() > now.getTime() + AS_OF_CLOCK_SKEW_MS) {
        throw badRequest('A report cannot be asked for a time still to come.', { reason: 'CRM_REPORT_AS_OF_FUTURE' });
    }
    if (requested.getTime() >= now.getTime()) return now;
    const changed = await db.crmDeal.aggregate({
        where: { tenantId: ctx.tenantId, AND: [visibleDealWhere(ctx)] },
        _max: { updatedAt: true },
    });
    const watermark = changed._max.updatedAt;
    if (watermark && watermark.getTime() > requested.getTime()) {
        throw new ConflictError('Deals changed after that time and their earlier amounts are not kept. Ask for the report as of now.', {
            reason: 'CRM_REPORT_HISTORY_UNAVAILABLE',
            watermark: watermark.toISOString(),
        });
    }
    return requested;
}

/**
 * Count and sum per stage and per currency, from the same where clause as the
 * list. EUR first; no currency is converted into another.
 */
export async function summarizeCrmPipeline(
    ctx: RequestContext,
    input: CrmDealFilters & { asOf?: Date | null } = {},
): Promise<CrmPipelineSummary> {
    await assertCrm(ctx, 'view', 'CrmDeal');
    const { asOf: requestedAsOf, ...filters } = input;
    return runInTenantContext(ctx, async (db) => {
        const pipelineId = await pipelineOf(db, ctx, filters.pipelineId);
        const where = dealListWhere(ctx, pipelineId, filters);
        const asOf = await reportAsOf(db, ctx, requestedAsOf);
        const groups = await db.crmDeal.groupBy({
            by: ['stageId', 'currency'],
            where,
            _count: { _all: true },
            _sum: { amountMinor: true },
        });
        const latest = await db.crmDeal.aggregate({ where, _max: { updatedAt: true } });
        const stages = await db.crmStage.findMany({
            where: { tenantId: ctx.tenantId, pipelineId },
            take: 200,
            select: { id: true, name: true, kind: true, position: true, retiredAt: true },
        });
        const kindOf = new Map(stages.map((s) => [s.id, s.kind]));
        const perStage = new Map<string, Map<string, { count: number; sum: bigint }>>();
        const all = new Map<string, { count: number; sum: bigint }>();
        const byKind: Record<CrmStageKind, Map<string, { count: number; sum: bigint }>> = {
            OPEN: new Map(),
            WON: new Map(),
            LOST: new Map(),
        };
        for (const g of groups) {
            const count = g._count._all;
            const sum = BigInt(g._sum.amountMinor ?? 0);
            const stageTotals = perStage.get(g.stageId) ?? new Map();
            addTotal(stageTotals, g.currency, count, sum);
            perStage.set(g.stageId, stageTotals);
            addTotal(all, g.currency, count, sum);
            const kind = kindOf.get(g.stageId);
            if (kind) addTotal(byKind[kind], g.currency, count, sum);
        }
        const rank = (k: CrmStageKind) => (k === 'OPEN' ? 0 : k === 'WON' ? 1 : 2);
        const shown = stages
            .filter((s) => s.retiredAt === null || perStage.has(s.id))
            .sort((a, b) => rank(a.kind) - rank(b.kind) || (a.position ?? 0) - (b.position ?? 0) || a.id.localeCompare(b.id));
        return {
            pipelineId,
            stages: shown.map((s) => {
                const t = perStage.get(s.id) ?? new Map();
                const totals = totalsOf(t);
                return { stageId: s.id, name: s.name, kind: s.kind, count: totals.reduce((n, x) => n + x.count, 0), totals };
            }),
            totals: { all: totalsOf(all), open: totalsOf(byKind.OPEN), won: totalsOf(byKind.WON), lost: totalsOf(byKind.LOST) },
            asOf,
            watermark: latest._max.updatedAt ?? null,
            filters: { ...filters, pipelineId },
        };
    });
}
