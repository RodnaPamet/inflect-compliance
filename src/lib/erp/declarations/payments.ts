/**
 * WHAT IS STILL TO BE PROPOSED FOR ONE LIABILITY OF A DECLARED MONTH
 * (Inflect Business P24). Pure.
 *
 * A declaration says the whole a month owes. What stands already, live or
 * paid, is taken off, so sending the same totals again asks for nothing and a
 * later declaration asks only for what it added.
 */
import { DECLARATION_KINDS, type DeclarationKind } from './contract';

/** Fewer people than this, and a total says what somebody earns: payroll's own number, held equal by a test. */
export const DECLARED_TOTALS_MIN = 3;

export const DECLARATION_PAYMENT_SOURCE = 'PAYROLL_DECLARATION';
export const SALARY_PAYMENT_SOURCE = 'SALARY_INSTRUCTION';

export type DeclaredLiability = 'STATE_INSURANCE' | 'SUPPLEMENTARY_PENSION' | 'PROFESSIONAL_PENSION' | 'HEALTH_INSURANCE' | 'INCOME_TAX';
export const DECLARED_LIABILITIES: readonly DeclaredLiability[] = ['STATE_INSURANCE', 'SUPPLEMENTARY_PENSION', 'PROFESSIONAL_PENSION', 'HEALTH_INSURANCE', 'INCOME_TAX'];

export const declarationMonthKey = (kind: DeclarationKind, periodLabel: string): string => `decl:${kind}:${periodLabel}:`;
export const declarationPaymentKey = (kind: DeclarationKind, periodLabel: string, liability: DeclaredLiability): string => declarationMonthKey(kind, periodLabel) + liability;

/** The declaration month a payment's source key names; null for any other key. */
export function monthOfPaymentKey(sourceKey: string): { kind: DeclarationKind; periodLabel: string; liability: string } | null {
    const [head, kind, periodLabel, liability, ...rest] = sourceKey.split(':');
    if (head !== 'decl' || rest.length > 0 || !liability || !periodLabel || !(DECLARATION_KINDS as readonly string[]).includes(kind)) return null;
    return { kind: kind as DeclarationKind, periodLabel, liability };
}

/** One amount already asked for under a liability, with what payments did with it. */
export interface AskedAmount {
    readonly id: string;
    readonly version: number;
    readonly revision: number;
    readonly status: string;
    readonly amountMinor: number;
    /** Held by a payment on its way, or one nobody can say about. */
    readonly heldMinor: number;
    readonly settledMinor: number;
}

export type DeclarationPaymentOutcome =
    /** Something is owed that no amount to pay carries. */
    | 'TO_PROPOSE'
    /** What stands already is exactly what the month owes. */
    | 'COVERED'
    | 'NOTHING_DUE'
    /** More stands than the newest declaration owes. Nothing is proposed or taken back by itself. */
    | 'OVERPAID';

export interface DeclarationPaymentPlan {
    readonly outcome: DeclarationPaymentOutcome;
    readonly wholeMinor: number;
    /** Live amounts in full, and what was paid of the ones no longer live. */
    readonly carriedMinor: number;
    /** Whole less carried: below zero when overpaid. */
    readonly differenceMinor: number;
    readonly nextRevision: number;
    /** When overpaid: live amounts no payment holds, which a person may withdraw. */
    readonly withdrawable: ReadonlyArray<{ readonly id: string; readonly version: number }>;
}

const isLive = (a: AskedAmount) => a.status === 'PROPOSED' || a.status === 'APPROVED';

export function planDeclarationPayment(wholeMinor: number, asked: readonly AskedAmount[]): DeclarationPaymentPlan {
    const carriedMinor = asked.reduce((sum, a) => sum + (isLive(a) ? a.amountMinor : a.settledMinor), 0);
    const differenceMinor = wholeMinor - carriedMinor;
    const outcome = differenceMinor > 0 ? 'TO_PROPOSE' : differenceMinor < 0 ? 'OVERPAID' : wholeMinor === 0 ? 'NOTHING_DUE' : 'COVERED';
    return {
        outcome, wholeMinor, carriedMinor, differenceMinor, nextRevision: asked.reduce((n, a) => Math.max(n, a.revision), 0) + 1,
        withdrawable: outcome === 'OVERPAID' ? asked.filter((a) => isLive(a) && a.heldMinor === 0 && a.settledMinor < a.amountMinor).map((a) => ({ id: a.id, version: a.version })) : [],
    };
}

/**
 * Whether an amount would tell what one or two people earn, so that only
 * somebody who may read payroll sees it: a month of so few people, or what a
 * later declaration of so few records added to an amount seen before it. The
 * tax declaration holds no record of a person, so its differences count as so
 * few. `recordCount` counts people whose amounts the declaration changes: one
 * sent again after a refusal, or under a right number, hides nobody else.
 */
export function tellsOnePersonsPay(d: { readonly peopleCount: number; readonly sequence: number; readonly recordCount: number }, askedBefore: boolean): boolean {
    if (d.peopleCount < DECLARED_TOTALS_MIN) return true;
    return d.sequence > 1 && askedBefore && d.recordCount < DECLARED_TOTALS_MIN;
}
