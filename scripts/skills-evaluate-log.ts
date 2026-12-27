/**
 * What `scripts/skills-evaluate.ts` prints to the job LOG, beside the files it
 * writes (owner decision 2026-11-13, `tests/guardrails/eval-summaries-reach-the-log.test.ts`).
 *
 * The owner's assistant tooling reads job logs through the GitHub API and
 * cannot download an artifact, so a run's result has to be readable there:
 *
 *   - a run that does not pass names each case, and a failed case's answer, so
 *     "task 4/5" can be read as WHICH case and WHAT the model said;
 *   - a record that is written is printed byte for byte, base64-encoded between
 *     marker lines that carry its SHA-256, so it can be taken from the log and
 *     committed exactly as written, and checked against the hash.
 *
 * The record is committed to a public repository anyway, and the cases are
 * synthetic, so the log shows nothing the repository would not.
 */
import { createHash } from 'node:crypto';

import type { AnswerCheckVerdict } from '../src/lib/modules/skill-checks';

/** A failed case's answer is cut here in the log; the diagnosis file keeps it whole. */
export const LOGGED_ANSWER_MAX = 800;
const BASE64_COLUMNS = 76;

export interface CaseOutcome {
    caseId: string;
    kind: string;
    passed: boolean;
    answer: string;
    /** What the module's own check said, where the case names one (`src/lib/modules/skill-checks.ts`). */
    check?: AnswerCheckVerdict | null;
}

/** One line per case, and under a failed case its answer as a JSON string. */
export function caseDiagnosisLines(cases: readonly CaseOutcome[]): string[] {
    const lines: string[] = [];
    for (const c of cases) {
        lines.push(`  ${c.passed ? '✓' : '✗'} ${c.kind}/${c.caseId}`);
        if (!c.passed) {
            for (const fault of c.check?.faults ?? []) lines.push(`      fault: ${fault}`);
            const cut = c.answer.length > LOGGED_ANSWER_MAX;
            lines.push(`      answer: ${JSON.stringify(cut ? c.answer.slice(0, LOGGED_ANSWER_MAX) : c.answer)}${cut ? ' …(cut)' : ''}`);
        }
    }
    return lines;
}

/**
 * How many of the answers' proposals the content guard would quarantine, on a
 * run that passes too: a threshold below 1 can hide one, and a proposal that is
 * quarantined reaches no reviewer. Nothing where no answer proposes anything.
 */
export function guardCountLines(cases: readonly CaseOutcome[]): string[] {
    const guarded = cases.flatMap((c) => (c.check?.guard ? [{ id: `${c.kind}/${c.caseId}`, ...c.check.guard }] : []));
    if (guarded.length === 0) return [];
    const marked = guarded.filter((g) => g.verdict !== 'CLEAN');
    return [
        `  the content guard read ${guarded.length} proposals and would quarantine ${marked.filter((g) => g.verdict === 'QUARANTINED').length}`,
        ...marked.map((g) => `      ${g.id}: ${g.verdict} (${g.ruleIds.join(', ')})`),
    ];
}

/** `file` is the record as the block names it; a skill's is in its own directory. */
export function recordBlockMarkers(skill: string, sha256Hex: string, file = `${skill}/evaluation-record.json`): { begin: string; end: string } {
    const label = `${file} sha256:${sha256Hex}`;
    return { begin: `----- BEGIN ${label} -----`, end: `----- END ${label} -----` };
}

/** The exact bytes of a written record, base64 in 76-column lines between markers. */
export function recordLogBlock(skill: string, bytes: Buffer, file?: string): string[] {
    const hex = createHash('sha256').update(bytes).digest('hex');
    const { begin, end } = recordBlockMarkers(skill, hex, file);
    const b64 = bytes.toString('base64');
    const body: string[] = [];
    for (let i = 0; i < b64.length; i += BASE64_COLUMNS) body.push(b64.slice(i, i + BASE64_COLUMNS));
    return [begin, ...body, end];
}
