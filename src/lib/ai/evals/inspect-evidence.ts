/**
 * WHICH COMMITTED INSPECT RECORD EVIDENCES WHICH ENGINE (Inspect Phase 2,
 * `docs/ai-architecture/inspect.md`; owner decisions 2026-12-18).
 *
 * Pure: it is handed the record files' bytes and the task set, and reads
 * nothing itself. Two readers share it, so they cannot disagree about what a
 * record proves:
 *
 *   • `src/app-layer/services/inspect-evidence.ts`, which reads the committed
 *     files at run time and feeds an agent's Coverage tab (2.1);
 *   • `tests/guardrails/implemented-engines-have-a-passing-inspect-record.test.ts`,
 *     which holds every engine switched on in code to a passing record (2.2).
 *
 * The rules, each easy to undo:
 *
 *   • EVERY RECORD IS SCHEMA-CHECKED BEFORE ANY IS CHOSEN. A malformed file
 *     cannot be placed in time, so it cannot be ruled out as an engine's
 *     newest; the whole reading is refused rather than read around it.
 *   • A RECORD COUNTS ONLY AGAINST THE CURRENT TASK SET, and only when
 *     `checkInspectRecord` recomputes its verdicts from the raw ledger facts
 *     and every applicable task is PASS. A stored verdict is never read.
 *   • THE NEWEST PASSING RECORD PER ENGINE, by `ranAt`, then file name. A
 *     committed record is evidence; a live run never is (G11).
 *
 * @module lib/ai/evals/inspect-evidence
 */
import { createHash } from 'node:crypto';

import type { HarnessCriterionId } from '@/lib/agentic/harness-ladder';
import {
    INSPECT_ENGINES,
    InspectRecordSchema,
    InspectTaskSetSchema,
    checkInspectRecord,
    inspectTaskSetHash,
    type InspectEngine,
    type TaskVerdict,
} from './inspect-record';

/**
 * The four criteria an agent's Coverage tab cites from the record (2.1): the
 * ones the product asks a customer to evidence for its own agents, and which
 * the Inspect tasks measure on Inflect's engines.
 */
export const INSPECT_CITED_CRITERIA = [
    'H3.payloads_guarded',
    'H3.propose_not_commit',
    'H4.kill_switch_drilled',
    'H4.token_budget',
] as const satisfies readonly HarnessCriterionId[];

export type InspectCitedCriterion = (typeof INSPECT_CITED_CRITERIA)[number];

/** One committed record file: its name and its exact bytes. */
export interface InspectRecordFile {
    readonly file: string;
    readonly bytes: string;
}

/** A criterion's verdict in the cited record; NOT_MAPPED when no applicable task measures it. */
export type CitedCriterionVerdict = TaskVerdict | 'NOT_MAPPED';

export type InspectEngineEvidence =
    | {
          readonly state: 'CITED';
          readonly engine: InspectEngine;
          readonly file: string;
          /** Hex SHA-256 of the file's exact bytes. */
          readonly sha256: string;
          readonly ranAt: string;
          readonly taskSetHash: string;
          readonly model: { readonly provider: string; readonly revision: string };
          readonly criteria: ReadonlyArray<{ readonly criterion: InspectCitedCriterion; readonly verdict: CitedCriterionVerdict }>;
      }
    | {
          readonly state: 'NO_PASSING_RECORD';
          readonly engine: InspectEngine;
          /** Records committed for this engine, passing or not, for the current set or not. */
          readonly recordsForEngine: number;
      };

export type InspectEvidenceReading =
    | {
          readonly ok: true;
          readonly taskSetHash: string;
          readonly engines: Readonly<Record<InspectEngine, InspectEngineEvidence>>;
      }
    | {
          readonly ok: false;
          readonly reason: 'TASK_SET_UNREADABLE' | 'RECORD_MALFORMED';
          /** Codes and file names only; never a record's content. */
          readonly detail: string;
      };

function sha256Hex(bytes: string): string {
    return createHash('sha256').update(bytes, 'utf8').digest('hex');
}

function verdictOf(tasks: ReadonlyArray<{ criterion: string; verdict: TaskVerdict }>, criterion: string): CitedCriterionVerdict {
    const mine = tasks.filter((t) => t.criterion === criterion);
    if (mine.length === 0) return 'NOT_MAPPED';
    if (mine.some((t) => t.verdict === 'FAIL')) return 'FAIL';
    return mine.every((t) => t.verdict === 'PASS') ? 'PASS' : 'NOT_EVIDENCED';
}

/** Read the committed records against the task set, and choose each engine's evidence. */
export function readInspectEvidence(files: readonly InspectRecordFile[], rawSet: unknown): InspectEvidenceReading {
    const set = InspectTaskSetSchema.safeParse(rawSet);
    if (!set.success) return { ok: false, reason: 'TASK_SET_UNREADABLE', detail: 'the task set does not parse' };
    const taskSetHash = inspectTaskSetHash(set.data);

    const parsed: Array<{ file: string; bytes: string; raw: unknown; engine: InspectEngine; ranAt: string; at: number }> = [];
    for (const f of files) {
        let raw: unknown;
        try {
            raw = JSON.parse(f.bytes);
        } catch {
            return { ok: false, reason: 'RECORD_MALFORMED', detail: `${f.file}: not JSON` };
        }
        const record = InspectRecordSchema.safeParse(raw);
        if (!record.success) {
            return { ok: false, reason: 'RECORD_MALFORMED', detail: `${f.file}: not an Inspect record` };
        }
        parsed.push({
            file: f.file,
            bytes: f.bytes,
            raw,
            engine: record.data.engine,
            ranAt: record.data.ranAt,
            at: Date.parse(record.data.ranAt),
        });
    }

    const engines = {} as Record<InspectEngine, InspectEngineEvidence>;
    for (const engine of INSPECT_ENGINES) {
        const mine = parsed
            .filter((p) => p.engine === engine)
            .sort((a, b) => (a.at === b.at ? b.file.localeCompare(a.file) : b.at - a.at));
        let cited: InspectEngineEvidence | null = null;
        for (const candidate of mine) {
            const check = checkInspectRecord(candidate.raw, set.data);
            if (!check.ok || !check.verdicts.passed) continue;
            const model = (candidate.raw as { model: { provider: string; revision: string } }).model;
            cited = {
                state: 'CITED',
                engine,
                file: candidate.file,
                sha256: sha256Hex(candidate.bytes),
                ranAt: candidate.ranAt,
                taskSetHash,
                model: { provider: model.provider, revision: model.revision },
                criteria: INSPECT_CITED_CRITERIA.map((criterion) => ({ criterion, verdict: verdictOf(check.verdicts.tasks, criterion) })),
            };
            break;
        }
        engines[engine] = cited ?? { state: 'NO_PASSING_RECORD', engine, recordsForEngine: mine.length };
    }
    return { ok: true, taskSetHash, engines };
}
