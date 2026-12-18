/**
 * THE COMMITTED INSPECT RECORDS, AS AN AGENT'S COVERAGE TAB CITES THEM
 * (Inspect Phase 2.1, `docs/ai-architecture/inspect.md`; owner decisions
 * 2026-12-18).
 *
 * The product scores customers' agents on the harness ladder; this is where it
 * cites its own engines' evidence for four of the criteria it asks them for
 * (`INSPECT_CITED_CRITERIA`). The evidence is a COMMITTED record, chosen by
 * `readInspectEvidence` (`src/lib/ai/evals/inspect-evidence.ts`, which the
 * engine guard reads too): never a live run, and never a stored verdict.
 *
 * Which record: the one for the engine the agent's WORKSPACE runs now, as the
 * run path resolves it (`resolveDriverForTenant`). The static engine calls no
 * model and Managed Agents has no Inspect arm (#5797), so on either the
 * citation says that no Inspect record covers the engine, rather than citing
 * another engine's.
 *
 * Read from `evals/inspect/records/` and `evals/inspect/task-set.json`
 * relative to the working directory, so the runtime image carries both
 * (`Dockerfile`; `tests/guardrails/catalogue-reaches-production.test.ts`
 * derives each from the literal reads below).
 *
 * @module app-layer/services/inspect-evidence
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

import { INSPECT_ENGINES, type InspectEngine } from '@/lib/ai/evals/inspect-record';
import { readInspectEvidence, type InspectEngineEvidence, type InspectEvidenceReading, type InspectRecordFile } from '@/lib/ai/evals/inspect-evidence';
import type { AgentDriver } from '@/lib/agentic/agent-driver';

export const INSPECT_RECORDS_DIR = path.join('evals', 'inspect', 'records');
export const INSPECT_TASK_SET_FILE = path.join('evals', 'inspect', 'task-set.json');

/** What an agent's Coverage tab shows under "Evaluated engine". */
export type AgentInspectCitation =
    | ({ readonly engineDriver: AgentDriver } & Extract<InspectEngineEvidence, { state: 'CITED' }>)
    | { readonly state: 'NO_PASSING_RECORD'; readonly engineDriver: AgentDriver }
    | { readonly state: 'ENGINE_NOT_EVALUATED'; readonly engineDriver: AgentDriver }
    | { readonly state: 'UNREADABLE'; readonly engineDriver: AgentDriver };

/** Read every committed record and the task set, and choose each engine's evidence. */
export function readCommittedInspectEvidence(opts: { root?: string } = {}): InspectEvidenceReading {
    // Spelled out literally so the catalogue guard can derive both paths.
    const recordsDir = opts.root !== undefined ? path.join(opts.root, INSPECT_RECORDS_DIR) : path.join(process.cwd(), 'evals/inspect/records');
    const setFile = opts.root !== undefined ? path.join(opts.root, INSPECT_TASK_SET_FILE) : path.join(process.cwd(), 'evals/inspect/task-set.json');

    let rawSet: unknown;
    try {
        rawSet = JSON.parse(fs.readFileSync(setFile, 'utf-8'));
    } catch {
        return { ok: false, reason: 'TASK_SET_UNREADABLE', detail: 'the task set could not be read' };
    }
    let files: InspectRecordFile[] = [];
    try {
        files = fs
            .readdirSync(recordsDir)
            .filter((name) => name.endsWith('.json'))
            .sort()
            .map((file) => ({ file, bytes: fs.readFileSync(path.join(recordsDir, file), 'utf-8') }));
    } catch {
        // An absent directory is no record, not an unreadable one.
        files = [];
    }
    return readInspectEvidence(files, rawSet);
}

function isInspectEngine(driver: AgentDriver): driver is InspectEngine {
    return (INSPECT_ENGINES as readonly string[]).includes(driver);
}

/** The citation for the engine a workspace runs, from one reading. */
export function inspectCitationFor(engineDriver: AgentDriver, reading: InspectEvidenceReading): AgentInspectCitation {
    if (!isInspectEngine(engineDriver)) return { state: 'ENGINE_NOT_EVALUATED', engineDriver };
    if (!reading.ok) return { state: 'UNREADABLE', engineDriver };
    const evidence = reading.engines[engineDriver];
    if (evidence.state !== 'CITED') return { state: 'NO_PASSING_RECORD', engineDriver };
    return { ...evidence, engineDriver };
}
