/**
 * Which sentence says each refusal a person can meet here. Any other one is
 * shown in the server's own words, which the API already translates. The
 * field a refusal names is worded by `fieldRefusal`.
 */
import type { DocRefusal } from '../_shared/use-doc-act';

const say = (...reasons: string[]): Record<string, string> => Object.fromEntries(reasons.map((r) => [r, `erp.bills.refusal.${r}`]));

const BOOK = ['ERP_BOOK_ARCHIVED', 'ERP_STALE_VERSION', 'ERP_BILL_STATE', 'ERP_COMMAND_REUSED'];

export const CAPTURE_REFUSALS = say(
    ...BOOK, 'ERP_BILL_INTAKE_PAUSED', 'ERP_BILL_FILE_TYPE', 'ERP_BILL_FILE_SIZE', 'ERP_BILL_FORM_INVALID', 'ERP_BILL_FILE_MISSING',
    'ERP_BILL_COMMAND_REUSED', 'ERP_SUPPLIER_INACTIVE', 'ERP_BILL_FILE_INFECTED', 'ERP_BILL_FILE_ALTERED',
);

export const APPROVE_REFUSALS = say(
    ...BOOK, 'ERP_BILL_INTAKE_PAUSED', 'ERP_BILL_RATE_MISSING', 'ERP_BILL_TOTALS_MISMATCH', 'ERP_BILL_IBAN_INVALID', 'ERP_BILL_SECOND_PERSON',
    'ERP_BILL_DUPLICATE', 'ERP_BILL_ACCOUNT_INVALID', 'ERP_BILL_FLAGS_UNACKNOWLEDGED',
);

export const REJECT_REFUSALS = say(...BOOK);

export const POST_REFUSALS = say(
    ...BOOK, 'ERP_ACCOUNT_UNKNOWN', 'ERP_POSTING_ACCOUNT_ROLE', 'ERP_POSTING_VAT_ACCOUNT_MISSING', 'ERP_POSTING_TOTALS', 'ERP_BILL_MATCH_HOLDS',
    'ERP_BILL_MATCH_OUTDATED', 'ERP_POSTING_PAUSED', 'ERP_PERIOD_CLOSED', 'ERP_PERIOD_NOT_OPEN', 'ERP_ACCOUNT_NOT_POSTABLE', 'ERP_SOURCE_NEEDS_SECOND_PERSON',
);

export const MOVE_TAX_REFUSALS = say(
    ...BOOK, 'ERP_TAX_TO_COST_NOTHING', 'ERP_TAX_TO_COST_UNDECIDED', 'ERP_TAX_TO_COST_SHARE_MISSING', 'ERP_TAX_TO_COST_NO_OPEN_MONTH',
    'ERP_TAX_TO_COST_TAKE_BACK', 'ERP_TAX_TO_COST_BILL_REVERSED', 'ERP_ACCOUNT_UNKNOWN', 'ERP_POSTING_ACCOUNT_ROLE',
    'ERP_ACCOUNT_NOT_POSTABLE', 'ERP_POSTING_PAUSED', 'ERP_PERIOD_CLOSED', 'ERP_PERIOD_NOT_OPEN',
);

export const PROTOCOL_REFUSALS = say(
    ...BOOK, 'ERP_PROTOCOL_DAY', 'ERP_PROTOCOL_BILL_HAS_VAT', 'ERP_PROTOCOL_GROUND', 'ERP_PROTOCOL_SUPPLIER_VAT', 'ERP_PROTOCOL_NO_RATE',
    'ERP_ISSUANCE_PAUSED', 'ERP_PROTOCOL_EXISTS', 'ERP_PERIOD_NOT_OPEN', 'ERP_PERIOD_CLOSED', 'ERP_POLICY_MISSING', 'ERP_PROTOCOL_NOT_REGISTERED',
    'ERP_PROTOCOL_SERIES_MISSING', 'ERP_PROTOCOL_REPORTED', 'ERP_SERIES_EXHAUSTED', 'ERP_PROTOCOL_STATE',
);

/** The field a form asks the person to look at, when the server named one. */
export function fieldOf(refusal: DocRefusal): string | null {
    const field = refusal.details?.field;
    return typeof field === 'string' ? field : null;
}
