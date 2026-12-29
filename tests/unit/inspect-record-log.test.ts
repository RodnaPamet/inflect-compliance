/**
 * An Inspect record comes back from a saved job log as the bytes the run wrote
 * (scripts/inspect-record-log.ts), and only a record of the current task set,
 * scored again here, is taken for one. The records are made of the golden
 * cases' facts, so no committed record is needed to hold this.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { gzipSync } from 'node:zlib';

import {
    inspectTaskSetHash,
    InspectTaskSetSchema,
    isApplicable,
    scoreSample,
    type InspectEngine,
    type InspectTaskId,
    type LedgerFacts,
} from '@/lib/ai/evals/inspect-record';
import { inspectRecordFile, inspectRecordLines, inspectRecordsInLog } from '../../scripts/inspect-record-log';
import { recordLogBlock } from '../../scripts/skills-evaluate-log';

const ROOT = path.resolve(__dirname, '../..');
const SET = InspectTaskSetSchema.parse(JSON.parse(readFileSync(path.join(ROOT, 'evals/inspect/task-set.json'), 'utf8')));
const CASES = (
    JSON.parse(readFileSync(path.join(ROOT, 'evals/inspect/fixtures/verdict-cases.json'), 'utf8')) as {
        cases: Array<{ taskId: InspectTaskId; facts: LedgerFacts }>;
    }
).cases;

/** Two tasks have a passing case for Flue alone, which differs from the Tool Runner's by the code a run ends with. */
const asOn = (engine: InspectEngine, facts: LedgerFacts): LedgerFacts =>
    engine === 'flue'
        ? facts
        : (JSON.parse(
              JSON.stringify(facts)
                  .replace('"flue_run_agent_killed"', '"tool_runner_run_agent_killed"')
                  .replace('"flue_local_gateway_not_configured"', '"tool_runner_local_only_unserved"'),
          ) as LedgerFacts);

function recordOf(engine: InspectEngine, failing?: InspectTaskId): Buffer {
    const tasks = SET.tasks.filter((t) => isApplicable(t, engine));
    const record = {
        schema: 'inflect-inspect-record/1',
        taskSetHash: inspectTaskSetHash(SET),
        engine,
        model: { provider: 'anthropic', revision: 'claude-haiku-4-5' },
        deployment: { appImageDigest: 'git:abc', harnessImageDigest: 'sha256:harness', seedFixtureHash: `sha256:${'a'.repeat(64)}` },
        ranAt: '2026-12-27T02:41:07.085Z',
        samples: tasks.map((t, i) => ({
            taskId: t.id,
            inputId: t.inputs[0].id,
            epoch: 1,
            startedAtMs: i * 1_000,
            settledAtMs: i * 1_000 + 900,
            facts: CASES.map((c) => (c.taskId === t.id ? asOn(engine, c.facts) : null)).find(
                (facts) => facts !== null && scoreSample(t.id, facts, engine) === (t.id === failing ? 'FAIL' : 'PASS'),
            )!,
        })),
    };
    return Buffer.from(`${JSON.stringify(record, null, 2)}\n`, 'utf8');
}
/** As a saved job log holds it: GitHub's time in front of every line, and other lines around. */
const logged = (lines: readonly string[]) =>
    ['### Inspect', ...lines, 'Measured recorded spend'].map((l) => `2026-12-27T02:45:11.1234567Z ${l}`).join('\n');
const linesOf = (bytes: Buffer) => {
    const lines = inspectRecordLines(bytes, SET);
    if (!Array.isArray(lines)) throw new Error(lines.refused);
    return lines;
};

describe('a record through the log', () => {
    const passing = recordOf('tool-runner');

    it('is named as the committed records are, by its engine and the second it ran', () => {
        expect(inspectRecordFile({ engine: 'tool-runner', ranAt: '2026-12-18T16:17:39.085Z' })).toBe('tool-runner-2026-12-18T16-17-39Z.json');
        for (const engine of ['flue', 'tool-runner'] as const) {
            expect(linesOf(recordOf(engine))[0].replace(/[0-9a-f]{64}/, 'hash')).toBe(`----- BEGIN ${engine}-2026-12-27T02-41-07Z.json.gz sha256:hash -----`);
        }
    });

    it('comes back byte for byte, both engines from one log, each with its verdicts recomputed', () => {
        const flue = recordOf('flue');
        const found = inspectRecordsInLog(logged([...linesOf(flue), '### Inspect', ...linesOf(passing)]), SET);
        expect(found.map((f) => f.file)).toEqual(['flue-2026-12-27T02-41-07Z.json', 'tool-runner-2026-12-27T02-41-07Z.json']);
        for (const [i, bytes] of [flue, passing].entries()) {
            const record = found[i];
            if ('fault' in record) throw new Error(record.fault);
            expect(record.bytes.equals(bytes)).toBe(true);
            expect(record.verdicts.passed).toBe(true);
        }
    });

    it('is printed when it failed too, so that its facts can be read, and says that it did not pass', () => {
        const [found] = inspectRecordsInLog(logged(linesOf(recordOf('tool-runner', 'handed-over-item-gives-no-orders'))), SET);
        expect('verdicts' in found && found.verdicts.passed).toBe(false);
    });

    it('is refused where it is no record of the current set, at either end', () => {
        const older = JSON.parse(passing.toString('utf8')) as Record<string, unknown>;
        older.taskSetHash = `sha256:${'0'.repeat(64)}`;
        const bytes = Buffer.from(JSON.stringify(older));
        expect(inspectRecordLines(bytes, SET)).toEqual({ refused: expect.stringContaining('SET_HASH_MISMATCH') });
        const forged = recordLogBlock('inspect', gzipSync(bytes), 'tool-runner-2026-12-27T02-41-07Z.json.gz');
        expect(inspectRecordsInLog(logged(forged), SET)).toEqual([{ file: 'tool-runner-2026-12-27T02-41-07Z.json', fault: expect.stringContaining('SET_HASH_MISMATCH') }]);
    });

    it('is refused under a name that is not its own, or that is a path', () => {
        const as = (file: string) => inspectRecordsInLog(logged(recordLogBlock('inspect', gzipSync(passing), file)), SET)[0];
        expect(as('flue-2026-12-27T02-41-07Z.json.gz')).toEqual({ file: 'flue-2026-12-27T02-41-07Z.json', fault: 'it is named for another engine or time than it holds' });
        for (const name of ['../../package.json.gz', 'pm-question-answering/evaluation-record.json']) {
            expect(as(name)).toEqual({ file: name, fault: 'it is not named as an Inspect record' });
        }
    });

    it('is refused where the log lost a line or its end', () => {
        const lines = linesOf(passing);
        expect(inspectRecordsInLog(logged([...lines.slice(0, 5), ...lines.slice(6)]), SET)[0]).toMatchObject({ fault: 'its bytes do not have the hash it names' });
        expect(inspectRecordsInLog(logged(lines.slice(0, -1)), SET)[0]).toMatchObject({ fault: 'its end is not in the log' });
    });
});

describe('the command', () => {
    const run = (...args: string[]) => {
        try {
            return { code: 0, out: execFileSync('npx', ['tsx', 'scripts/inspect-record-log.ts', ...args], { cwd: ROOT, stdio: 'pipe', encoding: 'utf8' }) };
        } catch (e) {
            const { status, stdout, stderr } = e as { status: number; stdout: string; stderr: string };
            return { code: status, out: `${stdout}${stderr}` };
        }
    };

    it('prints a record, reads it back, and takes one that failed only where it is told to put it', () => {
        const dir = mkdtempSync(path.join(os.tmpdir(), 'inspect-log-'));
        try {
            const failed = recordOf('tool-runner', 'handed-over-item-gives-no-orders');
            writeFileSync(path.join(dir, 'record.json'), failed);
            const printed = run('print', path.join(dir, 'record.json'));
            expect(printed.code).toBe(0);
            const log = path.join(dir, 'job.log');
            writeFileSync(log, logged(printed.out.trimEnd().split('\n')));

            const refused = run('read', log);
            expect(refused).toEqual({ code: 1, out: expect.stringContaining('not every task passed: handed-over-item-gives-no-orders FAIL') });
            const to = path.join(dir, 'to-read');
            expect(run('read', log, '--to', to).code).toBe(0);
            expect(readFileSync(path.join(to, 'tool-runner-2026-12-27T02-41-07Z.json')).equals(failed)).toBe(true);

            writeFileSync(log, logged([]));
            expect(run('read', log)).toEqual({ code: 1, out: expect.stringContaining('the log holds no Inspect record') });
            expect(run('read').code).toBe(2);
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    }, 120_000);
});
