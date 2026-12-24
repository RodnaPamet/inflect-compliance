/**
 * What a fixed-asset register says at the end of a month (Inflect Business
 * P18.1). Pure: no database and no clock. The usecases load the stored facts
 * through a month once, and every figure here follows from them, so the
 * monthly batch, the roll-forward and the month's close never disagree.
 *
 * @module lib/erp/assets/register
 */
import { dateAsDay, dayAsDate, periodBounds } from '@/lib/erp/books';
import {
    amountDue, ERP_SCHEDULE_PURPOSES, splitByShares, type AssetSchedule, type AssetShare, type SchedulePurpose,
} from './depreciation';

/** The accounts an asset of a class is kept on. */
export interface AssetAccounts {
    readonly costAccount: string;
    readonly accumulatedAccount: string;
    readonly expenseAccount: string;
    readonly impairmentAccount: string;
    readonly gainAccount: string;
    readonly lossAccount: string;
}

export const ASSET_ACCOUNT_FIELDS = [
    'costAccount', 'accumulatedAccount', 'expenseAccount', 'impairmentAccount', 'gainAccount', 'lossAccount',
] as const satisfies ReadonlyArray<keyof AssetAccounts>;

export interface ComponentFacts {
    readonly id: string;
    readonly componentNo: number;
    readonly label: string;
    readonly costMinor: number;
    readonly schedules: readonly AssetSchedule[];
    /** Charged by posted batches through the month read, per purpose. */
    readonly charged: Readonly<Record<SchedulePurpose, number>>;
    /** Impairments approved through the month read. */
    readonly impairedMinor: number;
    /** The newest posted batch's month that charged the component, whatever month was read. */
    readonly lastChargedPeriod: string | null;
}

export interface AllocationFacts {
    readonly revision: number;
    readonly fromPeriod: string;
    readonly shares: readonly AssetShare[];
}

/** One approved asset, as stored, with its charges through the month read. */
export interface AssetFacts {
    readonly id: string;
    readonly assetNumber: number;
    readonly version: number;
    readonly accounts: AssetAccounts;
    readonly costMinor: number;
    readonly inServiceOn: string;
    /** The day its cost came onto the ledger's cost account. */
    readonly recognisedOn: string;
    readonly disposedOn: string | null;
    readonly components: readonly ComponentFacts[];
    readonly allocations: readonly AllocationFacts[];
}

const sum = (values: readonly number[]) => values.reduce((a, b) => a + b, 0);

/** What was written off before the register took the component over. */
export function openingWrittenOff(c: ComponentFacts, purpose: SchedulePurpose): number {
    return c.schedules.find((s) => s.purpose === purpose && s.revision === 1)?.priorMinor ?? 0;
}

/** Everything written off through the month read. Impairment is an accounting figure only. */
export function componentWrittenOff(c: ComponentFacts, purpose: SchedulePurpose): number {
    return openingWrittenOff(c, purpose) + c.charged[purpose] + (purpose === 'BOOK' ? c.impairedMinor : 0);
}

export function assetWrittenOff(a: AssetFacts, purpose: SchedulePurpose): number {
    return sum(a.components.map((c) => componentWrittenOff(c, purpose)));
}

/** Whether the asset is in the register at the end of a day. */
export function heldOn(a: AssetFacts, day: string): boolean {
    return a.recognisedOn <= day && (a.disposedOn === null || a.disposedOn > day);
}

export interface DueLine {
    readonly assetId: string;
    readonly assetNumber: number;
    readonly componentId: string;
    readonly componentNo: number;
    readonly purpose: SchedulePurpose;
    readonly amountMinor: number;
    readonly cumulativeMinor: number;
}

/**
 * What one asset is due through a period, both schedules. A component a later
 * month has charged already caught up there, so an earlier month asks nothing
 * more of it.
 */
export function assetDue(a: AssetFacts, periodCode: string): DueLine[] {
    const out: DueLine[] = [];
    for (const c of a.components) {
        if (c.lastChargedPeriod !== null && c.lastChargedPeriod > periodCode) continue;
        for (const purpose of ERP_SCHEDULE_PURPOSES) {
            const done = componentWrittenOff(c, purpose);
            const amountMinor = amountDue(c.schedules, purpose, c.costMinor, periodCode, done);
            if (amountMinor > 0) {
                out.push({ assetId: a.id, assetNumber: a.assetNumber, componentId: c.id, componentNo: c.componentNo, purpose, amountMinor, cumulativeMinor: done + amountMinor });
            }
        }
    }
    return out;
}

/** The lines a month's batch charges: every asset held at its end. */
export function dueLines(assets: readonly AssetFacts[], periodCode: string): DueLine[] {
    const { endsOn } = periodBounds(periodCode);
    return assets.filter((a) => heldOn(a, endsOn)).flatMap((a) => assetDue(a, periodCode));
}

/** Who carries an asset's cost in a period. */
export function sharesIn(a: AssetFacts, periodCode: string): readonly AssetShare[] {
    let found: AllocationFacts | null = null;
    for (const r of a.allocations) {
        if (r.fromPeriod <= periodCode && (!found || r.revision > found.revision)) found = r;
    }
    return (found ?? a.allocations[0]).shares;
}

export interface AssetPostingLine {
    readonly accountCode: string;
    readonly side: 'DEBIT' | 'CREDIT';
    readonly amountMinor: number;
    readonly costCenter: string | null;
    readonly department: string | null;
}

/** Lines on the same account, side and dimensions added together, in a fixed order; nothing for zero. */
export function mergePostingLines(lines: readonly AssetPostingLine[]): AssetPostingLine[] {
    const merged = new Map<string, AssetPostingLine>();
    for (const l of lines) {
        if (l.amountMinor === 0) continue;
        const key = [l.side === 'DEBIT' ? 0 : 1, l.accountCode, l.costCenter ?? '', l.department ?? ''].join('|');
        const had = merged.get(key);
        merged.set(key, had ? { ...had, amountMinor: had.amountMinor + l.amountMinor } : l);
    }
    return [...merged.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, l]) => l);
}

/** A cost of one asset shared between those who carry it. */
export function sharedLines(accountCode: string, amountMinor: number, shares: readonly AssetShare[]): AssetPostingLine[] {
    const amounts = splitByShares(amountMinor, shares);
    return shares.map((s, i) => ({ accountCode, side: 'DEBIT' as const, amountMinor: amounts[i], costCenter: s.costCenter, department: s.department }));
}

export function creditLine(accountCode: string, amountMinor: number): AssetPostingLine {
    return { accountCode, side: 'CREDIT', amountMinor, costCenter: null, department: null };
}

export function debitLine(accountCode: string, amountMinor: number): AssetPostingLine {
    return { accountCode, side: 'DEBIT', amountMinor, costCenter: null, department: null };
}

/** The one journal of a month's batch: accounting lines only, never a tax line. */
export function depreciationPostings(assets: readonly AssetFacts[], lines: ReadonlyArray<Pick<DueLine, 'assetId' | 'purpose' | 'amountMinor'>>, periodCode: string): AssetPostingLine[] {
    const byAsset = new Map<string, number>();
    for (const l of lines) if (l.purpose === 'BOOK') byAsset.set(l.assetId, (byAsset.get(l.assetId) ?? 0) + l.amountMinor);
    const out: AssetPostingLine[] = [];
    for (const a of assets) {
        const amount = byAsset.get(a.id) ?? 0;
        if (amount === 0) continue;
        out.push(...sharedLines(a.accounts.expenseAccount, amount, sharesIn(a, periodCode)), creditLine(a.accounts.accumulatedAccount, amount));
    }
    return mergePostingLines(out);
}

/** The register's balance per ledger account at a month's end, debit positive. */
export function registerBalances(assets: readonly AssetFacts[], endsOn: string): Map<string, number> {
    const out = new Map<string, number>();
    const add = (code: string, minor: number) => out.set(code, (out.get(code) ?? 0) + minor);
    for (const a of assets) {
        if (!heldOn(a, endsOn)) continue;
        add(a.accounts.costAccount, a.costMinor);
        add(a.accounts.accumulatedAccount, -assetWrittenOff(a, 'BOOK'));
    }
    return out;
}

export interface RollForwardRow {
    readonly costAccount: string;
    readonly accumulatedAccount: string;
    readonly openingCostMinor: number;
    readonly additionsMinor: number;
    readonly disposalsMinor: number;
    readonly closingCostMinor: number;
    readonly openingAccumulatedMinor: number;
    /** Written off before the register took over an asset added in the window. */
    readonly broughtInMinor: number;
    readonly chargedMinor: number;
    readonly impairedMinor: number;
    readonly releasedMinor: number;
    readonly closingAccumulatedMinor: number;
    /** Opening plus movements gives closing, for the cost and for what was written off. */
    readonly agrees: boolean;
}

/**
 * How the register moved over a window of days. `before` holds the facts read
 * through the month before it and `after` those through its last month; the
 * opening and closing columns are read from the balances, the movements from
 * the assets, and `agrees` says that the two tell the same story.
 */
export function rollForward(before: readonly AssetFacts[], after: readonly AssetFacts[], startsOn: string, endsOn: string): RollForwardRow[] {
    const dayBefore = dateAsDay(new Date(dayAsDate(startsOn).getTime() - 86_400_000));
    const earlier = new Map(before.map((a) => [a.id, a]));
    type Row = { -readonly [K in keyof RollForwardRow]: RollForwardRow[K] };
    const rows = new Map<string, Row>();
    for (const a of after) {
        const key = `${a.accounts.costAccount}|${a.accounts.accumulatedAccount}`;
        const row = rows.get(key) ?? {
            costAccount: a.accounts.costAccount, accumulatedAccount: a.accounts.accumulatedAccount, openingCostMinor: 0, additionsMinor: 0, disposalsMinor: 0,
            closingCostMinor: 0, openingAccumulatedMinor: 0, broughtInMinor: 0, chargedMinor: 0, impairedMinor: 0, releasedMinor: 0, closingAccumulatedMinor: 0, agrees: true,
        };
        rows.set(key, row);
        const was = earlier.get(a.id);
        const heldBefore = was !== undefined && heldOn(was, dayBefore);
        const heldAfter = heldOn(a, endsOn);
        const added = a.recognisedOn >= startsOn && a.recognisedOn <= endsOn;
        const left = a.disposedOn !== null && a.disposedOn >= startsOn && a.disposedOn <= endsOn && a.recognisedOn <= endsOn;
        if (heldBefore) {
            row.openingCostMinor += was.costMinor;
            row.openingAccumulatedMinor += assetWrittenOff(was, 'BOOK');
        }
        if (heldAfter) {
            row.closingCostMinor += a.costMinor;
            row.closingAccumulatedMinor += assetWrittenOff(a, 'BOOK');
        }
        if (added) {
            row.additionsMinor += a.costMinor;
            row.broughtInMinor += sum(a.components.map((c) => openingWrittenOff(c, 'BOOK')));
        }
        if (heldBefore || added) {
            const movement = (pick: (c: ComponentFacts) => number) => sum(a.components.map(pick)) - (heldBefore ? sum(was.components.map(pick)) : 0);
            row.chargedMinor += movement((c) => c.charged.BOOK);
            row.impairedMinor += movement((c) => c.impairedMinor);
        }
        if (left) {
            row.disposalsMinor += a.costMinor;
            row.releasedMinor += assetWrittenOff(a, 'BOOK');
        }
    }
    for (const r of rows.values()) {
        r.agrees = r.openingCostMinor + r.additionsMinor - r.disposalsMinor === r.closingCostMinor
            && r.openingAccumulatedMinor + r.broughtInMinor + r.chargedMinor + r.impairedMinor - r.releasedMinor === r.closingAccumulatedMinor;
    }
    return [...rows.values()].sort((a, b) => (`${a.costAccount}|${a.accumulatedAccount}` < `${b.costAccount}|${b.accumulatedAccount}` ? -1 : 1));
}

/** The newest month a posted batch charged any part of the asset, or null. */
export function lastChargedPeriod(a: AssetFacts): string | null {
    return a.components.reduce<string | null>((p, c) => (c.lastChargedPeriod !== null && (p === null || c.lastChargedPeriod > p) ? c.lastChargedPeriod : p), null);
}
