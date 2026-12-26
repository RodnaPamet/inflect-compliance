/**
 * An Inspect record through the job's LOG (owner decision 2026-11-13: tooling
 * that reads job logs cannot download an artifact).
 *
 *   npx tsx scripts/inspect-record-log.ts print <record.json>
 *   npx tsx scripts/inspect-record-log.ts read <saved job log> [--to <directory>]
 *
 * `print` is the workflow's half: the record's exact bytes, compressed and in
 * base64 between marker lines that carry their hash, the way the skill
 * evaluation prints its records (`skills-evaluate-log.ts`). Compressed because
 * a record is 80 to 140 KB of facts, some 2,000 lines as it is and about 100
 * so; and printed whatever its verdict, because a run that failed is read from
 * its facts and costs the same as one that passed. Only a record the record
 * module admits is printed. Exit 1 when it is not one.
 *
 * `read` is the other half, on the machine of the person who commits it. Into
 * `evals/inspect/records/` it writes only a record of the CURRENT task set
 * whose every applicable task is PASS, recomputed here from its facts, so that
 * directory stays what the guard and the Coverage tab read as evidence. With
 * `--to` it writes any admitted record there, to be read. Exit 1 when nothing
 * was written or a block of the log could not be trusted.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';

import { checkInspectRecord, INSPECT_ENGINES, type InspectRecord, type InspectRecordVerdicts } from '@/lib/ai/evals/inspect-record';

import { recordLogBlock, recordsInLog } from './skills-evaluate-log';

const RECORDS_DIR = 'evals/inspect/records';
/** What a committed record is called: its engine and the second it ran. Nothing else is written. */
const LOGGED_NAME = new RegExp(`^((?:${INSPECT_ENGINES.join('|')})-\\d{4}-\\d\\d-\\d\\dT\\d\\d-\\d\\d-\\d\\dZ\\.json)\\.gz$`);

export type ReadRecord =
    | { readonly file: string; readonly bytes: Buffer; readonly verdicts: InspectRecordVerdicts }
    | { readonly file: string; readonly fault: string };

/** `tool-runner-2026-12-18T16-17-39Z.json`, as the committed records are named. */
export function inspectRecordFile(record: Pick<InspectRecord, 'engine' | 'ranAt'>): string {
    const second = new Date(record.ranAt).toISOString().replace(/\.\d+Z$/, 'Z');
    return `${record.engine}-${second.replaceAll(':', '-')}.json`;
}

/** The lines `print` writes for a record's bytes; the refusal when they are no record of the current set. */
export function inspectRecordLines(bytes: Buffer, set: unknown): string[] | { refused: string } {
    const record: unknown = JSON.parse(bytes.toString('utf8'));
    const check = checkInspectRecord(record, set);
    if (!check.ok) return { refused: JSON.stringify(check.refusal) };
    const file = inspectRecordFile(record as InspectRecord);
    return recordLogBlock('inspect', gzipSync(bytes, { level: 9 }), `${file}.gz`);
}

/** Each Inspect record of a saved log, opened, checked against the current set and scored again. */
export function inspectRecordsInLog(log: string, set: unknown): ReadRecord[] {
    return recordsInLog(log).map(({ name, bytes: packed, fault }): ReadRecord => {
        const file = LOGGED_NAME.exec(name)?.[1];
        if (file === undefined) return { file: name, fault: 'it is not named as an Inspect record' };
        if (fault !== null) return { file, fault };
        try {
            const bytes = gunzipSync(packed);
            const record: unknown = JSON.parse(bytes.toString('utf8'));
            const check = checkInspectRecord(record, set);
            if (!check.ok) return { file, fault: `the record is refused: ${JSON.stringify(check.refusal)}` };
            if (inspectRecordFile(record as InspectRecord) !== file) return { file, fault: 'it is named for another engine or time than it holds' };
            return { file, bytes, verdicts: check.verdicts };
        } catch {
            return { file, fault: 'its bytes are not a compressed record' };
        }
    });
}

const notPassed = (v: InspectRecordVerdicts): string =>
    v.tasks
        .filter((t) => t.verdict !== 'PASS')
        .map((t) => `${t.taskId} ${t.verdict}`)
        .join(', ');

function main(argv: readonly string[]): number {
    const say = (line: string) => process.stdout.write(`${line}\n`);
    const [command, file, flag, to] = argv;
    const usable = file !== undefined && (command === 'print' ? argv.length === 2 : command === 'read' && (argv.length === 2 || (flag === '--to' && !!to)));
    if (!usable) {
        process.stderr.write('usage: inspect-record-log print <record.json> | read <saved job log> [--to <directory>]\n');
        return 2;
    }
    const set: unknown = JSON.parse(readFileSync('evals/inspect/task-set.json', 'utf8'));

    if (command === 'print') {
        const lines = inspectRecordLines(readFileSync(file), set);
        if (!Array.isArray(lines)) {
            process.stderr.write(`record refused: ${lines.refused}\n`);
            return 1;
        }
        lines.forEach(say);
        return 0;
    }

    const directory = to ?? RECORDS_DIR;
    let written = 0;
    let bad = 0;
    for (const found of inspectRecordsInLog(readFileSync(file, 'utf8'), set)) {
        if ('fault' in found) {
            say(`${found.file}: not written, ${found.fault}`);
            bad += 1;
        } else if (to === undefined && !found.verdicts.passed) {
            say(`${found.file}: not written, not every task passed: ${notPassed(found.verdicts)}`);
            bad += 1;
        } else {
            mkdirSync(directory, { recursive: true });
            writeFileSync(path.join(directory, found.file), found.bytes);
            say(`${path.join(directory, found.file)}: written, ${found.verdicts.passed ? 'every task PASS' : `not passed: ${notPassed(found.verdicts)}`}`);
            written += 1;
        }
    }
    if (written + bad === 0) say('the log holds no Inspect record');
    return written > 0 && bad === 0 ? 0 : 1;
}

if (require.main === module) process.exitCode = main(process.argv.slice(2));
