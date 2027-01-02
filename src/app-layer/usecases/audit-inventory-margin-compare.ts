/**
 * A MARGIN BESIDE AN EARLIER YEAR'S (Infleqt Audit 8d; owner decisions 2027-01-01): one client's
 * margin run compared with a margin run of an earlier audit of the same workspace, whole run
 * against whole run, product by product and group by group. The rules are
 * `lib/audit-inventory/margin-compare.ts`'s; this reads the two stored runs and writes nothing.
 *
 *   - The earlier run is of another audit, not set aside, over sales that end before the later's.
 *   - Its amounts are turned into the later run's currency at the fixed rate of the lev and the
 *     euro, and said to be; any other pair of currencies is not compared.
 *   - A product or a group in one year only is named as such, with why, never a change from zero.
 *
 * Read while the audit is read. Audit edition only.
 */
import { NOT_IN_EDITION } from '@/lib/edition/edition';
import { readTenantEdition } from '@/lib/edition/tenant-edition';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { badRequest, ConflictError, forbidden } from '@/lib/errors/types';
import { RESULTS_PAGE } from '@/lib/audit-inventory/runs';
import { MARGIN_SHARP_DEFAULT, type MarginFigure } from '@/lib/audit-inventory/margin';
import { rateBetween } from '@/lib/audit-inventory/valuation';
import { compareGroups, compareRow, productAbsentBecause, type CompareRate, type CompareWhich, type ComparedRow } from '@/lib/audit-inventory/margin-compare';
import { assertCanReadInventory } from '../policies/audit-inventory.policies';
import { AuditInventoryRunRepository, type ComparedListed, type StoredRun } from '../repositories/AuditInventoryRunRepository';
import { marginFiguresOf, marginParametersOf } from '../services/audit-inventory-margin-runs';
import { toRunBasics, type RunBasics } from '../services/audit-inventory-runs';
import type { CompareMarginQuery } from '../schemas/audit-inventory.schemas';
import type { RequestContext } from '../types';
import { readAudit, readRun } from './audit-inventory-runs';

async function assertInEdition(ctx: RequestContext): Promise<void> {
    if ((await readTenantEdition({ tenantId: ctx.tenantId })) !== 'AUDIT') {
        throw forbidden(NOT_IN_EDITION, { reason: NOT_IN_EDITION });
    }
}

/** How many earlier margins are read to choose from. */
export const COMPARE_CHOICES_READ = 100;

export interface MarginCompareChoice {
    id: string;
    number: number;
    audit: { id: string; title: string };
    /** The last day of its sales. */
    day: string;
    currency: string | null;
    madeAt: string;
    /** Null: it can be compared; else why not. */
    why: null | 'CURRENCIES_DIFFER';
}

interface Side {
    run: StoredRun;
    basics: RunBasics;
}

const rateOf = (later: RunBasics, earlier: RunBasics): CompareRate | null => {
    const [to, from] = [later.list.currency, earlier.list.currency];
    if (to === from) return { up: '1', down: '1' };
    return to !== null && from !== null ? rateBetween(from, to) : null;
};

/** The margins this one may be compared with: of the workspace's other audits, over sales that end before its own, the newest first. */
export async function listMarginComparisons(ctx: RequestContext, runId: string): Promise<{ choices: MarginCompareChoice[] }> {
    assertCanReadInventory(ctx);
    await assertInEdition(ctx);
    return runInTenantContext(ctx, async (db) => {
        const run = await readRun(db, ctx, runId, 'MARGIN');
        const others = await AuditInventoryRunRepository.marginsOfOtherAudits(db, ctx, run.auditId, COMPARE_CHOICES_READ);
        const [later, ...basics] = await toRunBasics(db, ctx, [run, ...others]);
        const audits = new Map((await Promise.all([...new Set(others.map(({ auditId }) => auditId))].map((id) => readAudit(db, ctx, id).catch(() => null)))).flatMap((audit) => (audit ? [[audit.id, audit]] : [])));
        return {
            choices: others.flatMap((other, i) => {
                const mine = basics[i]!;
                const audit = audits.get(other.auditId);
                if (!audit || mine.list.day >= later!.list.day) return [];
                return [{ id: other.id, number: other.number, audit: { id: audit.id, title: audit.title }, day: mine.list.day, currency: mine.list.currency, madeAt: mine.madeAt, why: rateOf(later!, mine) === null ? ('CURRENCIES_DIFFER' as const) : null }];
            }),
        };
    });
}

export interface ComparedProduct extends ComparedRow<string> {
    position: number;
    name: string | null;
    group: string | null;
    unit: string | null;
}

export interface MarginCompareView {
    later: { id: string; number: number; day: string; currency: string | null };
    earlier: { id: string; number: number; audit: { id: string; title: string }; day: string; currency: string | null };
    /** The earlier year's amounts turned into the later's currency, at this rate. Null: the same currency. */
    converted: null | { from: string; to: string; up: string; down: string };
    /** What moves a rate enough to be marked: the later run's. */
    sharpPoints: string;
    whole: ComparedRow<null>;
    groups: Array<ComparedRow<string | null>>;
    /** The groups either run adds up beyond those it shows. */
    otherGroups: { later: number; earlier: number };
    counts: { all: number; moved: number; laterOnly: number; earlierOnly: number };
    products: ComparedProduct[];
    nextAfter: string | null;
}

async function readSides(db: PrismaTx, ctx: RequestContext, runId: string, earlierId: string): Promise<{ later: Side; earlier: Side; earlierAudit: { id: string; title: string }; rate: CompareRate }> {
    const laterRun = await readRun(db, ctx, runId, 'MARGIN');
    const earlierRun = await readRun(db, ctx, earlierId, 'MARGIN');
    if (earlierRun.auditId === laterRun.auditId) throw badRequest('A margin is compared with one of an earlier audit.', { reason: 'COMPARE_SAME_AUDIT' });
    if (earlierRun.setAsideAt !== null) throw new ConflictError('That margin is set aside, and a margin set aside is compared with nothing.', { reason: 'COMPARE_SET_ASIDE' });
    const earlierAudit = await readAudit(db, ctx, earlierRun.auditId);
    const [laterBasics, earlierBasics] = await toRunBasics(db, ctx, [laterRun, earlierRun]);
    if (earlierBasics!.list.day >= laterBasics!.list.day) throw badRequest('The sales of the margin compared with must end before these.', { reason: 'COMPARE_NOT_EARLIER' });
    const rate = rateOf(laterBasics!, earlierBasics!);
    if (rate === null) throw new ConflictError('The two files are in different currencies. Only the lev and the euro are compared, at the fixed rate.', { reason: 'CURRENCIES_DIFFER' });
    return { later: { run: laterRun, basics: laterBasics! }, earlier: { run: earlierRun, basics: earlierBasics! }, earlierAudit: { id: earlierAudit.id, title: earlierAudit.title }, rate };
}

const text = (amount: { toFixed(): string } | null) => amount && amount.toFixed();

/** A product of one year as a figure, or null when that year does not list it. */
function figureOf(row: ComparedListed, side: 'later' | 'earlier'): MarginFigure | null {
    const c =
        side === 'later'
            ? { on: row.inLater, revenue: row.laterRevenue, cost: row.laterCost, margin: row.laterMargin, quantity: row.laterQuantity, lines: row.laterLines, revenueLines: row.laterRevenueLines, costedLines: row.laterCostedLines, purchaseCostedLines: row.laterPurchaseCostedLines }
            : { on: row.inEarlier, revenue: row.earlierRevenue, cost: row.earlierCost, margin: row.earlierMargin, quantity: row.earlierQuantity, lines: row.earlierLines, revenueLines: row.earlierRevenueLines, costedLines: row.earlierCostedLines, purchaseCostedLines: row.earlierPurchaseCostedLines };
    if (!c.on) return null;
    return {
        revenue: text(c.revenue) ?? '0',
        cost: text(c.cost) ?? '0',
        margin: text(c.margin),
        quantity: text(c.quantity) ?? '0',
        lines: c.lines ?? 0,
        revenueLines: c.revenueLines ?? 0,
        costedLines: c.costedLines ?? 0,
        purchaseCostedLines: c.purchaseCostedLines ?? 0,
    };
}

/** Two margins side by side: the whole, the groups, and a page of the products. */
export async function compareMarginRuns(ctx: RequestContext, runId: string, query: CompareMarginQuery): Promise<MarginCompareView> {
    assertCanReadInventory(ctx);
    await assertInEdition(ctx);
    return runInTenantContext(ctx, async (db) => {
        const { later, earlier, earlierAudit, rate } = await readSides(db, ctx, runId, query.with);
        const sides = {
            later: { figures: marginFiguresOf(later.run), parameters: marginParametersOf(later.run) },
            earlier: { figures: marginFiguresOf(earlier.run), parameters: marginParametersOf(earlier.run) },
        };
        const sharpPoints = sides.later.parameters.thresholds?.sharpPoints ?? MARGIN_SHARP_DEFAULT;
        const which: CompareWhich = query.which ?? 'ALL';
        const { rows, counts } = await AuditInventoryRunRepository.compareListed(db, ctx, { laterRunId: later.run.id, earlierRunId: earlier.run.id, sharpPoints, which, after: Number(query.after ?? 0), most: RESULTS_PAGE + 1 });
        const page = rows.slice(0, RESULTS_PAGE);
        const why = { later: productAbsentBecause(sides.later.figures, sides.later.parameters), earlier: productAbsentBecause(sides.earlier.figures, sides.earlier.parameters) };
        const converted = rate.up === rate.down ? null : { from: earlier.basics.list.currency!, to: later.basics.list.currency!, ...rate };
        return {
            later: { id: later.run.id, number: later.run.number, day: later.basics.list.day, currency: later.basics.list.currency },
            earlier: { id: earlier.run.id, number: earlier.run.number, audit: earlierAudit, day: earlier.basics.list.day, currency: earlier.basics.list.currency },
            converted,
            sharpPoints,
            whole: compareRow(null, sides.later.figures.all, sides.earlier.figures.all, { later: 'NOT_SOLD', earlier: 'NOT_SOLD' }, sharpPoints, rate),
            groups: compareGroups(sides.later, sides.earlier, sharpPoints, rate),
            otherGroups: { later: sides.later.figures.otherGroups?.groups ?? 0, earlier: sides.earlier.figures.otherGroups?.groups ?? 0 },
            counts,
            products: page.map((row) => ({
                ...compareRow(row.code, figureOf(row, 'later'), figureOf(row, 'earlier'), why, sharpPoints, rate),
                position: row.position,
                name: row.laterName ?? row.earlierName,
                group: row.inLater ? row.laterGroup : row.earlierGroup,
                unit: row.laterUnit ?? row.earlierUnit,
            })),
            nextAfter: rows.length > RESULTS_PAGE ? String(page.at(-1)!.position) : null,
        };
    });
}
