/**
 * AI Guard — injection scanner.
 *
 * `scanInjection(text)` normalizes the text (defeating base64 / homoglyph /
 * zero-width evasion) THEN matches the injection rule table. It returns a
 * verdict + the matched rule ids ONLY — never the raw matched text, so the
 * caller can safely audit/log the result.
 *
 * Verdict mapping:
 *   - malicious  — any `high`-severity injection rule fired.
 *   - suspicious — only `medium`/`low` rules fired.
 *   - clean      — nothing fired.
 *
 * Pure + deterministic.
 */
import { readForScan } from './normalize';
import type { Edges } from './own-texts';
import { INJECTION_RULES, type GuardSeverity } from './patterns';

export type GuardVerdict = 'clean' | 'suspicious' | 'malicious';

export interface ScanResult {
    verdict: GuardVerdict;
    /** Stable rule ids that fired. Safe to log — carry no user content. */
    ruleIds: string[];
    /** Highest severity observed (undefined when clean). */
    maxSeverity?: GuardSeverity;
}

const SEVERITY_RANK: Record<GuardSeverity, number> = { low: 0, medium: 1, high: 2 };

/** `at`: where one person's text ends and the next begins, from the code that put them together (`own-texts.ts`). */
export function scanInjection(text: string | null | undefined, at?: Edges): ScanResult {
    if (!text) return { verdict: 'clean', ruleIds: [] };
    const readings = readForScan(text, at);

    const ruleIds: string[] = [];
    let maxRank = -1;
    let maxSeverity: GuardSeverity | undefined;

    for (const rule of INJECTION_RULES) {
        if (readings.some((reading) => rule.test(reading.text, reading.edges))) {
            ruleIds.push(rule.id);
            if (SEVERITY_RANK[rule.severity] > maxRank) {
                maxRank = SEVERITY_RANK[rule.severity];
                maxSeverity = rule.severity;
            }
        }
    }

    if (ruleIds.length === 0) return { verdict: 'clean', ruleIds: [] };
    const verdict: GuardVerdict = maxSeverity === 'high' ? 'malicious' : 'suspicious';
    return { verdict, ruleIds, maxSeverity };
}
