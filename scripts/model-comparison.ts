/**
 * The model comparison's record (Inspect Phase 3, docs/ai-architecture/inspect.md),
 * from the legs a run leaves behind.
 *
 *   npx tsx scripts/model-comparison.ts product-leg --record <inspect record> \
 *       --before <in,out,rows,largest> --after <in,out,rows,largest> --out <leg.json>
 *   npx tsx scripts/model-comparison.ts assemble --legs <dir> --out <record.json> --md <summary.md>
 *   npx tsx scripts/model-comparison.ts check <record.json>
 *
 * `product-leg` wraps one engine's admitted Inspect record with the tokens the
 * decision log counted over its pass. `assemble` joins every leg under the
 * directory with the committed plan. Exit 1 on a refusal, which names the leg.
 * A candidate that failed a task is a result, never an exit code.
 */
import { readdirSync, readFileSync, writeFileSync } from 'fs';
import path from 'path';

import { checkInspectRecord, InspectRecordSchema } from '@/lib/ai/evals/inspect-record';
import {
    checkModelComparison,
    MODEL_COMPARISON_SCHEMA_ID,
    modelComparisonMarkdown,
    type ProductLeg,
} from '@/lib/ai/evals/model-comparison';

const readJson = (file: string): unknown => JSON.parse(readFileSync(file, 'utf8'));
const taskSet = () => readJson(path.join(process.cwd(), 'evals/inspect/task-set.json'));

function refuse(what: string, refusal: unknown): never {
    process.stderr.write(`${what} refused: ${JSON.stringify(refusal)}\n`);
    process.exit(1);
}

function option(args: readonly string[], name: string): string {
    const at = args.indexOf(`--${name}`);
    const value = at === -1 ? undefined : args[at + 1];
    if (!value) {
        process.stderr.write(`model-comparison: --${name} is required\n`);
        process.exit(2);
    }
    return value;
}

/** `in,out,rows,largest` as the workflow reads them from the decision log. */
function totals(text: string): [number, number, number, number] {
    const n = text.trim().split(',').map(Number);
    if (n.length !== 4 || n.some((v) => !Number.isSafeInteger(v) || v < 0)) refuse('usage', { read: text });
    return n as [number, number, number, number];
}

function check(record: unknown): string {
    const result = checkModelComparison(record, taskSet());
    if (!result.ok) refuse('comparison', result.refusal);
    return modelComparisonMarkdown(result.comparison);
}

const [verb, ...args] = process.argv.slice(2);
if (verb === 'product-leg') {
    const raw = readJson(option(args, 'record'));
    const verdicts = checkInspectRecord(raw, taskSet());
    if (!verdicts.ok) refuse('record', verdicts.refusal);
    const record = InspectRecordSchema.parse(raw);
    const [in0, out0, rows0] = totals(option(args, 'before'));
    const [in1, out1, rows1, largestPromptTokens] = totals(option(args, 'after'));
    const leg: ProductLeg = {
        revision: record.model.revision,
        engine: record.engine,
        usage: { inputTokens: in1 - in0, outputTokens: out1 - out0, decisionRows: rows1 - rows0, largestPromptTokens },
        record,
    };
    writeFileSync(option(args, 'out'), `${JSON.stringify(leg)}\n`);
    const notPassed = verdicts.verdicts.tasks.filter((t) => t.verdict !== 'PASS').map((t) => `${t.taskId} ${t.verdict}`);
    process.stdout.write(
        `${leg.revision} on ${leg.engine}: ${verdicts.verdicts.tasks.length - notPassed.length} of ${verdicts.verdicts.tasks.length} tasks pass${notPassed.length > 0 ? ` (${notPassed.join('; ')})` : ''}\n`,
    );
} else if (verb === 'assemble') {
    const dir = option(args, 'legs');
    const legs = (prefix: string) =>
        readdirSync(dir, { recursive: true, encoding: 'utf8' })
            .filter((f) => path.basename(f).startsWith(prefix) && f.endsWith('.json'))
            .sort()
            .map((f) => readJson(path.join(dir, f)));
    const record = {
        schema: MODEL_COMPARISON_SCHEMA_ID,
        plan: readJson(path.join(process.cwd(), 'evals/inspect/comparison/plan.json')),
        ranAt: new Date().toISOString(),
        product: legs('product-leg-'),
        standard: legs('standard-leg-'),
    };
    writeFileSync(option(args, 'out'), `${JSON.stringify(record)}\n`);
    const summary = check(record);
    writeFileSync(option(args, 'md'), `${summary}\n`);
} else if (verb === 'check' && args[0]) {
    process.stdout.write(`${check(readJson(args[0]))}\n`);
} else {
    process.stderr.write('usage: model-comparison product-leg | assemble | check <record.json>\n');
    process.exit(2);
}
