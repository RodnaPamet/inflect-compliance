/**
 * Client-side helpers of the fixed-asset screens (Inflect Business P18): the
 * API paths each view reads, the badge of each stored state, amounts as the
 * pages print them, how posted charges of one component pair up by month, and
 * the refusal codes the pages have a sentence for.
 *
 * Client-safe: the only server names here are types. Never import a usecase
 * value into this file; the closed lists the server keeps are written out
 * below and a test holds them equal to the server's.
 */
import type { StatusBadgeVariant } from '@/components/ui/status-badge';
import type { listErpAssetClasses } from '@/app-layer/usecases/erp/assets/classes';
import type { getErpDepreciationRun, listErpDepreciationRuns } from '@/app-layer/usecases/erp/assets/depreciation';
import type { getErpAsset, getErpAssetRollForward, listErpAssetCharges, listErpAssets } from '@/app-layer/usecases/erp/assets/reads';
import { minorAsText } from '../ledger';
import { ERP_LEDGER_PAGE_SIZE, isPeriodText, type Wire } from '../ledger-ui';

// ─── What the API returns, as the browser holds it ────────────────────────

export type AssetsWire = Wire<Awaited<ReturnType<typeof listErpAssets>>>;
export type AssetRow = AssetsWire['assets'][number];
export type AssetClassesWire = Wire<Awaited<ReturnType<typeof listErpAssetClasses>>>;
export type AssetClassRow = AssetClassesWire['classes'][number];
export type AssetDetailWire = Wire<Awaited<ReturnType<typeof getErpAsset>>>;
export type AssetComponentWire = AssetDetailWire['components'][number];
export type AssetScheduleWire = AssetComponentWire['schedules'][number];
export type AssetEventWire = AssetDetailWire['events'][number];
export type AssetChargesWire = Wire<Awaited<ReturnType<typeof listErpAssetCharges>>>;
export type AssetChargeRow = AssetChargesWire['charges'][number];
export type RollForwardWire = Wire<Awaited<ReturnType<typeof getErpAssetRollForward>>>;
export type RollForwardLine = RollForwardWire['rows'][number];
export type DepreciationRunsWire = Wire<Awaited<ReturnType<typeof listErpDepreciationRuns>>>;
export type DepreciationRunRow = DepreciationRunsWire['runs'][number];
export type DepreciationRunWire = Wire<Awaited<ReturnType<typeof getErpDepreciationRun>>>;
export type DepreciationLineRow = DepreciationRunWire['lines'][number];

/** Who is looking: a person's two keys, and their id to tell their own work apart. */
export interface AssetViewer {
    userId: string | null;
    manages: boolean;
    approves: boolean;
    /** The book's own setting lets one person prepare and approve; false when it is not known. */
    onePersonAllowed: boolean;
}

/** A month of the book, as the book's own read returns it. */
export interface AssetPeriod {
    periodCode: string;
    status: string;
}

// ─── The page's views ─────────────────────────────────────────────────────

export const ASSET_VIEWS = ['register', 'movements', 'depreciation', 'classes'] as const;
export type AssetView = (typeof ASSET_VIEWS)[number];

export function assetViewOf(value: string | null | undefined): AssetView {
    return ASSET_VIEWS.find((v) => v === value) ?? 'register';
}

/** The first month a register is kept in: the books run in euro from then on. */
export const FIRST_ASSET_PERIOD = '2026-01';

/** The book's months a register can speak about, oldest first. */
export function assetPeriods(periods: readonly AssetPeriod[]): AssetPeriod[] {
    return periods.filter((p) => p.periodCode >= FIRST_ASSET_PERIOD).sort((a, b) => a.periodCode.localeCompare(b.periodCode));
}

/** The last month that has begun, else the first there is. */
export function currentAssetPeriod(periods: readonly AssetPeriod[], today: string): string | null {
    const codes = assetPeriods(periods).map((p) => p.periodCode);
    return codes.filter((c) => c <= today.slice(0, 7)).pop() ?? codes[0] ?? null;
}

/** The window the movements open on: the year so far. */
export function defaultMovementWindow(periods: readonly AssetPeriod[], today: string): { from: string; to: string } | null {
    const to = currentAssetPeriod(periods, today);
    if (!to) return null;
    const from = assetPeriods(periods).find((p) => p.periodCode.slice(0, 4) === to.slice(0, 4))?.periodCode ?? to;
    return { from, to };
}

/** Open months a batch may be prepared for, and the one to offer first: the earliest after the last posted. */
export function preparablePeriods(periods: readonly AssetPeriod[], lastPosted: string | null): { codes: string[]; first: string } {
    const codes = assetPeriods(periods).filter((p) => p.status === 'OPEN').map((p) => p.periodCode);
    return { codes, first: codes.find((c) => lastPosted === null || c > lastPosted) ?? codes[0] ?? '' };
}

// ─── Paths, spelled once for the page and the browser ─────────────────────

function query(params: Record<string, string | null | undefined>): string {
    const q = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) if (value) q.set(key, value);
    return q.toString();
}

const base = (bookId: string) => `/erp/books/${encodeURIComponent(bookId)}`;
const PAGE = String(ERP_LEDGER_PAGE_SIZE);

export interface AssetListFilter {
    status?: string | null;
    classId?: string | null;
    search?: string | null;
}

/** A book's assets, newest first, a page at a time. An unknown status is left out. */
export function assetListPath(bookId: string, filter: AssetListFilter = {}): string {
    const status = ASSET_STATUSES.find((s) => s === filter.status);
    return `${base(bookId)}/assets?${query({ assetStatus: status, classId: filter.classId, search: filter.search?.trim().slice(0, 100), limit: PAGE })}`;
}
export const assetClassesPath = (bookId: string) => `${base(bookId)}/assets/classes`;
export const rollForwardPath = (bookId: string, from: string, to: string) => `${base(bookId)}/assets/roll-forward?${query({ fromPeriod: from, toPeriod: to })}`;
export const assetExportPath = (bookId: string, periodCode: string) => `${base(bookId)}/assets/export?${query({ periodCode })}`;
export const assetPath = (bookId: string, assetId: string) => `${base(bookId)}/assets/${encodeURIComponent(assetId)}`;
export const assetChargesPath = (bookId: string, assetId: string) => `${assetPath(bookId, assetId)}/charges?${query({ limit: PAGE })}`;
export function depreciationPath(bookId: string, filter: { periodCode?: string | null; runStatus?: string | null } = {}): string {
    const runStatus = DEPRECIATION_STATUSES.find((s) => s === filter.runStatus);
    return `${base(bookId)}/depreciation?${query({ periodCode: isPeriodText(filter.periodCode) ? filter.periodCode : null, runStatus, limit: PAGE })}`;
}
export const depreciationRunPath = (bookId: string, runId: string) => `${base(bookId)}/depreciation/${encodeURIComponent(runId)}`;
export const depreciationLinesPath = (bookId: string, runId: string) => `${depreciationRunPath(bookId, runId)}?${query({ limit: PAGE })}`;
/** An asset's own page; the book travels with it, because an asset is read in its book. */
export const assetHref = (tenantSlug: string, bookId: string, assetId: string) =>
    `/t/${tenantSlug}/erp/assets/${encodeURIComponent(assetId)}?book=${encodeURIComponent(bookId)}`;

// ─── Closed lists, as the server keeps them ───────────────────────────────

export const ASSET_STATUSES = ['DRAFT', 'PENDING_APPROVAL', 'ACTIVE', 'DISPOSED', 'REJECTED', 'WITHDRAWN'] as const;
export type AssetStatus = (typeof ASSET_STATUSES)[number];
export const DEPRECIATION_STATUSES = ['PREPARED', 'POSTED', 'DISCARDED'] as const;
export type DepreciationStatus = (typeof DEPRECIATION_STATUSES)[number];
export const ASSET_CHANGE_STATUSES = ['PROPOSED', 'APPROVED', 'REJECTED', 'WITHDRAWN'] as const;
export type AssetChangeStatus = (typeof ASSET_CHANGE_STATUSES)[number];
export const ASSET_SOURCES = ['SUPPLIER_BILL', 'JOURNAL', 'OPENING'] as const;
export type AssetSourceKind = (typeof ASSET_SOURCES)[number];
/** Why something was withdrawn, rejected or discarded, in the order a person is offered them. */
export const ASSET_CLOSE_REASONS = [
    'ENTERED_IN_ERROR', 'DUPLICATE', 'WRONG_SOURCE', 'WRONG_AMOUNT', 'WRONG_CLASS', 'WRONG_LIFE', 'WRONG_DATE', 'WRONG_ALLOCATION', 'MISSING_EVIDENCE',
    'NOT_AN_ASSET', 'NO_LONGER_NEEDED',
] as const;
/** `SOURCE_CHANGED` is the server's own: a batch whose figures moved under it. */
const CLOSED_LABELS = [...ASSET_CLOSE_REASONS, 'SOURCE_CHANGED'] as const;

const STATUS_VARIANT: Record<AssetStatus, StatusBadgeVariant> = {
    DRAFT: 'neutral', PENDING_APPROVAL: 'warning', ACTIVE: 'success', DISPOSED: 'neutral', REJECTED: 'error', WITHDRAWN: 'neutral',
};
const RUN_VARIANT: Record<DepreciationStatus, StatusBadgeVariant> = { PREPARED: 'warning', POSTED: 'success', DISCARDED: 'neutral' };
const CHANGE_VARIANT: Record<AssetChangeStatus, StatusBadgeVariant> = { PROPOSED: 'warning', APPROVED: 'success', REJECTED: 'error', WITHDRAWN: 'neutral' };

export const assetStatusVariant = (status: string): StatusBadgeVariant => STATUS_VARIANT[status as AssetStatus] ?? 'neutral';
export const depreciationVariant = (status: string): StatusBadgeVariant => RUN_VARIANT[status as DepreciationStatus] ?? 'neutral';
export const assetChangeVariant = (status: string): StatusBadgeVariant => CHANGE_VARIANT[status as AssetChangeStatus] ?? 'neutral';

/** The label key of a closing reason; one this build does not know reads as a general sentence. */
export const closedReasonKey = (code: string | null): string => CLOSED_LABELS.find((c) => c === code) ?? 'generic';

export const assetNumberText = (assetNumber: number) => `A-${assetNumber}`;

// ─── Amounts ──────────────────────────────────────────────────────────────

/** Whole cents, as the server returned them, in their currency and the reader's locale. */
export function assetMoney(minor: string | number, currency: string, locale: string): string {
    const text = minorAsText(Number(minor));
    try {
        return new Intl.NumberFormat(locale, { style: 'currency', currency }).format(Number(text));
    } catch {
        return `${text} ${currency}`;
    }
}

/** An exact sum of whole-cent amounts. */
export const sumMinor = (amounts: readonly string[]): string => String(amounts.reduce((n, a) => n + Number(a), 0));

/** Basis points as a percentage, without a rounding of its own. */
export function percentText(bp: number, locale: string): string {
    return new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 2 }).format(bp / 10_000);
}

/** One line of the movements table. A figure that cannot exist for the line is null, which is not zero. */
export interface MovementLine {
    id: string;
    /** The account the line is about; null on the lines over all accounts. */
    account: string | null;
    measure: 'cost' | 'writtenOff' | 'carrying';
    openingMinor: string;
    addedMinor: string;
    chargedMinor: string | null;
    impairedMinor: string | null;
    disposedMinor: string;
    closingMinor: string;
}

const minus = (minor: string) => String(0 - Number(minor));

function movementsOf(rows: readonly RollForwardLine[], id: string, accounts: { cost: string; accumulated: string } | null): MovementLine[] {
    const of = (pick: (r: RollForwardLine) => string) => sumMinor(rows.map(pick));
    const cost: MovementLine = {
        id: `${id}:cost`, account: accounts?.cost ?? null, measure: 'cost', openingMinor: of((r) => r.openingCostMinor), addedMinor: of((r) => r.additionsMinor),
        chargedMinor: null, impairedMinor: null, disposedMinor: minus(of((r) => r.disposalsMinor)), closingMinor: of((r) => r.closingCostMinor),
    };
    const writtenOff: MovementLine = {
        id: `${id}:written-off`, account: accounts?.accumulated ?? null, measure: 'writtenOff', openingMinor: of((r) => r.openingAccumulatedMinor),
        addedMinor: of((r) => r.broughtInMinor), chargedMinor: of((r) => r.chargedMinor), impairedMinor: of((r) => r.impairedMinor),
        disposedMinor: minus(of((r) => r.releasedMinor)), closingMinor: of((r) => r.closingAccumulatedMinor),
    };
    return [cost, writtenOff];
}

/**
 * The movements as they are printed: cost, then what was written off, for
 * each pair of accounts, and the same over all of them with the carrying
 * amount. Every line adds up across: opening and its movements give closing.
 */
export function movementLines(rows: readonly RollForwardLine[]): MovementLine[] {
    if (rows.length === 0) return [];
    const pairs = rows.flatMap((r) => movementsOf([r], `${r.costAccount}|${r.accumulatedAccount}`, { cost: r.costAccount, accumulated: r.accumulatedAccount }));
    const [cost, writtenOff] = movementsOf(rows, 'all', null);
    const less = (a: string | null, b: string | null) => String(Number(a ?? 0) - Number(b ?? 0));
    const carrying: MovementLine = {
        id: 'all:carrying', account: null, measure: 'carrying', openingMinor: less(cost.openingMinor, writtenOff.openingMinor), addedMinor: less(cost.addedMinor, writtenOff.addedMinor),
        chargedMinor: less(null, writtenOff.chargedMinor), impairedMinor: less(null, writtenOff.impairedMinor), disposedMinor: less(cost.disposedMinor, writtenOff.disposedMinor),
        closingMinor: less(cost.closingMinor, writtenOff.closingMinor),
    };
    return [...pairs, cost, writtenOff, carrying];
}

// ─── One component's months, accounting beside tax ────────────────────────

/** A month of one component. `null` is no charge that month, which is not the same as nothing read. */
export interface ComponentMonth {
    periodCode: string;
    bookMinor: string | null;
    bookCumulativeMinor: string | null;
    taxMinor: string | null;
    taxCumulativeMinor: string | null;
    journalId: string | null;
}

/**
 * Posted charges of one component, newest month first. While the server has
 * more to give, the oldest month read may be cut in half by the page, so it
 * is held back until the rest arrives.
 */
export function postedMonths(charges: readonly AssetChargeRow[], componentNo: number, hasMore: boolean): ComponentMonth[] {
    const oldest = hasMore ? (charges[charges.length - 1]?.periodCode ?? null) : null;
    const months = new Map<string, ComponentMonth>();
    for (const c of charges) {
        if (c.componentNo !== componentNo || c.periodCode === oldest) continue;
        const m = months.get(c.periodCode) ?? { periodCode: c.periodCode, bookMinor: null, bookCumulativeMinor: null, taxMinor: null, taxCumulativeMinor: null, journalId: null };
        const further = (now: string | null) => (now === null || Number(c.cumulativeMinor) > Number(now) ? c.cumulativeMinor : now);
        if (c.purpose === 'BOOK') {
            months.set(c.periodCode, {
                ...m, bookMinor: sumMinor([m.bookMinor ?? '0', c.amountMinor]), bookCumulativeMinor: further(m.bookCumulativeMinor), journalId: c.journalId ?? m.journalId,
            });
        } else {
            months.set(c.periodCode, { ...m, taxMinor: sumMinor([m.taxMinor ?? '0', c.amountMinor]), taxCumulativeMinor: further(m.taxCumulativeMinor) });
        }
    }
    return [...months.values()];
}

/** The months still to come for one component, oldest first. */
export function forecastMonths(component: AssetComponentWire): ComponentMonth[] {
    const months = new Map<string, ComponentMonth>();
    for (const schedule of component.schedules) {
        for (const f of schedule.forecast) {
            const m = months.get(f.periodCode) ?? { periodCode: f.periodCode, bookMinor: null, bookCumulativeMinor: null, taxMinor: null, taxCumulativeMinor: null, journalId: null };
            months.set(
                f.periodCode,
                schedule.purpose === 'BOOK' ? { ...m, bookMinor: f.amountMinor, bookCumulativeMinor: f.cumulativeMinor } : { ...m, taxMinor: f.amountMinor, taxCumulativeMinor: f.cumulativeMinor },
            );
        }
    }
    return [...months.values()].sort((a, b) => a.periodCode.localeCompare(b.periodCode));
}

/** An accounting amount of the asset, over its components. */
const ofBook = (asset: Pick<AssetDetailWire, 'components'>, what: 'carryingMinor' | 'writtenOffMinor'): string =>
    sumMinor(asset.components.map((c) => c.schedules.find((s) => s.purpose === 'BOOK')?.[what] ?? '0'));

/** The accounting value an asset is still carried at. */
export const carryingOf = (asset: Pick<AssetDetailWire, 'components'>): string => ofBook(asset, 'carryingMinor');

/** What is written off it so far. Not its cost less the value it is carried at, which is nothing once it is disposed of. */
export const writtenOffOf = (asset: Pick<AssetDetailWire, 'components'>): string => ofBook(asset, 'writtenOffMinor');

// ─── Steps a person is offered, asked as the server asks them ─────────────

/** What a viewer may do with an asset where it stands. */
export function assetSteps(asset: Pick<AssetDetailWire, 'assetStatus' | 'preparedByUserId' | 'events'>, viewer: AssetViewer) {
    const own = asset.preparedByUserId === viewer.userId;
    const pending = asset.assetStatus === 'PENDING_APPROVAL';
    return {
        submit: viewer.manages && asset.assetStatus === 'DRAFT',
        withdraw: viewer.manages && (asset.assetStatus === 'DRAFT' || pending),
        approve: viewer.approves && pending && (!own || viewer.onePersonAllowed),
        reject: viewer.approves && pending && (!own || viewer.onePersonAllowed),
        change: viewer.manages && asset.assetStatus === 'ACTIVE' && !asset.events.some((e) => e.eventStatus === 'PROPOSED'),
        /** The viewer could approve, only not their own work. */
        ownWork: viewer.approves && pending && own && !viewer.onePersonAllowed,
        /** An approval would be the viewer's alone, and marked so. */
        alone: viewer.approves && pending && own && viewer.onePersonAllowed,
    };
}

export function changeSteps(event: Pick<AssetEventWire, 'eventStatus' | 'proposedByUserId'>, viewer: AssetViewer) {
    const waits = event.eventStatus === 'PROPOSED';
    const own = event.proposedByUserId === viewer.userId;
    return {
        approve: viewer.approves && waits && (!own || viewer.onePersonAllowed),
        reject: viewer.approves && waits && (!own || viewer.onePersonAllowed),
        withdraw: viewer.manages && waits,
        ownWork: viewer.approves && waits && own && !viewer.onePersonAllowed,
        alone: viewer.approves && waits && own && viewer.onePersonAllowed,
    };
}

export function depreciationSteps(run: Pick<DepreciationRunRow, 'runStatus' | 'preparedByUserId'>, viewer: AssetViewer) {
    const waits = run.runStatus === 'PREPARED';
    const own = run.preparedByUserId === viewer.userId;
    return {
        approve: viewer.approves && waits && (!own || viewer.onePersonAllowed),
        discard: viewer.manages && waits,
        ownWork: viewer.approves && waits && own && !viewer.onePersonAllowed,
        alone: viewer.approves && waits && own && viewer.onePersonAllowed,
    };
}

// ─── Refusals ─────────────────────────────────────────────────────────────

/** Every refusal the pages have a sentence for (`erp.assetRegister.refusal.<code>`). */
export const ASSET_REFUSALS = [
    'ERP_ASSET_ABOVE_COST', 'ERP_ASSET_ABOVE_SOURCE', 'ERP_ASSET_ACCOUNTS_MIXED', 'ERP_ASSET_ACCOUNT_DIMENSION', 'ERP_ASSET_ACCOUNT_REFUSED',
    'ERP_ASSET_ACCOUNT_UNKNOWN', 'ERP_ASSET_ALREADY_POSTED', 'ERP_ASSET_AMOUNT_ABOVE_CARRYING', 'ERP_ASSET_BEFORE_EURO', 'ERP_ASSET_CHANGE_STALE',
    'ERP_ASSET_CHANGE_STATE', 'ERP_ASSET_CHANGE_TOO_EARLY', 'ERP_ASSET_CHANGE_UNFINISHED', 'ERP_ASSET_CHANGE_WAITING', 'ERP_ASSET_CLASS_CHANGED',
    'ERP_ASSET_CLASS_LIMIT', 'ERP_ASSET_CLASS_RETIRED', 'ERP_ASSET_CLASS_TAKEN', 'ERP_ASSET_DATES', 'ERP_ASSET_DEPRECIATION_DUE',
    'ERP_ASSET_DIMENSION_REQUIRED', 'ERP_ASSET_DIMENSION_UNKNOWN', 'ERP_ASSET_ENTRY_TOO_EARLY', 'ERP_ASSET_JOURNAL_NOT_POSTED', 'ERP_ASSET_JOURNAL_UNDONE', 'ERP_ASSET_JOURNAL_WAITING', 'ERP_ASSET_NO_ENTRY',
    'ERP_ASSET_NOTHING_CHANGES', 'ERP_ASSET_PERIOD_ALREADY_CHARGED', 'ERP_ASSET_PRIOR_DEPRECIATION', 'ERP_ASSET_PROCEEDS', 'ERP_ASSET_REGISTER_TOO_LARGE',
    'ERP_ASSET_RESIDUAL_ABOVE_CARRYING', 'ERP_ASSET_SELF_APPROVAL', 'ERP_ASSET_SHARES', 'ERP_ASSET_SOURCE_CHANGED', 'ERP_ASSET_SOURCE_CURRENCY',
    'ERP_ASSET_SOURCE_IS_A_BILL', 'ERP_ASSET_SOURCE_IS_OWN', 'ERP_ASSET_SOURCE_NOT_POSTED', 'ERP_ASSET_SOURCE_NO_AMOUNT', 'ERP_ASSET_STATE',
    'ERP_ASSET_TAX_RATE', 'ERP_ASSET_UNKNOWN_COMPONENT', 'ERP_COMMAND_ID_REQUIRED', 'ERP_COMMAND_REUSED', 'ERP_DEPRECIATION_ALREADY_PREPARED',
    'ERP_DEPRECIATION_CHANGED', 'ERP_DEPRECIATION_EARLIER_DUE', 'ERP_DEPRECIATION_NOTHING_DUE', 'ERP_DEPRECIATION_STATE', 'ERP_DEPRECIATION_TOO_LARGE',
    'ERP_DEPRECIATION_UNFINISHED', 'ERP_FIELD_INVALID', 'ERP_PERIOD_CLOSED', 'ERP_PERIOD_NOT_OPEN', 'ERP_PERSON_REQUIRED', 'ERP_SECRET_REFUSED',
    'ERP_STALE_VERSION', 'ERP_TAX_NO_RULES',
    // The page's own: the server never answered.
    'NO_ANSWER',
] as const;

/** A sentence for every reason, and a general one for a reason this build does not know. */
export const assetRefusalKey = (reason: string | null): string => ASSET_REFUSALS.find((r) => r === reason) ?? 'generic';

/** The parts of a refusal that say which figure or month it is about. */
export interface AssetRefusalFacts {
    /** What may still be capitalised from the source, in whole cents. */
    remainingMinor: string | null;
    /** The first day an entry may carry, or the month to post first. */
    earliest: string | null;
    periodCode: string | null;
    /** The largest tax rate of the category, in basis points. */
    capBp: number | null;
    rateRequired: boolean;
    accountCode: string | null;
}

export function assetRefusalFacts(details: Readonly<Record<string, unknown>> | null): AssetRefusalFacts {
    const text = (key: string) => (typeof details?.[key] === 'string' ? (details[key] as string) : null);
    const minor = text('remainingMinor');
    return {
        remainingMinor: minor !== null && /^-?\d+$/.test(minor) ? minor : null,
        earliest: text('earliest'),
        periodCode: isPeriodText(details?.periodCode) ? (details?.periodCode as string) : null,
        capBp: typeof details?.capBp === 'number' ? (details.capBp as number) : null,
        rateRequired: details?.refusal === 'RATE_REQUIRED',
        accountCode: text('accountCode'),
    };
}
