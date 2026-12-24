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

/** A failed case's answer is cut here in the log; the diagnosis file keeps it whole. */
export const LOGGED_ANSWER_MAX = 800;
const BASE64_COLUMNS = 76;

export interface CaseOutcome {
    caseId: string;
    kind: string;
    passed: boolean;
    answer: string;
}

/** One line per case, and under a failed case its answer as a JSON string. */
export function caseDiagnosisLines(cases: readonly CaseOutcome[]): string[] {
    const lines: string[] = [];
    for (const c of cases) {
        lines.push(`  ${c.passed ? '✓' : '✗'} ${c.kind}/${c.caseId}`);
        if (!c.passed) {
            const cut = c.answer.length > LOGGED_ANSWER_MAX;
            lines.push(`      answer: ${JSON.stringify(cut ? c.answer.slice(0, LOGGED_ANSWER_MAX) : c.answer)}${cut ? ' …(cut)' : ''}`);
        }
    }
    return lines;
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
