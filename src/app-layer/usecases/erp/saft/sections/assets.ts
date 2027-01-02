/**
 * Fixed assets and what happened to them in a year (Inflect Business P19),
 * read from the register P18 keeps. Every figure is the register's own at the
 * two ends of the year; nothing is depreciated again here. Tax alone has no
 * charge for the month an asset leaves (чл. 60, ал. 2 ЗКПО), so that month's is
 * taken out.
 */
import type { PrismaTx } from '@/lib/db-context';
import type { EventContent } from '@/lib/erp/assets/events';
import { taxPlanAfterDisposal } from '@/lib/erp/assets/tax-ruleset';
import { annualRateIn, scheduleIn } from '@/lib/erp/assets/depreciation';
import { assetWrittenOff, componentWrittenOff, heldOn, openingWrittenOff, type AssetFacts, type ComponentFacts } from '@/lib/erp/assets/register';
import { dateAsDay, dayAsDate } from '@/lib/erp/books';
import { SAFT_ASSET_MOVEMENTS } from '@/lib/erp/saft/codes';
import type { SaftAddress } from '@/lib/erp/saft/profile-rules';
import type { SaftAsset, SaftAssetMovement, SaftAssetTaxValuation, SaftAssetValuation } from '@/lib/erp/saft/records';
import { requireRegisterInTx } from '../../assets/register';
import { nraAccountOf, type SaftCompany } from '../company';
import { newestSaftMappingsInTx } from '../mappings';
import { loadSaftParties } from './parties';

export const ASSET_PAGE = 100;
/** Events and batches of one page of assets in one year. */
const ROWS_MAX = 5_000;
const NO_TAX_PLAN = '0';

const TEXTS = {
    ACQUISITION: 'Придобиване', DEPRECIATION: 'Начислена амортизация', IMPAIRMENT: 'Обезценка', SALE: 'Продажба', SCRAP: 'Отписване',
} as const;

/** The company itself, which stands for a supplier nobody recorded. */
export interface OwnParty { readonly id: string; readonly name: string; readonly address: SaftAddress }

export interface AssetEntry {
    readonly subject: string;
    /** One record, and one more for each further tax rate among its components. */
    readonly records: readonly SaftAsset[];
    readonly movements: readonly SaftAssetMovement[];
    /** What the register says stands on each account at the end of the year, debit positive. */
    readonly balances: ReadonlyArray<{ readonly account: string; readonly minor: number }>;
}

const sum = (values: readonly number[]) => values.reduce((a, b) => a + b, 0);
const monthOf = (day: string) => Number(day.slice(5, 7));
export const assetCode = (n: number): string => `FA-${String(n).padStart(4, '0')}`;

const detailSelect = {
    id: true, assetNumber: true, label: true, sourceKind: true, sourceBillId: true, sourceJournalId: true, capitalizationJournalId: true, acquiredOn: true,
    assetClass: { select: { code: true } },
} as const;

type Detail = {
    id: string; assetNumber: number; label: string; sourceKind: string; sourceBillId: string | null; sourceJournalId: string | null; capitalizationJournalId: string | null;
    acquiredOn: Date; assetClass: { code: string };
};

/** A component's figures at both ends of the year. */
interface Pair { readonly was: ComponentFacts | null; readonly now: ComponentFacts }

interface AssetYear {
    readonly facts: AssetFacts;
    readonly heldBefore: boolean;
    readonly heldAfter: boolean;
    readonly opening: boolean;
    readonly leftOn: string | null;
    readonly pairs: readonly Pair[];
}

function yearOf(c: SaftCompany, facts: AssetFacts, before: AssetFacts | undefined, sourceKind: string): AssetYear {
    const dayBefore = `${c.year - 1}-12-31`;
    const stoodBefore = before !== undefined && heldOn(before, dayBefore);
    // Carried in from earlier books during the year: it was the company's before, so the year did not add it.
    const opening = !stoodBefore && sourceKind === 'OPENING';
    const were = new Map((before?.components ?? []).map((x) => [x.id, x]));
    return {
        facts, heldBefore: stoodBefore || opening, opening, heldAfter: heldOn(facts, c.endsOn),
        leftOn: facts.disposedOn !== null && facts.disposedOn >= c.startsOn && facts.disposedOn <= c.endsOn ? facts.disposedOn : null,
        pairs: facts.components.map((now) => ({ now, was: stoodBefore ? were.get(now.id) ?? null : null })),
    };
}

const writtenBefore = (y: AssetYear, purpose: 'BOOK' | 'TAX') =>
    sum(y.pairs.map((p) => (p.was ? componentWrittenOff(p.was, purpose) : y.opening ? openingWrittenOff(p.now, purpose) : 0)));
const chargedIn = (pairs: readonly Pair[], purpose: 'BOOK' | 'TAX') => sum(pairs.map((p) => p.now.charged[purpose] - (p.was?.charged[purpose] ?? 0)));
const impairedIn = (pairs: readonly Pair[]) => sum(pairs.map((p) => p.now.impairedMinor - (p.was?.impairedMinor ?? 0)));

function bookValuation(c: SaftCompany, y: AssetYear): SaftAssetValuation {
    const cost = y.facts.costMinor;
    const accumulated = assetWrittenOff(y.facts, 'BOOK');
    return {
        costBeginMinor: y.heldBefore ? cost : 0, costEndMinor: y.heldAfter ? cost : 0, additionMinor: y.heldBefore ? 0 : cost, disposalMinor: y.leftOn ? cost : 0,
        lifeMonths: Math.max(0, ...y.facts.components.map((x) => scheduleIn(x.schedules, 'BOOK', '9999-12')?.lifeMonths ?? 0)),
        bookBeginMinor: y.heldBefore ? cost - writtenBefore(y, 'BOOK') : 0, chargedMinor: chargedIn(y.pairs, 'BOOK'), impairedMinor: impairedIn(y.pairs),
        accumulatedMinor: y.heldAfter ? accumulated : 0, bookEndMinor: y.heldAfter ? cost - accumulated : 0,
    };
}
const NO_BOOK_PLAN: SaftAssetValuation = {
    costBeginMinor: 0, costEndMinor: 0, additionMinor: 0, disposalMinor: 0, lifeMonths: 0, bookBeginMinor: 0, chargedMinor: 0, impairedMinor: 0, accumulatedMinor: 0, bookEndMinor: 0,
};

/** How an asset's tax plan ended: `endsIn` is null while tax goes on writing it off, and `lastCharge` is what its last month was charged, by component. */
interface TaxEnd { readonly endsIn: string | null; readonly lastCharge: ReadonlyMap<string, number> }
interface TaxPlan { readonly valuationClass: string; readonly category: string; readonly monthsCharged: number; readonly end: TaxEnd | null }

function taxValuation(y: AssetYear, pairs: readonly Pair[], rateBp: number, plan: TaxPlan): SaftAssetTaxValuation {
    const cost = sum(pairs.map((p) => p.now.costMinor));
    const accrued = writtenBefore({ ...y, pairs }, 'TAX');
    const accumulated = sum(pairs.map((p) => componentWrittenOff(p.now, 'TAX')));
    const last = plan.end?.lastCharge;
    const planned = y.heldAfter || (plan.end !== null && plan.end.endsIn === null);
    return {
        valuationClass: plan.valuationClass, category: plan.category, depreciableMinor: cost, annualRateBp: rateBp, monthsCharged: Math.max(0, plan.monthsCharged - (last && last.size > 0 ? 1 : 0)),
        // What the year opened with, so an asset bought in it opens with nothing.
        accruedBeginMinor: y.heldBefore ? accrued : 0, openValueMinor: y.heldBefore ? cost - accrued : 0,
        chargedMinor: chargedIn(pairs, 'TAX') - sum(pairs.map((p) => last?.get(p.now.id) ?? 0)), monthWrittenOff: y.leftOn ? monthOf(y.leftOn) : 0,
        taxMonthWrittenOff: y.leftOn && !planned ? monthOf(y.leftOn) : 0,
        accumulatedMinor: planned ? accumulated : 0, endValueMinor: planned ? cost - accumulated : 0,
    };
}
const noTaxPlan = (valuationClass: string): SaftAssetTaxValuation => ({
    valuationClass, category: NO_TAX_PLAN, depreciableMinor: 0, annualRateBp: 0, monthsCharged: 0, accruedBeginMinor: 0, openValueMinor: 0, chargedMinor: 0, monthWrittenOff: 0,
    taxMonthWrittenOff: 0, accumulatedMinor: 0, endValueMinor: 0,
});

/** The components that share a tax rate at the end of the year, the asset's own order kept. */
function byTaxRate(y: AssetYear, lastPeriod: string): Map<number, Pair[]> {
    const out = new Map<number, Pair[]>();
    for (const p of y.pairs) {
        const schedule = scheduleIn(p.now.schedules, 'TAX', '9999-12');
        const rate = schedule && annualRateIn(schedule, lastPeriod);
        if (rate !== null && rate !== undefined) out.set(rate, [...(out.get(rate) ?? []), p]);
    }
    return out;
}

function recordsOf(c: SaftCompany, y: AssetYear, detail: Detail, supplier: OwnParty, plan: TaxPlan): SaftAsset[] {
    const head = {
        id: assetCode(detail.assetNumber), accountId: nraAccountOf(c, c.byCode.get(y.facts.accounts.costAccount)), text: detail.label,
        supplierName: supplier.name, supplierId: supplier.id, supplierAddress: supplier.address, acquiredDay: dateAsDay(detail.acquiredOn),
        startedDay: y.facts.inServiceOn <= c.endsOn ? y.facts.inServiceOn : null,
    };
    const book = bookValuation(c, y);
    const planned = y.facts.components.some((x) => scheduleIn(x.schedules, 'BOOK', '9999-12') !== null);
    if (!planned || head.startedDay === null) {
        const { costBeginMinor, costEndMinor, bookBeginMinor, bookEndMinor, impairedMinor } = book;
        return [{ ...head, plans: null, notDepreciated: { costBeginMinor, costEndMinor, valueBeginMinor: bookBeginMinor, valueEndMinor: bookEndMinor, revaluedMinor: -impairedMinor } }];
    }
    const groups = plan.category === NO_TAX_PLAN ? [] : [...byTaxRate(y, c.endsOn.slice(0, 7))];
    const plans = groups.length === 0
        ? [{ book, tax: noTaxPlan(plan.valuationClass) }]
        : groups.map(([rate, pairs], i) => ({ book: i === 0 ? book : NO_BOOK_PLAN, tax: taxValuation(y, pairs, rate, plan) }));
    return plans.map((p) => ({ ...head, plans: p, notDepreciated: null }));
}

interface JournalFact { readonly number: number; readonly day: string }
interface Batch { readonly assetId: string; readonly journalId: string | null; readonly amountMinor: number }
interface Change { readonly assetId: string; readonly kind: string; readonly day: string; readonly journalId: string | null; readonly content: EventContent }

interface PageFacts {
    readonly journals: ReadonlyMap<string, JournalFact>;
    readonly batches: readonly Batch[];
    readonly monthsCharged: ReadonlyMap<string, number>;
    readonly taxEnds: ReadonlyMap<string, TaxEnd>;
    readonly changes: readonly Change[];
    readonly suppliers: ReadonlyMap<string, OwnParty>;
    readonly recognition: ReadonlyMap<string, string>;
}

async function pageFacts(db: PrismaTx, c: SaftCompany, details: readonly Detail[]): Promise<PageFacts> {
    const { tenantId } = c;
    const ids = details.map((d) => d.id);
    const span = { gte: c.startsOn.slice(0, 7), lte: c.endsOn.slice(0, 7) };
    const lines = { tenantId, assetId: { in: ids }, periodCode: span, amountMinor: { gt: 0 }, run: { bookId: c.book.id, runStatus: 'POSTED' } };
    const charged = await db.erpDepreciationLine.groupBy({ by: ['assetId', 'runId'], where: { ...lines, schedulePurpose: 'BOOK' }, _sum: { amountMinor: true }, orderBy: [{ assetId: 'asc' }, { runId: 'asc' }], take: ROWS_MAX });
    const months = await db.erpDepreciationLine.groupBy({ by: ['assetId', 'periodCode'], where: { ...lines, schedulePurpose: 'TAX' }, orderBy: [{ assetId: 'asc' }, { periodCode: 'asc' }], take: ROWS_MAX });
    const runIds = [...new Set(charged.map((x) => x.runId))];
    const runs = await db.erpDepreciationRun.findMany({ where: { tenantId, id: { in: runIds } }, select: { id: true, journalId: true }, take: runIds.length + 1 });
    const events = await db.fixedAssetEvent.findMany({
        where: { tenantId, bookId: c.book.id, assetId: { in: ids }, eventStatus: 'APPROVED', eventKind: { in: ['IMPAIRMENT', 'DISPOSAL'] }, effectiveOn: { gte: dayAsDate(c.startsOn), lte: dayAsDate(c.endsOn) } },
        orderBy: [{ assetId: 'asc' }, { eventNo: 'asc' }], take: ROWS_MAX, select: { assetId: true, eventKind: true, effectiveOn: true, journalId: true, contentJson: true },
    });
    const taxEnds = new Map<string, TaxEnd>();
    const left = events.flatMap((e) => {
        const gone = (e.contentJson as unknown as EventContent).disposal;
        return gone ? [{ assetId: e.assetId, endsIn: taxPlanAfterDisposal(gone) === 'ENDS' ? dateAsDay(e.effectiveOn).slice(0, 7) : null }] : [];
    });
    const lastMonths = left.flatMap((l) => (l.endsIn === null ? [] : [{ assetId: l.assetId, periodCode: l.endsIn }]));
    const lastCharges = lastMonths.length === 0 ? [] : await db.erpDepreciationLine.groupBy({
        by: ['assetId', 'componentId'], where: { AND: [{ ...lines, schedulePurpose: 'TAX' }, { OR: lastMonths }] }, _sum: { amountMinor: true }, orderBy: [{ assetId: 'asc' }, { componentId: 'asc' }], take: ROWS_MAX,
    });
    for (const l of left) {
        taxEnds.set(l.assetId, { endsIn: l.endsIn, lastCharge: new Map(lastCharges.filter((x) => x.assetId === l.assetId).map((x) => [x.componentId, x._sum?.amountMinor ?? 0])) });
    }
    const billIds = [...new Set(details.flatMap((d) => d.sourceBillId ?? []))];
    const bills = await db.erpSupplierBill.findMany({ where: { tenantId, id: { in: billIds } }, select: { id: true, supplierId: true, journalId: true }, take: billIds.length + 1 });
    const parties = await loadSaftParties(db, c, 'SUPPLIER', bills.map((b) => b.supplierId));
    const billOf = new Map(bills.map((b) => [b.id, b]));
    const recognition = new Map(details.flatMap((d) => {
        const id = d.capitalizationJournalId ?? (d.sourceBillId ? billOf.get(d.sourceBillId)?.journalId : null) ?? d.sourceJournalId;
        return id && d.sourceKind !== 'OPENING' ? [[d.id, id] as const] : [];
    }));
    const runOf = new Map(runs.map((r) => [r.id, r.journalId]));
    const journalIds = [...new Set([...recognition.values(), ...runs.flatMap((r) => r.journalId ?? []), ...events.flatMap((e) => e.journalId ?? [])])];
    const journals = await db.erpJournal.findMany({ where: { tenantId, id: { in: journalIds }, status: 'POSTED' }, select: { id: true, number: true, entryDate: true }, take: journalIds.length + 1 });
    const monthsCharged = new Map<string, number>();
    for (const m of months) monthsCharged.set(m.assetId, (monthsCharged.get(m.assetId) ?? 0) + 1);
    return {
        journals: new Map(journals.map((j) => [j.id, { number: j.number as number, day: dateAsDay(j.entryDate) }])), monthsCharged, taxEnds, recognition,
        batches: charged.map((x) => ({ assetId: x.assetId, journalId: runOf.get(x.runId) ?? null, amountMinor: x._sum?.amountMinor ?? 0 })),
        changes: events.map((e) => ({ assetId: e.assetId, kind: e.eventKind, day: dateAsDay(e.effectiveOn), journalId: e.journalId, content: e.contentJson as unknown as EventContent })),
        suppliers: new Map(details.flatMap((d) => {
            const party = d.sourceBillId ? parties.get(billOf.get(d.sourceBillId)?.supplierId ?? '') : undefined;
            return party ? [[d.id, { id: party.id, name: party.structure.name, address: party.structure.address }] as const] : [];
        })),
    };
}

/** What happened to one asset in the year, oldest first, with its book value after each step. */
function movementsOf(c: SaftCompany, y: AssetYear, detail: Detail, facts: PageFacts): SaftAssetMovement[] {
    const id = assetCode(detail.assetNumber);
    const cost = y.facts.costMinor;
    interface Step { rank: number; type: string; text: string; day: string; journalId: string | null; amountMinor: number; change: number }
    const steps: Step[] = [];
    const recognised = facts.recognition.get(y.facts.id);
    if (!y.heldBefore && recognised) {
        const day = facts.journals.get(recognised)?.day ?? y.facts.recognisedOn;
        steps.push({ rank: 0, type: SAFT_ASSET_MOVEMENTS.ACQUISITION, text: TEXTS.ACQUISITION, day, journalId: recognised, amountMinor: cost, change: cost });
    }
    for (const b of facts.batches) {
        if (b.assetId !== y.facts.id) continue;
        const day = (b.journalId && facts.journals.get(b.journalId)?.day) || c.endsOn;
        steps.push({ rank: 1, type: SAFT_ASSET_MOVEMENTS.DEPRECIATION, text: TEXTS.DEPRECIATION, day, journalId: b.journalId, amountMinor: b.amountMinor, change: -b.amountMinor });
    }
    for (const e of facts.changes) {
        if (e.assetId !== y.facts.id) continue;
        const sold = (e.content.disposal?.proceedsMinor ?? 0) > 0;
        if (e.kind === 'IMPAIRMENT') {
            const minor = e.content.impairmentMinor;
            steps.push({ rank: 2, type: SAFT_ASSET_MOVEMENTS.IMPAIRMENT, text: TEXTS.IMPAIRMENT, day: e.day, journalId: e.journalId, amountMinor: minor, change: -minor });
        } else if (e.content.disposal) {
            const { carryingMinor, proceedsMinor } = e.content.disposal;
            steps.push({
                rank: 3, type: sold ? SAFT_ASSET_MOVEMENTS.SALE : SAFT_ASSET_MOVEMENTS.SCRAP, text: sold ? TEXTS.SALE : TEXTS.SCRAP, day: e.day, journalId: e.journalId,
                amountMinor: sold ? proceedsMinor : carryingMinor, change: -carryingMinor,
            });
        }
    }
    // A change in a month follows that month's depreciation, and leaving the register comes last.
    const last = (s: Step) => (s.rank === 3 ? '9' : s.day.slice(0, 7));
    steps.sort((a, b) => last(a).localeCompare(last(b)) || a.rank - b.rank || a.day.localeCompare(b.day));
    let value = y.heldBefore ? cost - writtenBefore(y, 'BOOK') : 0;
    const out = steps.map((s, i): SaftAssetMovement => {
        value += s.change;
        const number = s.journalId ? facts.journals.get(s.journalId)?.number : undefined;
        if (number === undefined) c.findings.block('ASSET_ENTRY_MISSING', id, { movement: s.type });
        return { id: `${id}-${c.year}-${i + 1}`, assetId: id, type: s.type, text: s.text, day: s.day, transactionId: String(number ?? 0), costMinor: cost, bookMinor: value, amountMinor: s.amountMinor };
    });
    const closing = y.heldAfter ? cost - assetWrittenOff(y.facts, 'BOOK') : 0;
    if (value !== closing) c.findings.block('ASSET_MOVEMENTS_DIFFER', id, { movements: String(value), register: String(closing) });
    return out;
}

/** One page of the assets the company had at any time in the year, by number. */
export async function loadAssets(db: PrismaTx, c: SaftCompany, own: OwnParty, after: number): Promise<{ entries: AssetEntry[]; next: number | null }> {
    const rows = await db.fixedAsset.findMany({
        where: {
            tenantId: c.tenantId, bookId: c.book.id, assetNumber: { gt: after }, assetStatus: { in: ['ACTIVE', 'DISPOSED'] },
            OR: [{ disposedOn: null }, { disposedOn: { gte: dayAsDate(c.startsOn) } }],
        },
        orderBy: { assetNumber: 'asc' }, take: ASSET_PAGE + 1, select: detailSelect,
    });
    const details: Detail[] = rows.slice(0, ASSET_PAGE);
    if (details.length === 0) return { entries: [], next: null };
    const assetIds = details.map((d) => d.id);
    const before = await requireRegisterInTx(db, c.tenantId, c.book.id, { throughPeriod: `${c.year - 1}-12`, assetIds });
    const now = await requireRegisterInTx(db, c.tenantId, c.book.id, { throughPeriod: `${c.year}-12`, assetIds });
    const were = new Map(before.map((a) => [a.id, a]));
    const factsOf = new Map(now.map((a) => [a.id, a]));
    // Bought after the year: the register has it, the year's file does not.
    const inYear = details.filter((d) => (factsOf.get(d.id)?.recognisedOn ?? '9999') <= c.endsOn);
    const facts = await pageFacts(db, c, inYear);
    const classes = await newestSaftMappingsInTx(db, c.tenantId, c.book.id, 'ASSET_CATEGORY', [...new Set(inYear.map((d) => d.assetClass.code))]);
    const entries = inYear.map((d): AssetEntry => {
        const y = yearOf(c, factsOf.get(d.id) as AssetFacts, were.get(d.id), d.sourceKind);
        const mapped = classes.get(d.assetClass.code);
        if (!mapped) c.findings.block('ASSET_CLASS_UNMAPPED', d.assetClass.code);
        if (y.opening && !y.facts.recognisedOn.endsWith('-01-01')) c.findings.warn('ASSET_TAKEN_OVER_IN_YEAR', assetCode(d.assetNumber));
        const detail = mapped?.detail as { valuationClass?: string } | null | undefined;
        const plan = { category: mapped?.targetCode ?? NO_TAX_PLAN, valuationClass: detail?.valuationClass ?? 'Материални', monthsCharged: facts.monthsCharged.get(d.id) ?? 0, end: facts.taxEnds.get(d.id) ?? null };
        return {
            subject: assetCode(d.assetNumber), records: recordsOf(c, y, d, facts.suppliers.get(d.id) ?? own, plan), movements: movementsOf(c, y, d, facts),
            balances: y.heldAfter
                ? [{ account: y.facts.accounts.costAccount, minor: y.facts.costMinor }, { account: y.facts.accounts.accumulatedAccount, minor: -assetWrittenOff(y.facts, 'BOOK') }]
                : [],
        };
    });
    return { entries, next: rows.length > ASSET_PAGE ? details[details.length - 1].assetNumber : null };
}
