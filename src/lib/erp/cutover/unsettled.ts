/**
 * What ERP did outside itself and nobody confirmed (Inflect Business P27).
 * Pure, and safe in the browser.
 *
 * An unconfirmed effect may have happened. It is never read as failed and is
 * never sent again by itself: a person finds out and records what they saw.
 */
export const UNSETTLED_EFFECT_KINDS = [
    /** A payment batch sent to a provider that never answered. */
    'PAYMENT_DISPATCH',
    /** One payment whose outcome no bank or person has told. */
    'PAYMENT_LINE',
    /** A corporate tax or SAF-T filing handed off with no receipt. */
    'FILING_ATTEMPT',
    /** Any other filing of the register handed off with no incoming number. */
    'FILING_HANDOFF',
    /** A payroll declaration handed off with no receipt. */
    'DECLARATION_ATTEMPT',
    /** A paper for НОИ handed off with no receipt. */
    'NOI_PAPER',
    /** An Employment Register record handed off with no receipt. */
    'REGISTER_RECORD',
    /** An invoice the former system may have issued. */
    'EXTERNAL_INVOICE',
    /** An effect whose record a database restore lost. */
    'LOST_EFFECT',
] as const;
export type UnsettledEffectKind = (typeof UNSETTLED_EFFECT_KINDS)[number];

/** Whose data the effect is about: who may be told of it by name. */
export type UnsettledAccess = 'BOOKS' | 'TREASURY' | 'PAYROLL' | 'MEDICAL';

/** Ids, codes and days. No amount, no name, no typed text. */
export interface UnsettledEffect {
    readonly kind: UnsettledEffectKind;
    readonly id: string;
    readonly bookId: string;
    readonly state: string;
    /** When it left, or when the doubt began. */
    readonly since: string;
    /** The legal or agreed day, where there is one. */
    readonly dueOn: string | null;
    readonly overdue: boolean;
    readonly ownerUserId: string | null;
    /** What a person settles in one go: the batch, the filing, the declaration. */
    readonly subjectId: string;
    readonly access: UnsettledAccess;
}

/** What a restore lost, by what it was about. An unknown kind is payroll's. */
export function lostEffectAccess(effectKind: string): UnsettledAccess {
    if (effectKind === 'SALES_DOCUMENT' || effectKind === 'FILING') return 'BOOKS';
    return effectKind === 'PAYMENT_BATCH' ? 'TREASURY' : 'PAYROLL';
}

/**
 * How long a person has where no law or batch names a day. An invoice must be
 * issued within five days, so the doubt about one lasts no longer. What a
 * restore lost keeps ERP stopped, so it is asked about the next day.
 */
export const ERP_EFFECT_ANSWER_DAYS = { EXTERNAL_INVOICE: 5, LOST_EFFECT: 1 } as const;

/** The most urgent first: what is overdue, then by its day, then the oldest. */
export function byUrgency(a: UnsettledEffect, b: UnsettledEffect): number {
    if (a.overdue !== b.overdue) return a.overdue ? -1 : 1;
    if (a.dueOn !== b.dueOn) return (a.dueOn ?? '9999-12-31') < (b.dueOn ?? '9999-12-31') ? -1 : 1;
    if (a.since !== b.since) return a.since < b.since ? -1 : 1;
    return a.id < b.id ? -1 : 1;
}

/**
 * What one reader sees. What is not theirs is one count, never split by kind:
 * a count of papers for НОИ would already say somebody is ill.
 */
export function visibleEffects(effects: readonly UnsettledEffect[], may: Readonly<Record<Exclude<UnsettledAccess, 'BOOKS'>, boolean>>) {
    const seen = effects.filter((e) => e.access === 'BOOKS' || may[e.access]);
    const rest = effects.filter((e) => e.access !== 'BOOKS' && !may[e.access]);
    return { effects: seen, withheld: { count: rest.length, overdue: rest.filter((e) => e.overdue).length } };
}
