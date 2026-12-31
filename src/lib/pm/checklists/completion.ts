/**
 * What a check's result must satisfy, when a section is ready for its sign-off, and
 * what completion refuses (Islestone module A33b; Islestone's
 * `src/lib/checklists/completion.ts`, sub-phase 4.5b, same licensor; its owner
 * decisions 469 to 473). Pure and client-safe: the usecases decide with it, the
 * read model reports it and the view lists it.
 *
 * - **A result's gaps.** Not applicable where the check forbids it needs a new
 *   answer (a move can leave one); a Fail on a check that needs a work item needs
 *   one; a check that needs evidence needs at least one **available** file for Pass
 *   and Fail, never for Not applicable; a file still being checked, or held, blocks
 *   whatever the check asks.
 * - **Zero is never complete**: a section with no checks is never ready, and a
 *   record with no checks never completes.
 * - **Completion** answers its refusals in one fixed order, the first first.
 */
import type { CheckResultValueName, CompletionProblem, CompletionRefusal, EvidenceCounts, ResultGap } from './record-types';

export interface RuledCheck {
    id: string;
    evidenceRequired: boolean;
    failNeedsWorkItem: boolean;
    notApplicableAllowed: boolean;
}

export interface JudgedResult {
    value: CheckResultValueName;
    hasWorkItem: boolean;
    evidence: EvidenceCounts;
}

/** What the result still owes its check, in completion's order; empty when it satisfies it. */
export function resultGaps(check: RuledCheck, result: JudgedResult): ResultGap[] {
    const gaps: ResultGap[] = [];
    if (result.value === 'NOT_APPLICABLE' && !check.notApplicableAllowed) gaps.push('NEEDS_NEW_ANSWER');
    if (result.value === 'FAILED' && check.failNeedsWorkItem && !result.hasWorkItem) gaps.push('WORK_ITEM_REQUIRED');
    if (check.evidenceRequired && result.value !== 'NOT_APPLICABLE' && result.evidence.available === 0) gaps.push('EVIDENCE_REQUIRED');
    if (result.evidence.checking > 0) gaps.push('EVIDENCE_CHECKING');
    if (result.evidence.held > 0) gaps.push('EVIDENCE_HELD');
    return gaps;
}

export interface JudgedCheck extends RuledCheck {
    result: JudgedResult | null;
}

/** A section is ready for its sign-off: it has checks, and each has a result with no gap. */
export function sectionReady(checks: readonly JudgedCheck[]): boolean {
    return checks.length > 0 && checks.every((c) => c.result !== null && resultGaps(c, c.result).length === 0);
}

export interface JudgedSection {
    id: string;
    /** Whether the version asks a sign-off of it. */
    signOffRequired: boolean;
    /** Its live sign-off row is signed. */
    signed: boolean;
    checks: readonly JudgedCheck[];
}

const ORDER: readonly CompletionRefusal[] = [
    'CHECKS_WITHOUT_RESULT',
    'RESULT_NEEDS_NEW_ANSWER',
    'WORK_ITEM_REQUIRED',
    'EVIDENCE_REQUIRED',
    'EVIDENCE_CHECKING',
    'EVIDENCE_HELD',
    'SIGN_OFF_MISSING',
];

const GAP_REFUSAL: Record<ResultGap, CompletionRefusal> = {
    NEEDS_NEW_ANSWER: 'RESULT_NEEDS_NEW_ANSWER',
    WORK_ITEM_REQUIRED: 'WORK_ITEM_REQUIRED',
    EVIDENCE_REQUIRED: 'EVIDENCE_REQUIRED',
    EVIDENCE_CHECKING: 'EVIDENCE_CHECKING',
    EVIDENCE_HELD: 'EVIDENCE_HELD',
};

/**
 * Everything completion still refuses, in the order it answers (the first is
 * the refusal a completion gets); empty when the record may complete.
 */
export function completionProblems(sections: readonly JudgedSection[]): CompletionProblem[] {
    const ids = new Map<CompletionRefusal, string[]>();
    const add = (reason: CompletionRefusal, id: string) => ids.set(reason, [...(ids.get(reason) ?? []), id]);
    let checks = 0;
    for (const section of sections) {
        for (const check of section.checks) {
            checks++;
            if (check.result === null) add('CHECKS_WITHOUT_RESULT', check.id);
            else for (const gap of resultGaps(check, check.result)) add(GAP_REFUSAL[gap], check.id);
        }
        if (section.signOffRequired && !section.signed) add('SIGN_OFF_MISSING', section.id);
    }
    // Zero is never complete: a record of no checks has every check missing.
    if (checks === 0) return [{ reason: 'CHECKS_WITHOUT_RESULT', count: 0, ids: [] }];
    return ORDER.filter((reason) => ids.has(reason)).map((reason) => ({ reason, count: ids.get(reason)!.length, ids: ids.get(reason)! }));
}

/** Whether nothing is refused: every check has a satisfying result and every sign-off is signed. */
export function mayComplete(sections: readonly JudgedSection[]): boolean {
    return completionProblems(sections).length === 0;
}
