/**
 * The hash a rule review approves (Inflect Business P23.1). Server only: it
 * needs Node's crypto, so nothing a browser loads may import it.
 *
 * It covers the whole rule set, its sources included, so any change to a
 * figure, a schedule or a citation asks for a new review. The rules are public
 * law, so the hash needs no key. A hash over anybody's pay does.
 *
 * @module lib/erp/payroll/ruleset-hash
 */
import { createHash } from 'crypto';
import { canonicalJson } from '@/lib/canonical-json';
import { TAX_DAY_RULES } from '@/lib/erp/tax-days';
import type { PayrollRuleset } from './types';

export function payrollRulesetHash(ruleset: PayrollRuleset): string {
    return createHash('sha256').update(canonicalJson(ruleset), 'utf8').digest('hex');
}

/** The hash a review of the rules for days off approves. */
export function taxDayRulesHash(): string {
    return createHash('sha256').update(canonicalJson(TAX_DAY_RULES), 'utf8').digest('hex');
}
