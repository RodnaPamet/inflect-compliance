/**
 * НАП'S PAYMENT CODES AND WHAT A RETURN LEAVES TO PAY (Inflect Business P31).
 * Pure, and read by the screens too.
 *
 * The codes say which of НАП's accounts a tax is paid to. They were read from
 * НАП's own payment portal on 2027-01-01 (`nap-links-ui.ts` names the page). The accounts themselves
 * were NOT checked: two spellings of the bank's code were found. So no account
 * of НАП is kept or printed anywhere in the product, and a person copies it
 * from НАП's own page on the day.
 *
 * A payment never shows that anything was filed, and a filing never shows that
 * anything was paid. Nothing here marks either.
 */
import type { DeclaredLiability } from './declarations/payments';

export const NAP_PAYMENT_CODES = ['110000', '551111', '561111', '581111'] as const;
export type NapPaymentCode = (typeof NAP_PAYMENT_CODES)[number];

/** What each code is for, in our words, not in НАП's own. */
export const NAP_PAYMENT_CODE_NAMES: Readonly<Record<NapPaymentCode, { readonly bg: string; readonly en: string }>> = {
    '110000': { bg: 'Данъци за централния бюджет', en: 'Taxes for the central budget' },
    '551111': { bg: 'Държавно обществено осигуряване', en: 'State social insurance' },
    '561111': { bg: 'Здравно осигуряване', en: 'Health insurance' },
    '581111': { bg: 'Допълнително пенсионно осигуряване', en: 'Supplementary pension insurance' },
};

export const isNapPaymentCode = (value: unknown): value is NapPaymentCode => (NAP_PAYMENT_CODES as readonly unknown[]).includes(value);

/** НАП takes payments in euro only. */
export const NAP_PAYMENT_CURRENCY = 'EUR' as const;

/**
 * `null` is "not verified": the professional pension fund is paid apart from
 * the universal one, and which code it takes was not read. A person looks it up.
 */
const CODE_OF_LIABILITY: Readonly<Record<DeclaredLiability, NapPaymentCode | null>> = {
    STATE_INSURANCE: '551111',
    HEALTH_INSURANCE: '561111',
    SUPPLEMENTARY_PENSION: '581111',
    INCOME_TAX: '110000',
    PROFESSIONAL_PENSION: null,
};

/** The code of an amount a payroll declaration states; null for one nobody verified or an unknown word. */
export function napCodeForSource(liability: string): NapPaymentCode | null {
    return Object.hasOwn(CODE_OF_LIABILITY, liability) ? CODE_OF_LIABILITY[liability as DeclaredLiability] : null;
}

/** The returns whose tax a person may prepare a payment from. */
export const PAYABLE_RETURN_KINDS = ['VAT_RETURN', 'CIT_ANNUAL_RETURN', 'CIT_ADVANCE'] as const;
export type PayableReturnKind = (typeof PAYABLE_RETURN_KINDS)[number];

const CODE_OF_RETURN: Readonly<Record<PayableReturnKind, NapPaymentCode>> = {
    VAT_RETURN: '110000', CIT_ANNUAL_RETURN: '110000', CIT_ADVANCE: '110000',
};
export const napCodeForReturn = (kind: PayableReturnKind): NapPaymentCode => CODE_OF_RETURN[kind];

/** The key an amount prepared from a return is asked for under, so the same return is never asked for twice. */
export function returnPaymentKey(kind: PayableReturnKind, period: string): string {
    return `${kind === 'VAT_RETURN' ? 'vat' : kind === 'CIT_ANNUAL_RETURN' ? 'cit' : 'cit-advance'}:${period}`;
}

/** What a tax return leaves to pay, as its stored figures say it. */
export interface ReturnDue {
    readonly kind: PayableReturnKind;
    /** `2027-01`, `2026`, or `2027-04` / `2027-Q1` for an instalment. */
    readonly period: string;
    readonly amountMinor: number;
    readonly dueDay: string;
}

const MINOR_TEXT = /^-?\d{1,15}$/;
/** Whole minor units above zero; null for anything else, so an unreadable figure offers nothing. */
function positiveMinor(value: unknown): number | null {
    const n = typeof value === 'number' ? value : typeof value === 'string' && MINOR_TEXT.test(value) ? Number(value) : NaN;
    return Number.isSafeInteger(n) && n > 0 ? n : null;
}

/**
 * The VAT a return leaves to pay: its box 71, which is the tax due less what
 * an earlier credit covers. Box 50 would ask for the covered part again.
 */
export function vatDueOf(boxes: unknown): number | null {
    return typeof boxes === 'object' && boxes !== null ? positiveMinor((boxes as Record<string, unknown>)['71']) : null;
}

/** The parts of a corporate tax return's figures that say what is to be paid. */
export interface CitDueFigures {
    readonly balanceMinor: string;
    readonly nextAdvances: { readonly year: number; readonly instalments: ReadonlyArray<{ readonly part: string; readonly dueDay: string; readonly amountMinor: string }> } | null;
}

/** The year's balance, and each instalment the return declares for the year after. */
export function citDueOf(taxYear: string, figures: CitDueFigures, balanceDueDay: string): ReturnDue[] {
    const balance = positiveMinor(figures.balanceMinor);
    const next = figures.nextAdvances;
    return [
        ...(balance === null ? [] : [{ kind: 'CIT_ANNUAL_RETURN' as const, period: taxYear, amountMinor: balance, dueDay: balanceDueDay }]),
        ...(next?.instalments ?? []).flatMap((i) => {
            const amountMinor = positiveMinor(i.amountMinor);
            return amountMinor === null || next === null ? [] : [{ kind: 'CIT_ADVANCE' as const, period: `${next.year}-${i.part}`, amountMinor, dueDay: i.dueDay }];
        }),
    ];
}
