/**
 * THE INVENTORY REGISTER OF AN AUDIT (Infleqt Audit 7a): the items of one of the
 * client's stock lists, and what the audit's data is enough for. Reads only.
 * What the auditor records beside it is `usecases/audit-inventory-ledger.ts`'s.
 *
 *   - One stock list at a time; the auditor picks it. Nothing about an item is
 *     stored: it is what the client's file says, as Phase 6 added it up.
 *   - The number of items and of what each filter finds are asked for apart:
 *     they read the whole list, a page does not.
 *   - A list too long to be searched by name while a person types says so
 *     (`namesLeftOut`), and is searched when they ask.
 *
 * Audit edition only (roadmap rule 3).
 */
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { isAuditReadOnly } from '@/lib/audit-lifecycle';
import { ConflictError, forbidden, notFound } from '@/lib/errors/types';
import { failureCode } from '@/lib/errors/failure-code';
import { NOT_IN_EDITION } from '@/lib/edition/edition';
import { readTenantEdition } from '@/lib/edition/tenant-edition';
import { DATASET_KIND_SPECS, fromMillionths, toMillionths, type DatasetColumn } from '@/lib/audit-datasets/kinds';
import { inventoryReadiness, whyNoItems, type NotEnough, type Readiness, type StockListFacts } from '@/lib/audit-datasets/column-uses';
import type { RequestReopened } from '@/lib/audit-datasets/request-reopened';
import { fileKeyOf } from '@/lib/audit-inventory/draw';
import {
    REGISTER_BY_VALUE_MAX,
    REGISTER_GROUPS_SHOWN,
    REGISTER_ITEM_LINES,
    REGISTER_NAMES_WHILE_TYPING_MAX,
    REGISTER_PAGE,
    REGISTER_READ_TIMEOUT_MS,
    lookAlikeSearch,
    readGroupChoice,
    readSearch,
    toRegisterItem,
    type RegisterItem,
    type RegisterLook,
    type RegisterSearch,
} from '@/lib/audit-inventory/register';
import type { DecisionCode, LineResult } from '@/lib/audit-inventory/results';
import type { RunDecisionCode } from '@/lib/audit-inventory/runs';
import { VALUATION_FOUND, VALUATION_OUTCOMES, signsFor, testedOf, type PurchaseWhyNot, type SellingWhyNot, type TestedOf, type ValuationOutcome, type ValuationSign } from '@/lib/audit-inventory/valuation';
import { mayImportDatasets } from '../policies/audit-dataset.policies';
import { assertCanReadInventory, mayRecordInventory } from '../policies/audit-inventory.policies';
import { AuditInventoryCountRepository } from '../repositories/AuditInventoryCountRepository';
import { AuditInventoryJudgementRepository, type SignOffMark } from '../repositories/AuditInventoryJudgementRepository';
import { AuditInventoryReadRepository, type DatasetForInventory, type ItemElsewhere } from '../repositories/AuditInventoryReadRepository';
import { AuditInventoryRunRepository, type StoredRun } from '../repositories/AuditInventoryRunRepository';
import type { InventoryItemsQuery } from '../schemas/audit-inventory.schemas';
import { readRequestsReopened, withoutDataset } from '../services/audit-dataset-request-reopened';
import { judgeStoredLines } from '../services/audit-inventory-count-results';
import { factsOf } from '../services/audit-inventory-facts';
import { differenceOf, figuresOf, foundOf, notTestedOf, parametersOf, runsStandOn, type FoundOutcome } from '../services/audit-inventory-runs';
import { signOffStanding, standingOn, type SignOffStanding } from '../services/audit-inventory-sign-off';
import type { RequestContext } from '../types';

async function assertInEdition(ctx: RequestContext): Promise<void> {
    if ((await readTenantEdition({ tenantId: ctx.tenantId })) !== 'AUDIT') {
        throw forbidden(NOT_IN_EDITION, { reason: NOT_IN_EDITION });
    }
}

/** Refuses whoever may not open the inventory pages, and every workspace outside the audit edition. */
export async function assertInventoryAccess(ctx: RequestContext): Promise<void> {
    assertCanReadInventory(ctx);
    await assertInEdition(ctx);
}

/** One of the audit's stock lists. */
export interface StockListView {
    id: string;
    label: string;
    /** The day it shows. */
    day: string;
    currency: string | null;
    /** The value of the whole list, decimal text. Null: no line has a value. */
    total: string | null;
    lines: number;
    linesWithoutValue: number;
    /** Null: its items can be read. */
    why: NotEnough | null;
    /** The same data imported again has the same one. */
    contentHash: string | null;
    /** The client's file and the sheet of it, as `ofOneList` compares them. */
    fileKey: string;
    importedAt: string;
    /** Its rows were removed after the audit was completed. */
    rowsRemoved: null | {
        at: string;
        /** The client's file, to import again; null once it is no longer stored. */
        file: { itemId: string } | null;
        /** The dataset that holds the same rows now. */
        againId: string | null;
    };
    /** The client's request was reopened after this import, and it is not settled that this is still the file. */
    requestReopened: RequestReopened | null;
    readiness: Readiness[];
    /** What the newest valuation of these rows found, those set aside left out. Null: there is none. */
    valuation: ListValuationView | null;
}

/** Over every item it judged, in the currency of the list. */
export interface ListValuationView {
    id: string;
    number: number;
    /** Not of every product group. */
    someGroups: boolean;
    /** How much each comparison could look at. */
    tested: TestedOf;
    found: Record<FoundOutcome, { items: number; amount: string }>;
    notTested: { items: number; value: string; unknown: number };
    conclusion: 'none' | 'outOfDate' | 'notReviewed' | 'reviewed';
}

/** What was not set aside, and how far its conclusions are. */
export interface ToConcludeView {
    all: number;
    withoutConclusion: number;
    /** Of the rest: given before the last change. */
    conclusionOutOfDate: number;
    /** Of the rest again: no other person has reviewed it. */
    notReviewed: number;
}

export interface InventoryReadinessView {
    audit: { id: string; title: string; status: string };
    /** Completed or cancelled: everything is read and nothing is added. */
    closed: boolean;
    /** Newest first. */
    lists: StockListView[];
    /** With no list to work from. */
    withoutList: Readiness[];
    /** The test counts, also when the audit is completed. */
    counts: ToConcludeView;
    /** The valuations, the same way. */
    valuations: ToConcludeView;
    can: {
        /** Record the balance in the accounts. */
        record: boolean;
        /** Import a client's file into this audit. */
        import: boolean;
        /** Ask the client for a file. */
        request: boolean;
    };
}

function toConclude(standings: ReadonlyArray<SignOffStanding<SignOffMark>>): ToConcludeView {
    const given = standings.filter(({ conclusion }) => conclusion !== null);
    const standing = given.filter(({ outOfDate }) => !outOfDate);
    return { all: standings.length, withoutConclusion: standings.length - given.length, conclusionOutOfDate: given.length - standing.length, notReviewed: standing.filter(({ review }) => review === null).length };
}

async function countsToConclude(db: PrismaTx, ctx: RequestContext, auditId: string): Promise<ToConcludeView> {
    const ids = (await AuditInventoryCountRepository.listForAudit(db, ctx, auditId)).filter(({ setAsideAt }) => setAsideAt === null).map(({ id }) => id);
    const standsOn = await standingOn(db, ctx, ids);
    const signOffs = Map.groupBy(await AuditInventoryJudgementRepository.signOffMarks(db, ctx, ids), ({ countId }) => countId!);
    return toConclude(ids.map((id) => signOffStanding(signOffs.get(id) ?? [], standsOn.get(id)!)));
}

/** Those that were not set aside, the newest first. */
const valuationsOf = async (db: PrismaTx, ctx: RequestContext, auditId: string): Promise<StoredRun[]> =>
    (await AuditInventoryRunRepository.listForAudit(db, ctx, auditId, 'VALUATION')).filter(({ setAsideAt }) => setAsideAt === null);

function toListValuation(run: StoredRun, { conclusion, outOfDate, review }: SignOffStanding<SignOffMark>): ListValuationView {
    const figures = figuresOf(run);
    return {
        id: run.id,
        number: run.number,
        someGroups: parametersOf(run).groups !== null,
        tested: testedOf(figures),
        found: Object.fromEntries(VALUATION_FOUND.map((outcome) => [outcome, foundOf(figures, outcome)])) as ListValuationView['found'],
        notTested: notTestedOf(figures),
        conclusion: conclusion === null ? 'none' : outOfDate ? 'outOfDate' : review === null ? 'notReviewed' : 'reviewed',
    };
}

/** How far the conclusion about each of them is. */
async function standingsOf(db: PrismaTx, ctx: RequestContext, runs: readonly StoredRun[]): Promise<Map<string, SignOffStanding<SignOffMark>>> {
    const standsOn = await runsStandOn(db, ctx, runs);
    const signOffs = Map.groupBy(await AuditInventoryJudgementRepository.signOffMarksOfRuns(db, ctx, runs.map(({ id }) => id)), ({ runId }) => runId!);
    return new Map(runs.map(({ id }) => [id, signOffStanding(signOffs.get(id) ?? [], standsOn.get(id)!)]));
}

export async function getInventoryReadiness(ctx: RequestContext, query: { auditId: string }): Promise<InventoryReadinessView> {
    assertCanReadInventory(ctx);
    await assertInEdition(ctx);
    return runInTenantContext(ctx, async (db) => {
        const audit = await db.audit.findFirst({ where: { id: query.auditId, tenantId: ctx.tenantId, deletedAt: null }, select: { id: true, title: true, status: true } });
        if (!audit) throw notFound('Audit not found');
        const datasets = await AuditInventoryReadRepository.listForAudit(db, ctx, audit.id);
        const facts = datasets.flatMap((dataset) => factsOf(dataset) ?? []);
        const lists = datasets.filter(({ datasetKind, status }) => datasetKind === 'STOCK_LIST' && status === 'COMPLETE');
        const valued = await AuditInventoryReadRepository.listsWithValue(db, ctx, lists.map(({ id }) => id));
        const open = !isAuditReadOnly(audit.status);
        const reopened = await readRequestsReopened(db, ctx, lists.map(({ id }) => id));
        const valuations = await valuationsOf(db, ctx, audit.id);
        const standings = await standingsOf(db, ctx, valuations);
        return {
            audit,
            closed: !open,
            lists: lists.map((list) => {
                const its: StockListFacts = { ...factsOf(list)!, hasValue: valued.has(list.id) };
                const judged = valuations.find(({ stockDatasetHash, currency }) => stockDatasetHash === list.contentHash && currency === list.currency);
                return {
                    id: list.id,
                    label: list.label,
                    day: its.periodEnd,
                    currency: list.currency,
                    total: list.valueTotal && list.valueTotal.toFixed(),
                    lines: list.rowsTotal,
                    linesWithoutValue: list.valueMissingRows,
                    why: whyNoItems(its),
                    contentHash: list.contentHash,
                    fileKey: fileKeyOf(list),
                    importedAt: list.createdAt.toISOString(),
                    rowsRemoved: list.linesRemovedAt && {
                        at: list.linesRemovedAt.toISOString(),
                        file: list.sourceItem.fileRecordId === null ? null : { itemId: list.sourceItemId },
                        againId: lists.find((other) => other.linesRemovedAt === null && other.contentHash === list.contentHash)?.id ?? null,
                    },
                    requestReopened: withoutDataset(reopened.get(list.id)),
                    readiness: inventoryReadiness(its, facts),
                    valuation: judged ? toListValuation(judged, standings.get(judged.id)!) : null,
                };
            }),
            withoutList: inventoryReadiness(null, facts),
            counts: await countsToConclude(db, ctx, audit.id),
            valuations: toConclude([...standings.values()]),
            can: { record: open && mayRecordInventory(ctx), import: open && mayImportDatasets(ctx), request: open && mayRecordInventory(ctx) },
        };
    });
}

/** A stock list whose items may be read now, or a refusal that names why not. */
async function readableList(db: PrismaTx, ctx: RequestContext, datasetId: string): Promise<DatasetForInventory> {
    const dataset = await AuditInventoryReadRepository.get(db, ctx, datasetId);
    const facts = dataset && factsOf(dataset);
    if (!dataset || !facts || dataset.status === 'DELETED') throw notFound('Stock list not found');
    // Each sentence stands at its throw, where the error dictionary looks for it.
    const why = whyNoItems(facts);
    switch (why) {
        case null:
            return dataset;
        case 'NOT_A_STOCK_LIST':
            throw new ConflictError('This is not a stock list, so it has no items to show.', { reason: why });
        case 'DATASET_NOT_COMPLETE':
            throw new ConflictError('This stock list was not imported completely, so its items cannot be read.', { reason: why });
        case 'DATASET_SUMMARY_FAILED':
            throw new ConflictError('This stock list could not be added up, so its items cannot be read. A partner or a manager can have it added up again.', { reason: why });
        default:
            throw new ConflictError('This stock list is still being added up. Its items can be read when that is done.', { reason: why });
    }
}

/** The database stopped a statement that took too long. */
const STOPPED = '57014';

/** Read the register, within a time that a page can wait for. */
async function readRegister<T>(ctx: RequestContext, read: (db: PrismaTx) => Promise<T>): Promise<T> {
    try {
        return await runInTenantContext(
            ctx,
            async (db) => {
                await AuditInventoryReadRepository.prepare(db, REGISTER_READ_TIMEOUT_MS);
                return read(db);
            },
            { timeout: REGISTER_READ_TIMEOUT_MS * 2 },
        );
    } catch (err) {
        if (failureCode(err) !== STOPPED) throw err;
        throw new ConflictError('This took too long. Search for the beginning of a code, or choose a product group.', { reason: 'SEARCH_TOO_SLOW' });
    }
}

/** What the audit's test counts found of an item, those set aside left out; the first that is so of any of its lines. */
export type ItemTested = 'DIFFERENCE' | 'EXPLAINED' | 'TO_COUNT' | 'NOT_COMPARED' | 'NO_DIFFERENCE';

const isSome = (amount: string | null) => amount !== null && amount !== '0';
/** Null: it is in no test count. `DIFFERENCE`: some of it is left as an error; `EXPLAINED`: there is one, and nothing of it is. */
const testedAs = (results: readonly LineResult[]): ItemTested | null =>
    results.length === 0 ? null
        : results.some(({ error }) => isSome(error)) ? 'DIFFERENCE'
          : results.some(({ state }) => state === 'TO_COUNT') ? 'TO_COUNT'
            : results.some(({ difference }) => difference === null) ? 'NOT_COMPARED'
              : results.some(({ difference }) => isSome(difference)) ? 'EXPLAINED'
                : 'NO_DIFFERENCE';

export interface InventoryItemsView {
    items: Array<RegisterItem & { tested: ItemTested | null }>;
    /** What `after` is for the next page; null at the end. */
    nextAfter: string | null;
    /** By value: there are more, and they are not read by counting from the top. */
    narrow: boolean;
    /** The names of this list were not searched, because it is long. */
    namesLeftOut: boolean;
    /** Nothing was found as it was typed; these codes begin with the same letters of the other alphabet. */
    lookAlikes: boolean;
}

export async function listInventoryItems(ctx: RequestContext, query: InventoryItemsQuery): Promise<InventoryItemsView> {
    assertCanReadInventory(ctx);
    await assertInEdition(ctx);
    const typed = readSearch(query.q);
    return readRegister(ctx, async (db) => {
        const list = await readableList(db, ctx, query.datasetId);
        const namesLeftOut = typed !== null && typed.name !== null && query.names === undefined && list.rowsTotal > REGISTER_NAMES_WHILE_TYPING_MAX;
        const byCode = query.order === 'code';
        const skip = byCode ? 0 : Number(query.after ?? 0);
        const take = byCode ? REGISTER_PAGE : Math.min(REGISTER_PAGE, Math.max(0, REGISTER_BY_VALUE_MAX - skip));
        const ask = (search: RegisterSearch | null) =>
            AuditInventoryReadRepository.items(db, ctx, {
                datasetId: list.id,
                search,
                group: query.group === undefined ? undefined : readGroupChoice(query.group),
                look: query.look,
                order: query.order,
                afterCode: byCode ? (query.after ?? null) : null,
                skip,
                take: take + 1,
            });
        const asTyped = await ask(typed && namesLeftOut ? { ...typed, name: null } : typed);
        // A Latin A for a Cyrillic А. A page after the first is asked for only where this one found something, so each decides the same.
        const others = asTyped.length === 0 ? lookAlikeSearch(query.q) : null;
        const found = others === null ? asTyped : await ask(others);
        const page = found.slice(0, take);
        const more = found.length > page.length;
        const tested = await testsOf(db, ctx, list.auditId, page.map(({ itemCode }) => itemCode));
        const narrow = more && !byCode && skip + page.length >= REGISTER_BY_VALUE_MAX;
        return {
            items: page.map((item) => ({ ...toRegisterItem(item), tested: testedAs(tested.get(item.itemCode) ?? []) })),
            nextAfter: !more || narrow ? null : byCode ? page[page.length - 1]!.itemCode : String(skip + page.length),
            narrow,
            namesLeftOut,
            lookAlikes: others !== null && page.length > 0,
        };
    });
}

/** Of each of these codes, what its lines say in the counts that stand. A line somebody withdrew says nothing. */
async function testsOf(db: PrismaTx, ctx: RequestContext, auditId: string, codes: readonly string[]): Promise<Map<string, LineResult[]>> {
    const counts = (await AuditInventoryCountRepository.listForAudit(db, ctx, auditId)).filter(({ setAsideAt }) => setAsideAt === null);
    const judged = await judgeStoredLines(db, ctx, counts, await AuditInventoryCountRepository.linesOfItems(db, ctx, counts.map(({ id }) => id), codes));
    const byCode = Map.groupBy(judged.filter(({ result }) => result.state !== 'WITHDRAWN'), ({ line }) => line.itemCode!);
    return new Map([...byCode].map(([code, its]) => [code, its.map(({ result }) => result)]));
}

export interface InventoryFacetsView {
    items: number;
    looks: Record<RegisterLook, number>;
    /** The largest first. Null is what has no group. */
    groups: Array<{ name: string | null; items: number }>;
    /** There are more groups than these. */
    cut: boolean;
}

/** How many items there are and what each filter finds: a pass over the whole list, so a page asks for it apart. */
export async function getInventoryFacets(ctx: RequestContext, query: { datasetId: string }): Promise<InventoryFacetsView> {
    assertCanReadInventory(ctx);
    await assertInEdition(ctx);
    return readRegister(ctx, async (db) => {
        const list = await readableList(db, ctx, query.datasetId);
        return AuditInventoryReadRepository.facets(db, ctx, list.id, REGISTER_GROUPS_SHOWN);
    });
}

export interface InventoryItemView {
    item: RegisterItem & {
        /** By the list itself, where its file has that column, and whether every line of the item gives one. */
        lastMovementOn: { day: string; whole: boolean } | null;
        severalNames: boolean;
        severalGroups: boolean;
    };
    currency: string | null;
    /** The item's rows in the client's file; `removed` when they are no longer kept. */
    rows: { columns: DatasetColumn[]; lines: Array<{ lineNo: number; values: (string | null)[] }>; more: boolean; removed: boolean };
    /** What the audit's other data says of this code. */
    elsewhere: ItemElsewhere[];
    /** The audit's test counts that have a line of this code, the newest first. */
    counts: Array<{
        id: string;
        number: number;
        label: string;
        setAside: boolean;
        /** Of the list the count was drawn from, which can be another one of this audit. */
        currency: string | null;
        /** By place. */
        lines: Array<{ place: string; unit: string | null; bookQuantity: string | null } & Pick<LineResult, 'state' | 'counted' | 'why' | 'difference' | 'differenceValue' | 'error'> & { /** The code of the one that stands. */ decision: DecisionCode | null }>;
    }>;
    /** The audit's valuations that list it, the newest first. */
    valuations: ItemValuationView[];
}

export interface ItemValuationView {
    id: string;
    number: number;
    setAside: boolean;
    /** Of the list it judged, which can be another one of this audit. */
    currency: string | null;
    otherList: boolean;
    rows: Array<{
        outcome: ValuationOutcome;
        rank: number;
        /** The difference it is about, with its sign, and what is left of it as an error. Null: it was not tested. */
        about: string | null;
        left: string | null;
        whyNot: SellingWhyNot | PurchaseWhyNot | null;
        signs: ValuationSign[];
        decision: RunDecisionCode | null;
    }>;
}

async function valuationsOfItem(db: PrismaTx, ctx: RequestContext, list: DatasetForInventory, code: string): Promise<ItemValuationView[]> {
    const runs = await AuditInventoryRunRepository.listForAudit(db, ctx, list.auditId, 'VALUATION');
    const listed = Map.groupBy(await AuditInventoryRunRepository.resultsOfItem(db, ctx, runs.map(({ id }) => id), code, VALUATION_OUTCOMES.length), ({ runId }) => runId);
    return runs.flatMap((run) => {
        const rows = listed.get(run.id);
        if (!rows) return [];
        return [
            {
                id: run.id,
                number: run.number,
                setAside: run.setAsideAt !== null,
                currency: run.currency,
                otherList: run.stockDatasetHash !== list.contentHash,
                rows: rows.map((row) => {
                    const about = differenceOf(row);
                    const last = row.decisions[0];
                    return {
                        outcome: row.outcome as ValuationOutcome,
                        rank: row.rank,
                        about,
                        left: about && fromMillionths(toMillionths(about) - toMillionths(last ? last.explained.toFixed() : '0')),
                        whyNot: (row.outcome === 'NOT_TESTED' ? (row.sellingWhyNot ?? row.purchaseWhyNot) : row.outcome === 'NOT_COMPARED_WITH_PURCHASE' ? row.purchaseWhyNot : null) as SellingWhyNot | PurchaseWhyNot | null,
                        signs: signsFor(row.outcome as ValuationOutcome, row.signs as ValuationSign[]),
                        decision: last ? (last.decisionCode as RunDecisionCode) : null,
                    };
                }),
            },
        ];
    });
}

async function countsOfItem(db: PrismaTx, ctx: RequestContext, auditId: string, code: string): Promise<InventoryItemView['counts']> {
    const counts = await AuditInventoryCountRepository.listForAudit(db, ctx, auditId);
    const judged = Map.groupBy(await judgeStoredLines(db, ctx, counts, await AuditInventoryCountRepository.linesOfItems(db, ctx, counts.map(({ id }) => id), [code])), ({ line }) => line.countId);
    return counts.flatMap(({ id, number, label, setAsideAt, currency }) => {
        const lines = judged.get(id)?.map(({ line: { place, unit, bookQuantity }, decided, result: { state, counted, why, difference, differenceValue, error, decision } }) => ({ place, unit, bookQuantity: bookQuantity && bookQuantity.toFixed(), state, counted, why, difference, differenceValue, error, decision: decision === 'STANDS' ? decided : null }));
        return lines ? [{ id, number, label, setAside: setAsideAt !== null, currency, lines }] : [];
    });
}

export async function getInventoryItem(ctx: RequestContext, query: { datasetId: string; code: string }): Promise<InventoryItemView> {
    assertCanReadInventory(ctx);
    await assertInEdition(ctx);
    return runInTenantContext(ctx, async (db) => {
        const list = await readableList(db, ctx, query.datasetId);
        const stored = await AuditInventoryReadRepository.item(db, ctx, list.id, query.code);
        if (!stored) throw notFound('Item not found');
        const removed = list.linesRemovedAt !== null;
        const lines = removed ? [] : await AuditInventoryReadRepository.itemLines(db, ctx, list.id, query.code, REGISTER_ITEM_LINES + 1);
        // A column the file did not have is left out, so its blanks are not taken for empty cells.
        const columns = DATASET_KIND_SPECS.STOCK_LIST.columns;
        const shown = columns.flatMap((column, i) => (list.presentColumns.includes(column) ? [i] : []));
        return {
            item: {
                ...toRegisterItem(stored),
                lastMovementOn: stored.lastMovementOn === null ? null : { day: stored.lastMovementOn, whole: stored.lastMovementRows === stored.rowCount },
                severalNames: stored.nameVariants > 1,
                severalGroups: stored.groupVariants > 1,
            },
            currency: list.currency,
            rows: {
                columns: shown.map((i) => columns[i]!),
                lines: lines.slice(0, REGISTER_ITEM_LINES).map(({ lineNo, values }) => ({ lineNo, values: shown.map((i) => values[i] ?? null) })),
                more: lines.length > REGISTER_ITEM_LINES,
                removed,
            },
            elsewhere: await AuditInventoryReadRepository.itemElsewhere(db, ctx, list.auditId, list.id, query.code),
            counts: await countsOfItem(db, ctx, list.auditId, query.code),
            valuations: await valuationsOfItem(db, ctx, list, query.code),
        };
    });
}
