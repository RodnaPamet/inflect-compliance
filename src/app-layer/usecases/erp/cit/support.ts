/** What the corporate tax usecases share (Inflect Business P19): the year, its rules and its audit rows. */
import type { AuditEventDetails } from '@/app-layer/events/audit';
import { badRequest, ConflictError } from '@/lib/errors/types';
import { citRulesetFor, type CitRuleset } from '@/lib/erp/cit/ruleset';

export function cleanTaxYear(value: unknown): number {
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 2000 || value > 2100) {
        throw badRequest('A tax year is a whole number from 2000 to 2100.', { reason: 'ERP_FIELD_INVALID', field: 'taxYear' });
    }
    return value;
}

/** The dated rules of a tax year. Without them nothing is stated or computed: not even the currency is known. */
export function requireCitRules(taxYear: number): CitRuleset {
    const ruleset = citRulesetFor(taxYear);
    if (!ruleset) throw new ConflictError('No rules cover this period yet.', { reason: 'ERP_FILING_NO_RULES', periodLabel: String(taxYear) });
    return ruleset;
}

export function citAudit(event: string, bookId: string, taxYear: number, more: Record<string, unknown> = {}): AuditEventDetails {
    return { category: 'custom', event, bookId, taxYear, ...more };
}
