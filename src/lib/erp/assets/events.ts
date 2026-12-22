/**
 * What a change to a fixed asset does (Inflect Business P18.1): a transfer to
 * other departments, an impairment, a new estimate of its life or residual
 * value, or its disposal. Pure: the figures are worked out from the asset's
 * facts when the change is proposed and again when it is approved, so a
 * person approves exactly what was shown or nothing.
 *
 * A change in month M always follows M's depreciation: the months through M
 * are charged under the old figures first, and the new ones apply from the
 * month after. A transfer is the exception: it moves M's own charge, so M is
 * not charged yet.
 *
 * @module lib/erp/assets/events
 */
import { addPeriods, periodsThrough, scheduleIn, type AssetSchedule, type AssetShare } from './depreciation';
import {
    assetDue, assetWrittenOff, componentWrittenOff, creditLine, debitLine, lastChargedPeriod, mergePostingLines, sharedLines, sharesIn,
    type AssetFacts, type AssetPostingLine, type ComponentFacts,
} from './register';

export const FIXED_ASSET_EVENT_KINDS = ['TRANSFER', 'IMPAIRMENT', 'ESTIMATE', 'DISPOSAL'] as const;
export type FixedAssetEventKind = (typeof FIXED_ASSET_EVENT_KINDS)[number];

export type FixedAssetChange =
    | { readonly kind: 'TRANSFER'; readonly shares: readonly AssetShare[] }
    | { readonly kind: 'IMPAIRMENT'; readonly components: ReadonlyArray<{ readonly componentNo: number; readonly amountMinor: number }> }
    | { readonly kind: 'ESTIMATE'; readonly components: ReadonlyArray<{ readonly componentNo: number; readonly remainingLifeMonths: number; readonly residualMinor: number }> }
    | { readonly kind: 'DISPOSAL'; readonly proceedsMinor: number; readonly proceedsAccount: string | null };

/** The accounting figures a component continues with. */
export interface RevisedComponent {
    readonly componentId: string;
    readonly componentNo: number;
    readonly impairedMinor: number;
    readonly priorMinor: number;
    readonly depreciableMinor: number;
    readonly residualMinor: number;
    readonly lifeMonths: number;
    readonly firstPeriod: string;
}

/** What the change amounts to, as stored on the event and shown to the approver. */
export interface EventContent {
    readonly fromPeriod: string | null;
    readonly shares: readonly AssetShare[] | null;
    readonly components: readonly RevisedComponent[];
    readonly impairmentMinor: number;
    readonly disposal: {
        readonly costMinor: number;
        readonly writtenOffMinor: number;
        readonly carryingMinor: number;
        readonly proceedsMinor: number;
        readonly proceedsAccount: string | null;
        readonly gainMinor: number;
        readonly lossMinor: number;
        /** The tax value left when the tax schedule ends, for the annual computation. */
        readonly taxCarryingMinor: number;
    } | null;
}

export type EventRefusal =
    | 'DEPRECIATION_DUE'
    | 'PERIOD_ALREADY_CHARGED'
    | 'UNKNOWN_COMPONENT'
    | 'AMOUNT_ABOVE_CARRYING'
    | 'RESIDUAL_ABOVE_CARRYING'
    | 'NOTHING_CHANGES';

export interface PlannedEvent {
    readonly content: EventContent;
    readonly postings: readonly AssetPostingLine[];
}

/** The newest accounting figures, whether or not their first month has come. */
function newestBook(c: ComponentFacts): AssetSchedule | null {
    return scheduleIn(c.schedules, 'BOOK', '9999-12');
}

/** The months of life left after a month; at least one, so what remains is always charged. */
function monthsLeft(c: ComponentFacts, periodCode: string): number {
    const s = newestBook(c);
    return s ? Math.max(1, (s.lifeMonths ?? 1) - periodsThrough(s.firstPeriod, periodCode)) : 1;
}

/** The month new accounting figures start: the next one, or the schedule's own first when it has not begun. */
function nextStart(c: ComponentFacts, periodCode: string): string {
    const next = addPeriods(periodCode, 1);
    const first = newestBook(c)?.firstPeriod ?? next;
    return first > next ? first : next;
}

/** The same split, in the one order shares are kept in. Stored shares come back with their fields in another order. */
function sameShares(a: readonly AssetShare[], b: readonly AssetShare[]): boolean {
    return a.length === b.length && a.every((s, i) => s.costCenter === b[i].costCenter && s.department === b[i].department && s.shareBp === b[i].shareBp);
}

const NOTHING: EventContent = { fromPeriod: null, shares: null, components: [], impairmentMinor: 0, disposal: null };

/**
 * The figures of a change on a day, or why it cannot be made yet. `asset`
 * holds the facts through the change's own month.
 */
export function planAssetEvent(asset: AssetFacts, change: FixedAssetChange, effectiveOn: string): PlannedEvent | { refused: EventRefusal; componentNo?: number } {
    const month = effectiveOn.slice(0, 7);
    const last = lastChargedPeriod(asset);
    if (change.kind === 'TRANSFER') {
        if (last !== null && last >= month) return { refused: 'PERIOD_ALREADY_CHARGED' };
        if (sameShares(sharesIn(asset, month), change.shares)) return { refused: 'NOTHING_CHANGES' };
        return { content: { ...NOTHING, fromPeriod: month, shares: change.shares }, postings: [] };
    }
    if (last !== null && last > month) return { refused: 'PERIOD_ALREADY_CHARGED' };
    if (assetDue(asset, month).length > 0) return { refused: 'DEPRECIATION_DUE' };

    if (change.kind === 'DISPOSAL') {
        const writtenOffMinor = assetWrittenOff(asset, 'BOOK');
        const carryingMinor = asset.costMinor - writtenOffMinor;
        const result = change.proceedsMinor - carryingMinor;
        const { accounts } = asset;
        const postings = [debitLine(accounts.accumulatedAccount, writtenOffMinor), creditLine(accounts.costAccount, asset.costMinor)];
        if (change.proceedsAccount) postings.push(debitLine(change.proceedsAccount, change.proceedsMinor));
        postings.push(result >= 0 ? creditLine(accounts.gainAccount, result) : debitLine(accounts.lossAccount, -result));
        return {
            content: {
                ...NOTHING,
                disposal: {
                    costMinor: asset.costMinor, writtenOffMinor, carryingMinor, proceedsMinor: change.proceedsMinor, proceedsAccount: change.proceedsAccount,
                    gainMinor: Math.max(0, result), lossMinor: Math.max(0, -result), taxCarryingMinor: asset.costMinor - assetWrittenOff(asset, 'TAX'),
                },
            },
            postings: mergePostingLines(postings),
        };
    }

    const components: RevisedComponent[] = [];
    let impairmentMinor = 0;
    for (const asked of change.components) {
        const c = asset.components.find((x) => x.componentNo === asked.componentNo);
        if (!c) return { refused: 'UNKNOWN_COMPONENT', componentNo: asked.componentNo };
        const writtenOff = componentWrittenOff(c, 'BOOK');
        const carrying = c.costMinor - writtenOff;
        const current = newestBook(c);
        const base = { componentId: c.id, componentNo: c.componentNo, firstPeriod: nextStart(c, month) };
        if ('amountMinor' in asked) {
            if (asked.amountMinor > carrying) return { refused: 'AMOUNT_ABOVE_CARRYING', componentNo: c.componentNo };
            const left = carrying - asked.amountMinor;
            // A residual value above what is left would undo the impairment.
            const residualMinor = Math.min(current?.residualMinor ?? 0, left);
            impairmentMinor += asked.amountMinor;
            components.push({
                ...base, impairedMinor: asked.amountMinor, priorMinor: writtenOff + asked.amountMinor, depreciableMinor: left - residualMinor, residualMinor,
                lifeMonths: monthsLeft(c, month),
            });
        } else {
            if (asked.residualMinor > carrying) return { refused: 'RESIDUAL_ABOVE_CARRYING', componentNo: c.componentNo };
            if (current?.residualMinor === asked.residualMinor && monthsLeft(c, month) === asked.remainingLifeMonths) return { refused: 'NOTHING_CHANGES', componentNo: c.componentNo };
            components.push({
                ...base, impairedMinor: 0, priorMinor: writtenOff, depreciableMinor: carrying - asked.residualMinor, residualMinor: asked.residualMinor,
                lifeMonths: asked.remainingLifeMonths,
            });
        }
    }
    components.sort((a, b) => a.componentNo - b.componentNo);
    const postings = impairmentMinor === 0
        ? []
        : mergePostingLines([...sharedLines(asset.accounts.impairmentAccount, impairmentMinor, sharesIn(asset, month)), creditLine(asset.accounts.accumulatedAccount, impairmentMinor)]);
    return { content: { ...NOTHING, components, impairmentMinor }, postings };
}
