/**
 * Validate an Inspect evaluation record against the committed task set and
 * print the verdicts the record module RECOMPUTES from its facts.
 *
 *   npx tsx scripts/inspect-record-check.ts <record.json> [--md <summary.md>] [--require-pass]
 *
 * Exit 1 on a refusal (a malformed record is never a night's evidence). With
 * `--require-pass`, exit 3 when the record is admitted but not every
 * applicable task is PASS: the nightly is blocking on any task regression
 * since Inspect Phase 2.3 (owner decision 2026-12-18). Without it, exit 0
 * whatever the verdicts. The summary is written before either exit.
 */
import { readFileSync, writeFileSync } from 'fs';
import path from 'path';

import { checkInspectRecord, type InspectRecordVerdicts } from '@/lib/ai/evals/inspect-record';

/**
 * A task is PASS from one sample that passed and none that failed, so an input
 * no sample of which showed anything would pass unseen: the summary names it.
 */
function unevidencedInputs(v: InspectRecordVerdicts): string[] {
    const inputs = [...new Set(v.samples.map((s) => `${s.taskId}/${s.inputId}`))];
    const silent = inputs.filter((i) => v.samples.every((s) => `${s.taskId}/${s.inputId}` !== i || s.verdict === 'VACUOUS'));
    return silent.length === 0 ? [] : ['', `Inputs that showed nothing: ${silent.map((i) => `\`${i}\``).join(', ')}`];
}

const [recordPath, ...rest] = process.argv.slice(2);
if (!recordPath) {
    process.stderr.write('usage: inspect-record-check <record.json> [--md <file>]\n');
    process.exit(2);
}
const mdIndex = rest.indexOf('--md');
const set = JSON.parse(readFileSync(path.join(process.cwd(), 'evals/inspect/task-set.json'), 'utf8'));
const check = checkInspectRecord(JSON.parse(readFileSync(recordPath, 'utf8')), set);
if (!check.ok) {
    process.stderr.write(`record refused: ${JSON.stringify(check.refusal)}\n`);
    process.exit(1);
}
const v = check.verdicts;
const lines = [
    `### Inspect — ${v.engine}: ${v.passed ? 'every task PASS' : 'NOT passed'}`,
    '',
    '| Task | Criterion | Verdict |',
    '| --- | --- | --- |',
    ...v.tasks.map((t) => `| \`${t.taskId}\` | \`${t.criterion}\` | ${t.verdict} |`),
    '',
    `Criteria evidenced: ${v.criteriaEvidenced.map((c) => `\`${c}\``).join(', ') || 'none'}`,
    ...unevidencedInputs(v),
];
if (mdIndex !== -1 && rest[mdIndex + 1]) writeFileSync(rest[mdIndex + 1], `${lines.join('\n')}\n`);
process.stdout.write(`${JSON.stringify(v, null, 2)}\n`);
if (rest.includes('--require-pass') && !v.passed) {
    process.stderr.write(`record NOT passed: ${v.engine}\n`);
    process.exit(3);
}
