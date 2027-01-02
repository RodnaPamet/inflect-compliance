/**
 * How the fixed-asset dialogs turn what a person typed into the body a route
 * takes (Inflect Business P18), or name the first thing missing. The checks
 * here spare a round trip; the server checks everything again and its
 * refusal is what counts. Amounts travel as decimal text, shares and rates
 * as basis points.
 *
 * Client-safe: no server import.
 */
import { minorAsText, parseSignedMinor } from '../ledger';
import { firstTaxPeriod, FULL_SHARE_BP } from './depreciation';
import { ASSET_TAX_REGIMES, ASSET_TAX_RULESET, regimeCapBp, taxTermsFor, type AssetTaxRegime, type TaxAssetCategory, type TaxTermsInput } from './tax-ruleset';
import type { AssetSourceKind } from './register-ui';

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** Text as typed, with spaces dropped and a decimal comma read as a point. */
export const decimalInput = (text: string): string => text.trim().replace(/[\s\u00a0]+/g, '').replace(',', '.');

/** An amount of zero or more in whole cents, or null when it does not read. */
export function amountOf(text: string): number | null {
    const minor = parseSignedMinor(decimalInput(text));
    return minor === null || minor < 0 ? null : minor;
}

/** A percentage with at most two decimals as basis points, or null. */
export function percentOf(text: string): number | null {
    const m = /^(\d{1,3})(?:\.(\d{1,2}))?$/.exec(decimalInput(text));
    if (!m) return null;
    const bp = Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0'));
    return bp >= 1 && bp <= FULL_SHARE_BP ? bp : null;
}

/** Basis points as the percentage a person would type. */
export const percentInput = (bp: number): string => minorAsText(bp).replace(/\.?0+$/, '');

export function monthsOf(text: string): number | null {
    const n = /^\d{1,4}$/.test(text.trim()) ? Number(text.trim()) : 0;
    return n >= 1 && n <= 1200 ? n : null;
}

export type Built<Body, Missing extends string> = { ok: true; body: Body } | { ok: false; missing: Missing; line?: number };
const missing = <M extends string>(what: M, line?: number) => ({ ok: false as const, missing: what, ...(line === undefined ? {} : { line }) });

// ─── Who carries the cost ─────────────────────────────────────────────────

export interface ShareForm {
    costCenter: string;
    department: string;
    percent: string;
}
export const blankShare = (percent = ''): ShareForm => ({ costCenter: '', department: '', percent });

interface ShareBody {
    costCenter?: string;
    department?: string;
    shareBp: number;
}

/** No rows is the whole cost to nobody in particular, which the server reads from an empty list. */
export function sharesBody(shares: readonly ShareForm[]): Built<ShareBody[], 'share' | 'sharesTotal'> {
    const body: ShareBody[] = [];
    for (const [i, s] of shares.entries()) {
        const shareBp = percentOf(s.percent);
        if (shareBp === null) return missing('share', i + 1);
        body.push({ ...(s.costCenter ? { costCenter: s.costCenter } : {}), ...(s.department ? { department: s.department } : {}), shareBp });
    }
    if (body.length > 0 && body.reduce((n, s) => n + s.shareBp, 0) !== FULL_SHARE_BP) return missing('sharesTotal');
    return { ok: true, body };
}

/** What the shares typed so far add up to, in basis points; null when one does not read. */
export function sharesTotal(shares: readonly ShareForm[]): number | null {
    let total = 0;
    for (const s of shares) {
        if (s.percent.trim() === '') continue;
        const bp = percentOf(s.percent);
        if (bp === null) return null;
        total += bp;
    }
    return total;
}

// ─── A new asset ──────────────────────────────────────────────────────────

export interface ComponentForm {
    label: string;
    cost: string;
    lifeMonths: string;
    residual: string;
    taxRate: string;
    priorBook: string;
    priorTax: string;
}
export const blankComponent = (): ComponentForm => ({ label: '', cost: '', lifeMonths: '', residual: '', taxRate: '', priorBook: '', priorTax: '' });

export interface AssetForm {
    label: string;
    classId: string;
    sourceKind: AssetSourceKind;
    billId: string;
    journalId: string;
    accountCode: string;
    openingPeriod: string;
    reference: string;
    acquiredOn: string;
    inServiceOn: string;
    /** The rule the tax rate is taken under; the category's own unless another is chosen. */
    taxRegime?: AssetTaxRegime;
    components: readonly ComponentForm[];
    shares: readonly ShareForm[];
}

export const ASSET_FORM_NEEDS = [
    'label', 'classId', 'billId', 'journalId', 'accountCode', 'openingPeriod', 'reference', 'acquiredOn', 'inServiceOn', 'datesOrder', 'openingOrder', 'cost', 'lifeMonths',
    'openingLife', 'residual', 'aboveCost', 'taxRate', 'taxRateRequired', 'taxRateCap', 'taxRegime', 'prior', 'share', 'sharesTotal',
] as const;
export type AssetFormNeed = (typeof ASSET_FORM_NEEDS)[number];

function sourceBody(form: AssetForm) {
    if (form.sourceKind === 'SUPPLIER_BILL') return form.billId ? { kind: form.sourceKind, billId: form.billId } : ('billId' as const);
    if (form.sourceKind === 'OPENING') return form.openingPeriod ? { kind: form.sourceKind, openingPeriod: form.openingPeriod } : ('openingPeriod' as const);
    if (!form.journalId) return 'journalId' as const;
    return form.accountCode ? { kind: form.sourceKind, journalId: form.journalId, accountCode: form.accountCode } : ('accountCode' as const);
}

/** One component as the route takes it. `opening` states what was written off before, and the months left. */
function componentBody(c: ComponentForm, assetLabel: string, opening: boolean, terms: Omit<TaxTermsInput, 'statedBp'>): Built<Record<string, unknown>, AssetFormNeed> {
    const cost = amountOf(c.cost);
    if (!cost) return missing('cost');
    const lifeMonths = c.lifeMonths.trim() === '' ? null : monthsOf(c.lifeMonths);
    if (c.lifeMonths.trim() !== '' && lifeMonths === null) return missing('lifeMonths');
    if (opening && lifeMonths === null) return missing('openingLife');
    const residual = c.residual.trim() === '' ? 0 : amountOf(c.residual);
    if (residual === null) return missing('residual');
    const priorBook = opening && c.priorBook.trim() !== '' ? amountOf(c.priorBook) : 0;
    const priorTax = opening && c.priorTax.trim() !== '' ? amountOf(c.priorTax) : 0;
    if (priorBook === null || priorTax === null) return missing('prior');
    if (residual + priorBook > cost || priorTax > cost) return missing('aboveCost');
    const stated = c.taxRate.trim() === '' ? null : percentOf(c.taxRate);
    if (c.taxRate.trim() !== '' && stated === null) return missing('taxRate');
    const rate = taxTermsFor({ ...terms, statedBp: stated });
    if ('refused' in rate) return missing(rate.refused === 'RATE_REQUIRED' ? 'taxRateRequired' : rate.refused === 'REGIME_NOT_FOR_IT' ? 'taxRegime' : 'taxRateCap');
    return {
        ok: true,
        body: {
            label: c.label.trim() || assetLabel,
            cost: minorAsText(cost),
            ...(lifeMonths === null ? {} : { lifeMonths }),
            ...(residual === 0 ? {} : { residual: minorAsText(residual) }),
            ...(stated === null ? {} : { taxRateBp: stated }),
            ...(priorBook === 0 ? {} : { priorBook: minorAsText(priorBook) }),
            ...(priorTax === 0 ? {} : { priorTax: minorAsText(priorTax) }),
        },
    };
}

/** The draft body, or the first thing missing in the order the form asks. */
export function assetDraftBody(form: AssetForm, category: TaxAssetCategory | null, commandId: string): Built<Record<string, unknown>, AssetFormNeed> {
    const label = form.label.trim();
    if (!label) return missing('label');
    if (!form.classId || !category) return missing('classId');
    const source = sourceBody(form);
    if (typeof source === 'string') return missing(source);
    if (!form.reference.trim()) return missing('reference');
    if (!DAY.test(form.acquiredOn)) return missing('acquiredOn');
    if (!DAY.test(form.inServiceOn)) return missing('inServiceOn');
    if (form.inServiceOn < form.acquiredOn) return missing('datesOrder');
    const opening = form.sourceKind === 'OPENING';
    if (opening && form.inServiceOn.slice(0, 7) >= form.openingPeriod) return missing('openingOrder');
    const regime = form.taxRegime ?? 'ORDINARY';
    const terms = { category, regime, acquiredOn: form.acquiredOn, inServiceOn: form.inServiceOn, firstPeriod: opening ? form.openingPeriod : firstTaxPeriod(form.inServiceOn) };
    const components: Array<Record<string, unknown>> = [];
    for (const [i, c] of form.components.entries()) {
        const built = componentBody(c, label, opening, terms);
        if (!built.ok) return missing(built.missing, i + 1);
        components.push(built.body);
    }
    const shares = sharesBody(form.shares);
    if (!shares.ok) return shares;
    return {
        ok: true,
        body: {
            commandId, label, classId: form.classId, source, reference: form.reference.trim(), acquiredOn: form.acquiredOn, inServiceOn: form.inServiceOn, components,
            ...(regime === 'ORDINARY' ? {} : { taxRegime: regime }),
            ...(shares.body.length > 0 ? { shares: shares.body } : {}),
        },
    };
}

/** What the components typed so far cost together, as decimal text; null when one does not read. */
export function componentsCost(components: readonly ComponentForm[]): number | null {
    let total = 0;
    for (const c of components) {
        if (c.cost.trim() === '') continue;
        const minor = amountOf(c.cost);
        if (minor === null) return null;
        total += minor;
    }
    return total;
}

/** The largest annual tax rate of a category, and whether it must be stated. */
export const taxRateRule = (category: TaxAssetCategory, capBp: number = ASSET_TAX_RULESET.maxAnnualRateBp[category]) => ({
    capBp,
    required: ASSET_TAX_RULESET.rateMustBeStated.includes(category),
});

/** The rules an asset of these days and category may be written off under, each with its largest rate. Nothing until the days are typed. */
export function taxRegimesFor(form: Pick<AssetForm, 'acquiredOn' | 'inServiceOn' | 'sourceKind' | 'openingPeriod'>, category: TaxAssetCategory | null): ReadonlyArray<{ readonly regime: AssetTaxRegime; readonly capBp: number }> {
    if (!category || !DAY.test(form.acquiredOn) || !DAY.test(form.inServiceOn)) return [];
    const firstPeriod = form.sourceKind === 'OPENING' ? form.openingPeriod : firstTaxPeriod(form.inServiceOn);
    return ASSET_TAX_REGIMES.flatMap((regime) => {
        const capBp = regimeCapBp(regime, { category, acquiredOn: form.acquiredOn, inServiceOn: form.inServiceOn, firstPeriod });
        return capBp === null ? [] : [{ regime, capBp }];
    });
}

// ─── A change to an asset ─────────────────────────────────────────────────

export const ASSET_CHANGE_KINDS = ['TRANSFER', 'IMPAIRMENT', 'ESTIMATE', 'DISPOSAL'] as const;
export type AssetChangeKind = (typeof ASSET_CHANGE_KINDS)[number];

export interface ChangeForm {
    kind: AssetChangeKind;
    effectiveOn: string;
    reference: string;
    shares: readonly ShareForm[];
    /** By component number: the impairment, or the new estimate. */
    amounts: Readonly<Record<number, string>>;
    lives: Readonly<Record<number, string>>;
    residuals: Readonly<Record<number, string>>;
    proceeds: string;
    proceedsAccount: string;
}

export const ASSET_CHANGE_NEEDS = [
    'effectiveOn', 'reference', 'share', 'sharesTotal', 'amount', 'amountNone', 'estimate', 'estimateNone', 'proceeds', 'proceedsAccount',
] as const;
export type AssetChangeNeed = (typeof ASSET_CHANGE_NEEDS)[number];

function changeOf(form: ChangeForm, componentNos: readonly number[]): Built<Record<string, unknown>, AssetChangeNeed> {
    if (form.kind === 'TRANSFER') {
        const shares = sharesBody(form.shares);
        return shares.ok ? { ok: true, body: { kind: form.kind, shares: shares.body } } : shares;
    }
    if (form.kind === 'DISPOSAL') {
        const proceeds = form.proceeds.trim() === '' ? 0 : amountOf(form.proceeds);
        if (proceeds === null) return missing('proceeds');
        if (proceeds > 0 && !form.proceedsAccount) return missing('proceedsAccount');
        return { ok: true, body: { kind: form.kind, proceeds: minorAsText(proceeds), ...(proceeds > 0 ? { proceedsAccount: form.proceedsAccount } : {}) } };
    }
    const components: Array<Record<string, unknown>> = [];
    for (const componentNo of componentNos) {
        if (form.kind === 'IMPAIRMENT') {
            const text = form.amounts[componentNo] ?? '';
            if (text.trim() === '') continue;
            const minor = amountOf(text);
            if (!minor) return missing('amount', componentNo);
            components.push({ componentNo, amount: minorAsText(minor) });
        } else {
            const life = form.lives[componentNo] ?? '';
            const residual = form.residuals[componentNo] ?? '';
            if (life.trim() === '' && residual.trim() === '') continue;
            const remainingLifeMonths = monthsOf(life);
            const minor = amountOf(residual);
            if (remainingLifeMonths === null || minor === null) return missing('estimate', componentNo);
            components.push({ componentNo, remainingLifeMonths, residual: minorAsText(minor) });
        }
    }
    if (components.length === 0) return missing(form.kind === 'IMPAIRMENT' ? 'amountNone' : 'estimateNone');
    return { ok: true, body: { kind: form.kind, components } };
}

export function assetChangeBody(form: ChangeForm, componentNos: readonly number[], commandId: string): Built<Record<string, unknown>, AssetChangeNeed> {
    if (!DAY.test(form.effectiveOn)) return missing('effectiveOn');
    if (!form.reference.trim()) return missing('reference');
    const change = changeOf(form, componentNos);
    if (!change.ok) return change;
    return { ok: true, body: { commandId, effectiveOn: form.effectiveOn, reference: form.reference.trim(), change: change.body } };
}

// ─── A class ──────────────────────────────────────────────────────────────

export const CLASS_ACCOUNT_FIELDS = ['costAccount', 'accumulatedAccount', 'expenseAccount', 'impairmentAccount', 'gainAccount', 'lossAccount'] as const;
export type ClassAccountField = (typeof CLASS_ACCOUNT_FIELDS)[number];

export type ClassForm = { code: string; label: string; usefulLifeMonths: string; taxCategory: string } & Record<ClassAccountField, string>;

export const ASSET_CLASS_NEEDS = ['code', 'label', 'usefulLifeMonths', 'taxCategory', 'accounts', 'sameAccount', 'nothing'] as const;
export type AssetClassNeed = (typeof ASSET_CLASS_NEEDS)[number];

const CLASS_CODE = /^[A-Z0-9][A-Z0-9_-]{0,19}$/;

function classValues(form: ClassForm): Built<Record<string, unknown>, AssetClassNeed> {
    const label = form.label.trim();
    if (!label) return missing('label');
    const usefulLifeMonths = monthsOf(form.usefulLifeMonths);
    if (usefulLifeMonths === null) return missing('usefulLifeMonths');
    if (!form.taxCategory) return missing('taxCategory');
    if (CLASS_ACCOUNT_FIELDS.some((f) => !form[f])) return missing('accounts');
    if (form.costAccount === form.accumulatedAccount) return missing('sameAccount');
    return { ok: true, body: { label, usefulLifeMonths, taxCategory: form.taxCategory, ...Object.fromEntries(CLASS_ACCOUNT_FIELDS.map((f) => [f, form[f]])) } };
}

export function assetClassBody(form: ClassForm): Built<Record<string, unknown>, AssetClassNeed> {
    const code = form.code.trim().toUpperCase();
    if (!CLASS_CODE.test(code)) return missing('code');
    const values = classValues(form);
    return values.ok ? { ok: true, body: { code, ...values.body } } : values;
}

/** Only what differs from the class on screen, with the version it was read at. */
export function assetClassChangeBody(form: ClassForm, current: Readonly<Record<string, unknown>> & { version: number }): Built<Record<string, unknown>, AssetClassNeed> {
    const values = classValues(form);
    if (!values.ok) return values;
    const changed = Object.entries(values.body).filter(([key, value]) => current[key] !== value);
    if (changed.length === 0) return missing('nothing');
    return { ok: true, body: { expectedVersion: current.version, ...Object.fromEntries(changed) } };
}
