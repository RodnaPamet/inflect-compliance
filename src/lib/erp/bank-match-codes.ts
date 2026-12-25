/**
 * The closed code lists of a bank match (Inflect Business P20.2), on their
 * own so that a screen takes the codes without the matching rules.
 *
 * @module lib/erp/bank-match-codes
 */
export const BANK_MATCH_REASONS = [
    'REFERENCE', 'AMOUNT_EXACT', 'AMOUNT_PARTIAL', 'AMOUNT_OVER', 'AMOUNT_COMBINED', 'COUNTERPARTY_ACCOUNT', 'COUNTERPARTY_NAME',
    'DATE_NEAR', 'CURRENCY_DIFFERS', 'OWN_ACCOUNTS', 'REVERSES_PAYMENT', 'CHOSEN_BY_HAND',
] as const;
export type BankMatchReason = (typeof BANK_MATCH_REASONS)[number];

export const BANK_TARGET_KINDS = ['OPEN_ITEM', 'ON_ACCOUNT', 'FEE', 'DISCOUNT', 'FX_DIFFERENCE', 'TRANSFER', 'OTHER', 'RETURN'] as const;
export type BankTargetKind = (typeof BANK_TARGET_KINDS)[number];

export const BANK_REJECTION_CODES = ['WRONG_ITEM', 'WRONG_AMOUNT', 'DUPLICATE', 'NOT_ENOUGH_EVIDENCE', 'OTHER'] as const;
export type BankRejectionCode = (typeof BANK_REJECTION_CODES)[number];

export const BANK_UNMATCH_CODES = ['WRONG_ITEM', 'WRONG_AMOUNT', 'DUPLICATE', 'WRONG_ACCOUNT', 'OTHER'] as const;
export type BankUnmatchCode = (typeof BANK_UNMATCH_CODES)[number];
